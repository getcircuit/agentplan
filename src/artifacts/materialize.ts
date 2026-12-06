import fs from 'node:fs'
import path from 'node:path'

import { hashText } from '../validation.ts'
import { writeAtomic } from '../write-atomic.ts'

/**
 * One managed file write. Executed only when ownership can be proven at write
 * time: the path is free, or the on-disk content hash matches the ledger.
 */
type ArtifactWrite = {
  rootRelativePath: string
  content: string
  /** Ledger hash of the previous content; absent for never-written paths. */
  previousContentHash?: string
  /**
   * Desired executable state for the written file. Only the exec bits matter:
   * `true` lands mode `0o755`, `false` lands `0o644`. When absent, an existing
   * file keeps its mode, owner and group, and a new file gets the process
   * default (umask-masked). Present only for harness-file writes, whose exec bit is a property
   * of the source file on disk. When the content is unchanged
   * but the on-disk exec bits disagree with this state, the mode is reconciled
   * and the outcome reported as `applied` rather than `unchanged`.
   */
  executable?: boolean
}

/**
 * One managed file removal. Executed only when the file still exists and its
 * content hash matches the ledger proof; anything else is the user's.
 */
type ArtifactRemoval = {
  rootRelativePath: string
  previousContentHash?: string
  /**
   * Whether to remove now-empty parent directories after the unlink. MCP
   * artifacts prune (they own nested paths under a dedicated subdirectory);
   * harness surfaces do not, because their parents are shared harness home
   * directories holding files Agentplan does not manage.
   */
  prune: boolean
  /**
   * Root-relative directory the prune walk must not remove or pass. Defaults
   * to the project root. The skills runtime sets `.agents/skills` so removing
   * the last package never deletes the runtime root itself.
   */
  pruneWithin?: string
}

/**
 * One managed symlink to ensure. `acceptedTargets` are link targets that
 * prove the existing symlink is Agentplan's to replace, such as the
 * ledger-recorded target. A symlink already pointing at `target` is adopted
 * as-is.
 */
type ArtifactLinkWrite = {
  rootRelativePath: string
  target: string
  acceptedTargets: string[]
}

/**
 * One managed symlink removal. Executed only when the path is a symlink whose
 * current target is one of the accepted managed spellings.
 */
type ArtifactLinkRemoval = {
  rootRelativePath: string
  acceptedTargets: string[]
}

/** Surface-neutral instructions for the executor. */
type ArtifactOperations = {
  /** Root-relative directories that must exist even when nothing else does. */
  ensureDirs: string[]
  writes: ArtifactWrite[]
  removals: ArtifactRemoval[]
  linkWrites: ArtifactLinkWrite[]
  linkRemovals: ArtifactLinkRemoval[]
}

/**
 * What actually happened to one operation, as opposed to what the plan
 * intended. 'applied' means the filesystem was changed to match the plan;
 * 'unchanged' means the path already matched (a symlink pointing where it
 * would be pointed, or a file whose bytes are already identical) so nothing
 * was written; 'declined' means ownership could not be proven at write time
 * and the path was left untouched; 'missing' means a removal found nothing to
 * remove, which is the desired end state arrived at another way.
 */
type ArtifactOutcome = {
  rootRelativePath: string
  operation: 'write' | 'remove' | 'link' | 'unlink'
  result: 'applied' | 'unchanged' | 'declined' | 'missing'
}

function emptyOperations(): ArtifactOperations {
  return {
    ensureDirs: [],
    writes: [],
    removals: [],
    linkWrites: [],
    linkRemovals: [],
  }
}

/**
 * Executes artifact operations with ownership re-proven immediately before
 * each filesystem touch, so an edit made after planning is never clobbered.
 * Removals run first so a relocated artifact cleans its old path before the
 * new one is written. The returned outcomes let reports describe what was
 * done rather than what was planned.
 */
/**
 * True when joining a root-relative path onto rootDir stays inside rootDir.
 * Operations are built from parsed artifacts whose paths are already contained,
 * so this is a structural backstop: a path that escaped the parser (a regressed
 * caller, a hand-edited or corrupt lock) can never write or unlink outside the
 * workspace root.
 */
function staysWithinRoot(rootDir: string, rootRelativePath: string): boolean {
  const root = path.resolve(rootDir)
  const resolved = path.resolve(root, rootRelativePath)
  return resolved === root || resolved.startsWith(root + path.sep)
}

