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
 * prove the existing symlink is Agentplan's to replace: the ledger-recorded
 * target plus any legacy spellings earlier versions created. A symlink
 * already pointing at `target` is adopted as-is.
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

function materializeArtifacts({
  operations,
  rootDir,
}: {
  operations: ArtifactOperations
  rootDir: string
}): ArtifactOutcome[] {
  const outcomes: ArtifactOutcome[] = []

  for (const dir of operations.ensureDirs) {
    if (!staysWithinRoot(rootDir, dir)) continue
    fs.mkdirSync(path.join(rootDir, dir), { recursive: true })
  }
  for (const removal of operations.removals) {
    outcomes.push(executeRemoval(removal, rootDir))
  }
  for (const removal of operations.linkRemovals) {
    outcomes.push(executeLinkRemoval(removal, rootDir))
  }
  for (const write of operations.writes) {
    outcomes.push(executeWrite(write, rootDir))
  }
  for (const write of operations.linkWrites) {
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
  if (!canModifyArtifact(absolutePath, write.previousContentHash)) {
    return outcome('declined')
  }

  // A non-directory squatting on the parent path (e.g. a file where the
  // artifact's home directory should be) means the artifact's home cannot
  // exist; the squatter is the user's.
  const parentDir = path.dirname(absolutePath)
  if (fs.existsSync(parentDir) && !fs.statSync(parentDir).isDirectory()) {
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
    return outcome('unchanged')
  }

  fs.mkdirSync(parentDir, { recursive: true })
  writeAtomic(absolutePath, write.content)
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

  const currentTarget = readLinkTarget(absolutePath)
  if (currentTarget !== null) {
    // Already pointing where we would point it: adopt the link as-is without
    // touching the filesystem.
    if (currentTarget === write.target) {
      return outcome('unchanged')
    }
    // A managed spelling from the ledger or a legacy version: ours to retarget.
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
  if (fs.existsSync(parentDir) && !fs.statSync(parentDir).isDirectory()) {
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
 */
function pruneEmptyParentDirs(startDir: string, rootDir: string): void {
  const resolvedRoot = path.resolve(rootDir)
  let dir = path.resolve(startDir)

  while (dir !== resolvedRoot && dir.startsWith(resolvedRoot + path.sep)) {
    if (!fs.existsSync(dir) || fs.readdirSync(dir).length > 0) {
      break
    }
    fs.rmdirSync(dir)
    dir = path.dirname(dir)
  }
}

/**
 * The ownership proof: a path may be touched when nothing exists there, or
 * when the on-disk content hashes to exactly what the ledger recorded.
 */
function canModifyArtifact(
  artifactPath: string,
  previousContentHash: string | undefined,
): boolean {
  if (!fs.existsSync(artifactPath)) {
    return true
  }

  if (!previousContentHash) {
    return false
  }

  if (!fs.statSync(artifactPath).isFile()) {
    return false
  }

  return hashText(fs.readFileSync(artifactPath, 'utf8')) === previousContentHash
}

export {
  emptyOperations,
  materializeArtifacts,
  planLinkRemovalResult,
  planRemovalResult,
}
export type {
  ArtifactLinkRemoval,
  ArtifactLinkWrite,
  ArtifactOperations,
  ArtifactOutcome,
  ArtifactRemoval,
  ArtifactWrite,
}