/**
 * True when the deepest already-existing ancestor of `absolutePath` physically
 * resolves under `rootDir`.
 *
 * `staysWithinRoot` is lexical, so a symlinked ancestor that is lexically under
 * the root (for example `.claude -> ~/.claude`) would pass it yet redirect a
 * filesystem touch OUTSIDE the workspace. This walks up from the target to the
 * first ancestor that exists on disk, resolves its realpath (following any links
 * in that existing prefix), and requires the result to be the root or under it. A
 * target whose entire chain is yet to be created resolves to the root itself,
 * which is contained.
 *
 * Applied on EVERY filesystem-touching path: directory creation (ensureDirs),
 * writes, link writes, and removals (via planRemovalResult and the prune walk).
 * lstat-at-the-final-component only spares the artifact path itself from being
 * followed; it does NOT spare a symlinked ANCESTOR (lstat on `.claude/x` follows
 * `.claude -> ~/.claude` and stats the outside file). This guard closes that gap
 * so a symlinked ancestor can never redirect a create, write, or unlink.
 */
function parentRealpathWithinRoot(
  rootDir: string,
  absolutePath: string,
): boolean {
  let rootReal: string
  try {
    rootReal = fs.realpathSync(path.resolve(rootDir))
  } catch {
    // The root itself does not resolve (it is created lazily during apply);
    // fall back to its lexical resolution. The lexical staysWithinRoot guard
    // still applies separately.
    rootReal = path.resolve(rootDir)
  }

  // Walk up to the deepest ancestor that exists, then realpath it. The target
  // file and any not-yet-created intermediate dirs are skipped.
  let ancestor = path.dirname(path.resolve(absolutePath))
  while (true) {
    let real: string | null = null
    try {
      real = fs.realpathSync(ancestor)
    } catch {
      const parent = path.dirname(ancestor)
      if (parent === ancestor) {
        // Reached the filesystem root without finding an existing ancestor.
        // Nothing physical to escape through; the lexical guard governs.
        return true
      }
      ancestor = parent
      continue
    }
    return real === rootReal || real.startsWith(rootReal + path.sep)
  }
}

/**
 * Whether `absoluteDir` is a directory or can become one through
 * `mkdirSync(..., { recursive: true })`. Walks up to the deepest path that
 * exists: a directory, or a symlink to one, can hold the missing rest. A
 * regular file or a dangling symlink in that position is the user's and leaves
 * the directory no home, so callers decline instead of letting mkdir throw
 * ENOTDIR, ENOENT, or EEXIST partway through a run.
 */
function directoryCanExist(absoluteDir: string): boolean {
  let candidate = path.resolve(absoluteDir)
  while (true) {
    try {
      fs.lstatSync(candidate)
    } catch {
      // Missing, or under a non-directory that the walk reaches next.
      const parent = path.dirname(candidate)
      if (parent === candidate) return true
      candidate = parent
      continue
    }
    try {
      return fs.statSync(candidate).isDirectory()
    } catch {
      // The path exists but cannot be followed: a dangling symlink.
      return false
    }
  }
}

/** Whether a root-relative path is the given ancestor or nested inside it. */
function isAtOrUnder(relativePath: string, ancestor: string): boolean {
  return relativePath === ancestor || relativePath.startsWith(`${ancestor}/`)
}

function materializeArtifacts({
  operations,
  rootDir,
}: {
  operations: ArtifactOperations
  rootDir: string
}): ArtifactOutcome[] {
  const outcomes: ArtifactOutcome[] = []

  // A linked→proxied flip removes the old skill symlink, then writes the proxy
  // package files under that same path. When the removal DECLINES — the symlink
  // is foreign (points somewhere we don't manage), so we leave it — every later
  // op under that path would act THROUGH the surviving symlink, mutating the
  // user's target directory. parentRealpathWithinRoot only refuses a symlink that
  // escapes the root; one aimed at another in-root directory slips past it.
  // planLinkRemovalResult is side-effect free, so predict the declines up front
  // (from the same initial disk state executeLinkRemoval will see — nothing below
  // touches these symlink paths) and gate every nested write, link, and dir
  // creation on them, turning a would-be write-through into an honest decline.
  const declinedLinkPaths = operations.linkRemovals
    .filter((removal) => planLinkRemovalResult(removal, rootDir) === 'declined')
    .map((removal) => removal.rootRelativePath)

  const isUnderDeclinedLink = (relativePath: string): boolean =>
    declinedLinkPaths.some((declined) => isAtOrUnder(relativePath, declined))

  for (const dir of operations.ensureDirs) {
    if (!staysWithinRoot(rootDir, dir)) continue
    if (isUnderDeclinedLink(dir)) continue
    const absoluteDir = path.join(rootDir, dir)
    // A symlinked ancestor lexically under the root can redirect the mkdir
    // outside the workspace (e.g. `.agents -> /outside` would make
    // ensureDirs(['.agents/skills']) create `/outside/skills`). Refuse it. The
    // lexical guard above is necessary but not sufficient on its own.
    if (!parentRealpathWithinRoot(rootDir, absoluteDir)) continue
    // A blocked directory gets no mkdir; each write under it declines itself.
    if (!directoryCanExist(absoluteDir)) continue
    fs.mkdirSync(absoluteDir, { recursive: true })
  }
  for (const removal of operations.removals) {
    outcomes.push(executeRemoval(removal, rootDir))
  }
  for (const removal of operations.linkRemovals) {
    outcomes.push(executeLinkRemoval(removal, rootDir))
  }
  for (const write of operations.writes) {
    if (isUnderDeclinedLink(write.rootRelativePath)) {
      outcomes.push({
        rootRelativePath: write.rootRelativePath,
        operation: 'write',
        result: 'declined',
      })
      continue
    }
    outcomes.push(executeWrite(write, rootDir))
  }
  for (const write of operations.linkWrites) {
    if (isUnderDeclinedLink(write.rootRelativePath)) {
      outcomes.push({
        rootRelativePath: write.rootRelativePath,
        operation: 'link',
        result: 'declined',
      })
      continue
    }
    outcomes.push(executeLinkWrite(write, rootDir))
  }

  return outcomes
}

/**
 * The result a file removal would produce against current disk state, with no
 * filesystem change. The executor calls this to decide whether to unlink, and
 * the dry-run path (clean --dry-run) calls it directly to report the would-be
 * outcome, so both share one decision tree and cannot drift.
 */
function planRemovalResult(
  removal: ArtifactRemoval,
  rootDir: string,
): ArtifactOutcome['result'] {
  if (!staysWithinRoot(rootDir, removal.rootRelativePath)) {
    return 'declined'
  }
  const absolutePath = path.join(rootDir, removal.rootRelativePath)
  // A symlinked ANCESTOR lexically under the root (e.g. `.claude -> ~/.claude`)
  // would let the lstat below resolve through the link and an unlink delete the
  // outside file when its bytes match the ledger hash. lstat only spares the
  // FINAL component from being followed, not an ancestor; this guard closes that
  // gap. Shared by executeRemoval and the clean --dry-run reporting path, so the
  // two cannot drift.
  if (!parentRealpathWithinRoot(rootDir, absolutePath)) {
    return 'declined'
  }
  // lstat (not exists/stat) so the proof never follows a symlink: a user who
  // replaced a managed file with a symlink keeps it, even if the symlink's
  // target bytes happen to match the recorded hash. A dangling symlink lstats
  // fine here but is not a regular file, so it is declined rather than read as
  // missing, which would otherwise let an uninstall delete the lock while the
  // user's symlink survives.
  let stats: fs.Stats
  try {
    stats = fs.lstatSync(absolutePath)
  } catch {
    // Nothing at the path: the desired end state, reached another way.
    return 'missing'
  }
  // Only a real regular file can satisfy a file removal proof. A symlink,
  // directory, FIFO, socket, or device at this path is the user's and is
  // preserved.
  if (!stats.isFile()) {
    return 'declined'
  }
  if (!canModifyArtifact(absolutePath, removal.previousContentHash)) {
    return 'declined'
  }
  return 'applied'
}

function executeRemoval(
  removal: ArtifactRemoval,
  rootDir: string,
): ArtifactOutcome {
  const absolutePath = path.join(rootDir, removal.rootRelativePath)
  const result = planRemovalResult(removal, rootDir)
  if (result === 'applied') {
    fs.unlinkSync(absolutePath)
    if (removal.prune) {
      pruneEmptyParentDirs(
        path.dirname(absolutePath),
        removal.pruneWithin ? path.join(rootDir, removal.pruneWithin) : rootDir,
      )
    }
  }
  return {
    rootRelativePath: removal.rootRelativePath,
    operation: 'remove',
    result,
  }
}

function executeWrite(write: ArtifactWrite, rootDir: string): ArtifactOutcome {
  const absolutePath = path.join(rootDir, write.rootRelativePath)
  const outcome = (result: ArtifactOutcome['result']): ArtifactOutcome => ({
    rootRelativePath: write.rootRelativePath,
    operation: 'write',
    result,
  })

  if (!staysWithinRoot(rootDir, write.rootRelativePath)) {
    return outcome('declined')
  }
  // A symlinked ancestor lexically under the root can still point its target
  // outside the workspace; refuse to write through it. The lexical guard above
  // is necessary but not sufficient on its own.
  if (!parentRealpathWithinRoot(rootDir, absolutePath)) {
    return outcome('declined')
  }
  if (!canModifyArtifact(absolutePath, write.previousContentHash)) {
    return outcome('declined')
  }

  // A non-directory on any ancestor path (e.g. a file where the artifact's home
  // directory should be) means the artifact's home cannot exist; the squatter
  // is the user's. A symlinked ancestor that escapes the root was already
  // declined by parentRealpathWithinRoot above; one that stays within the root
  // resolves to a real directory and is fine to write into.
  const parentDir = path.dirname(absolutePath)
  if (!directoryCanExist(parentDir)) {
    return outcome('declined')
  }

  // The path is ours to write, but the desired bytes may already be on disk
  // (a second generate of unchanged sources). Skip the write so the outcome
  // and the file's mtime both stay truthful. Ownership was already re-proven
  // above; this check only narrows an otherwise-overwriting write.
  if (
    fs.existsSync(absolutePath) &&
    fs.statSync(absolutePath).isFile() &&
    fs.readFileSync(absolutePath, 'utf8') === write.content
  ) {
    // Content matches, but a harness file also carries an exec bit that can drift
    // on disk or flip in the source without any content change. The short-circuit
    // above would no-op that, so reconcile the mode here: chmod only when the
    // exec bits disagree with the desired state, and report `applied` because the
    // filesystem was changed. With no exec state desired the mode is left alone.
    if (write.executable !== undefined) {
      const desiredExecBits = write.executable ? 0o111 : 0
      if ((fs.statSync(absolutePath).mode & 0o111) !== desiredExecBits) {
        fs.chmodSync(absolutePath, 0o644 | desiredExecBits)
        return outcome('applied')
      }
    }
    return outcome('unchanged')
  }

  fs.mkdirSync(parentDir, { recursive: true })
  // Base mode is 0o644; only the exec bits ride along with a harness file, so the
  // source's read/write bits are never copied or leaked. Absent an
  // exec state, no mode is passed and the process default applies as before.
  writeAtomic(
    absolutePath,
    write.content,
    write.executable === undefined
      ? undefined
      : { mode: 0o644 | (write.executable ? 0o111 : 0) },
  )
  return outcome('applied')
}

function executeLinkWrite(
  write: ArtifactLinkWrite,
  rootDir: string,
): ArtifactOutcome {
  const absolutePath = path.join(rootDir, write.rootRelativePath)
  const outcome = (result: ArtifactOutcome['result']): ArtifactOutcome => ({
    rootRelativePath: write.rootRelativePath,
    operation: 'link',
    result,
  })

  if (!staysWithinRoot(rootDir, write.rootRelativePath)) {
    return outcome('declined')
  }
  // Refuse to create a managed symlink through a symlinked ancestor that escapes
  // the workspace root (e.g. a skills dir whose parent links outside).
  if (!parentRealpathWithinRoot(rootDir, absolutePath)) {
    return outcome('declined')
  }

  const currentTarget = readLinkTarget(absolutePath)
  if (currentTarget !== null) {
    // Already pointing where we would point it: adopt the link as-is without
    // touching the filesystem.
    if (currentTarget === write.target) {
      return outcome('unchanged')
    }
    // A target the plan proved managed, such as the recorded one: ours to retarget.
    if (write.acceptedTargets.includes(currentTarget)) {
      fs.unlinkSync(absolutePath)
      fs.symlinkSync(write.target, absolutePath)
      return outcome('applied')
    }
    // A symlink the user pointed somewhere else stays theirs.
    return outcome('declined')
  }

  // A non-symlink already occupying the path is the user's.
  if (fs.existsSync(absolutePath)) {
    return outcome('declined')
  }

  const parentDir = path.dirname(absolutePath)
  if (!directoryCanExist(parentDir)) {
    return outcome('declined')
  }

  fs.mkdirSync(parentDir, { recursive: true })
  fs.symlinkSync(write.target, absolutePath)
  return outcome('applied')
}

/**
 * The result a symlink removal would produce against current disk state, with
 * no filesystem change. Shared by the executor and the dry-run path, like
 * planRemovalResult, so a clean --dry-run cannot drift from a real clean.
 */
function planLinkRemovalResult(
  removal: ArtifactLinkRemoval,
  rootDir: string,
): ArtifactOutcome['result'] {
  if (!staysWithinRoot(rootDir, removal.rootRelativePath)) {
    return 'declined'
  }
  const absolutePath = path.join(rootDir, removal.rootRelativePath)
  // A symlinked ANCESTOR lexically under the root (e.g. `.agents/skills ->
  // /outside`) would let the unlink below delete an outside file even though
  // the id stays lexically within root. lstat/readlink only spare the FINAL
  // component from being followed, not an ancestor; this mirrors the physical
  // backstop planRemovalResult already applies for file removals.
  if (!parentRealpathWithinRoot(rootDir, absolutePath)) {
    return 'declined'
  }
  const currentTarget = readLinkTarget(absolutePath)
  if (currentTarget === null) {
    // Either nothing there (the desired end state) or a non-symlink the user
    // placed; existence decides which word the report uses.
    return fs.existsSync(absolutePath) ? 'declined' : 'missing'
  }
  if (!removal.acceptedTargets.includes(currentTarget)) {
    return 'declined'
  }
  return 'applied'
}

function executeLinkRemoval(
  removal: ArtifactLinkRemoval,
  rootDir: string,
): ArtifactOutcome {
  const absolutePath = path.join(rootDir, removal.rootRelativePath)
  const result = planLinkRemovalResult(removal, rootDir)
  if (result === 'applied') {
    fs.unlinkSync(absolutePath)
  }
  return {
    rootRelativePath: removal.rootRelativePath,
    operation: 'unlink',
    result,
  }
}

/** The symlink's target, or null when the path is absent or not a symlink. */
function readLinkTarget(absolutePath: string): string | null {
  try {
    return fs.readlinkSync(absolutePath)
  } catch {
    return null
  }
}

/**
 * Removes now-empty parent directories left by a nested artifact (one written
 * under a dedicated subdirectory), walking upward but never removing a non-empty
 * directory or escaping the project root.
 *
 * The lexical bound below is not enough on its own: a symlinked ancestor lexically
 * under the root (e.g. `.claude -> ~/.claude`) would let rmdir walk into a real
 * directory OUTSIDE the workspace. Each candidate directory is therefore realpath
 * checked and removed only when it physically resolves strictly under the root.
 */
function pruneEmptyParentDirs(startDir: string, rootDir: string): void {
  let rootReal: string
  try {
    rootReal = fs.realpathSync(path.resolve(rootDir))
  } catch {
    rootReal = path.resolve(rootDir)
  }
  const resolvedRoot = path.resolve(rootDir)
  let dir = path.resolve(startDir)

  while (dir !== resolvedRoot && dir.startsWith(resolvedRoot + path.sep)) {
    if (!fs.existsSync(dir) || fs.readdirSync(dir).length > 0) {
      break
    }
    // Resolve the candidate physically and require it to sit strictly under the
    // root. A symlinked ancestor that escaped the lexical bound is refused here,
    // so the prune walk can never rmdir an outside directory.
    let dirReal: string
    try {
      dirReal = fs.realpathSync(dir)
    } catch {
      break
    }
    if (!dirReal.startsWith(rootReal + path.sep)) {
      break
    }
    fs.rmdirSync(dir)
    dir = path.dirname(dir)
  }
}

/**
 * The ownership proof: a path may be touched when nothing exists there, or
 * when the on-disk content hashes to exactly what the ledger recorded.
 *
 * Uses lstat, never following a symlink at the artifact path: a user who
 * replaced a managed file with a symlink keeps it (the write is declined), even
 * if the link's target bytes happen to match the recorded hash, and a dangling
 * symlink counts as "something is here" rather than absent. This mirrors the
 * removal path's lstat reasoning so write and delete agree on what is ours.
 *
 * lstat here only governs the FINAL component. A symlinked ANCESTOR that escapes
 * the workspace is rejected separately by parentRealpathWithinRoot on both the
 * write and the removal path, so neither follows a redirecting ancestor link.
 */
function canModifyArtifact(
  artifactPath: string,
  previousContentHash: string | undefined,
): boolean {
  let stats: fs.Stats
  try {
    stats = fs.lstatSync(artifactPath)
  } catch {
    return true // Nothing at the path.
  }

  if (!previousContentHash) {
    return false
  }

  // Only a real regular file can satisfy the proof. A symlink, directory, or
  // special file at this path is the user's and is preserved.
  if (!stats.isFile()) {
    return false
  }

  return hashText(fs.readFileSync(artifactPath, 'utf8')) === previousContentHash
}

export {
  directoryCanExist,
  emptyOperations,
  materializeArtifacts,
  parentRealpathWithinRoot,
  planLinkRemovalResult,
  planRemovalResult,
  staysWithinRoot,
}
export type {
  ArtifactLinkRemoval,
  ArtifactLinkWrite,
  ArtifactOperations,
  ArtifactOutcome,
  ArtifactRemoval,
  ArtifactWrite,
}
