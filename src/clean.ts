// The lock-driven uninstall transaction. `clean` removes everything a prior
// `generate` produced, using the lock's unified artifacts ledger as the
// manifest. Removal re-proves ownership by content hash (files) or link target
// (symlinks) at the moment of the unlink, so a user-edited (drifted) artifact
// is preserved, never clobbered. The lock and schema are deleted only after
// every owned artifact is gone, so a surviving drifted file is never orphaned.

import fs from 'node:fs'
import path from 'node:path'

import {
  materializeArtifacts,
  planLinkRemovalResult,
  planRemovalResult,
} from './artifacts/materialize.ts'
import type {
  ArtifactLinkRemoval,
  ArtifactOutcome,
  ArtifactRemoval,
} from './artifacts/materialize.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import { isRecord } from './validation.ts'
import { siblingGeneratedPath } from './paths.ts'
import { expectedContent } from './generate.ts'
import { scanGitignoreBlock, stripManagedGitignore } from './gitignore-block.ts'

/** What happened (or, on a dry run, would happen) to one owned artifact. */
type CleanArtifactReport = {
  path: string
  kind: 'file' | 'symlink'
  /**
   * 'removed': the unlink ran (or would run) because ownership was proven.
   * 'preserved': the on-disk content no longer matches the ledger proof, so it
   * is the user's and is left untouched. 'missing': nothing was there to remove.
   */
  state: 'removed' | 'preserved' | 'missing'
}

/** What happened (or would happen) to AGENTS.md, which is not ledger-owned. */
type CleanAgentsReport =
  /** On-disk bytes matched the deterministic re-assembly: safe to remove. */
  | { state: 'removed' }
  /** On-disk bytes diverged (user edited it) or could not be proven: kept. */
  | { state: 'preserved'; reason: 'drifted' | 'unverifiable' }
  /** No AGENTS.md on disk. */
  | { state: 'missing' }

/**
 * What happened (or would happen) to the managed `.gitignore` block. clean
 * strips it as part of the uninstall regardless of the config flag (it undoes
 * what generate added). 'stripped': the block was present and well-formed, so it
 * was removed (or, on a dry run, would be). 'absent': no managed block, nothing
 * to do. 'malformed': the markers are ambiguous (a stray or duplicate marker,
 * two blocks, or an out-of-order pair), so clean left the .gitignore UNTOUCHED
 * and the user must repair it by hand. The strip shares the same well-formed
 * scanner generate uses, so detection can never disagree with what strip acts on.
 */
type CleanGitignoreReport = { state: 'stripped' | 'absent' | 'malformed' }

/** What happened (or would happen) to the lock and schema files. */
type CleanMetaReport =
  /** Every owned artifact was removed, so the manifest itself was deleted. */
  | { state: 'deleted' }
  /**
   * The lock is kept so a future run still owns whatever was left behind.
   * `preservedCount` is on-disk paths preserved (a drifted file or symlink, or
   * a preserved AGENTS.md). `unaccountedCount` is lock entries that could not
   * be parsed back to a usable proof and so could not be safely removed; they
   * may still be on disk, so their presence alone retains the lock.
   */
  | { state: 'retained'; preservedCount: number; unaccountedCount: number }

type CleanResult =
  | { status: 'nothing-to-clean' }
  /**
   * The lock exists but could not be read as a manifest (corrupt JSON, not an
   * object, or no `artifacts` array). Clean removed and deleted NOTHING so the
   * real generated files are never orphaned under a deleted lock. Fails closed.
   */
  | { status: 'lock-unreadable' }
  | {
      status: 'cleaned'
      dryRun: boolean
      artifacts: CleanArtifactReport[]
      agents: CleanAgentsReport
      gitignore: CleanGitignoreReport
      meta: CleanMetaReport
    }

/**
 * The lock read, as a discriminated result so clean can fail closed. The old
 * reader collapsed a missing lock and a corrupt lock into the same empty array,
 * which let a corrupt lock report zero removals and then delete the lock and
 * schema while the real generated files stayed on disk, orphaning them forever.
 *
 *  - 'missing': no lock file. There is nothing to clean.
 *  - 'unreadable': the lock file exists but JSON.parse threw, it is not an
 *    object, or its `artifacts` is not an array. Clean removes and deletes
 *    nothing and reports the lock could not be read.
 *  - 'ok': `artifacts` is an array. `owned` is the entries that parsed with a
 *    usable proof; `unaccountedCount` is how many raw entries were dropped as
 *    malformed/proof-less/escaping. Those dropped entries may still be on disk
 *    and cannot be safely removed, so any positive count forces the lock to be
 *    retained.
 */
type LockReadResult =
  | { status: 'missing' }
  | { status: 'unreadable' }
  | { status: 'ok'; owned: OwnedArtifact[]; unaccountedCount: number }

function readLockForClean(lockPath: string): LockReadResult {
  if (!fs.existsSync(lockPath)) {
    return { status: 'missing' }
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
  } catch {
    return { status: 'unreadable' }
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.artifacts)) {
    return { status: 'unreadable' }
  }

  const rawCount = parsed.artifacts.length
  const owned = parseOwnedArtifacts(parsed.artifacts)

  return {
    status: 'ok',
    owned,
    unaccountedCount: rawCount - owned.length,
  }
}

/**
 * Whether a file artifact's removal should prune now-empty parent directories,
 * derived from its lock id prefix to match the generate/apply model exactly.
 * Only `skill:` artifacts live under an Agentplan-owned subtree (`.agents/skills`)
 * and may prune within it; `mcp:`, `instructions:`, and `custom-agent:` files
 * live in shared harness home directories (.vscode, .github, .junie, ...) that
 * Agentplan did not create, so clean must never remove a parent just because it
 * became empty. (Symlink removals never prune.)
 */
function filePrune(id: string): Pick<ArtifactRemoval, 'prune' | 'pruneWithin'> {
  if (id.startsWith('skill:')) {
    return { prune: true, pruneWithin: '.agents/skills' }
  }

  return { prune: false }
}

/** A file artifact's removal operation, proving ownership by content hash. */
function fileRemoval(artifact: {
  id: string
  path: string
  contentHash: string
}): ArtifactRemoval {
  return {
    rootRelativePath: artifact.path,
    previousContentHash: artifact.contentHash,
    ...filePrune(artifact.id),
  }
}

/** A symlink artifact's removal operation, proving ownership by link target. */
function symlinkRemoval(artifact: {
  path: string
  linkTarget: string
}): ArtifactLinkRemoval {
  return {
    rootRelativePath: artifact.path,
    acceptedTargets: [artifact.linkTarget],
  }
}

/**
 * Maps an executor (or planner) result for a removal into the clean report's
 * vocabulary. 'declined' means ownership could not be proven, which for clean
 * means the file is the user's and is preserved; 'unchanged' never arises for a
 * removal but maps to 'missing' defensively (nothing was removed).
 */
function artifactStateFromResult(
  result: ArtifactOutcome['result'],
): CleanArtifactReport['state'] {
  if (result === 'applied') return 'removed'
  if (result === 'declined') return 'preserved'
  return 'missing'
}

/**
 * The AGENTS.md decision. AGENTS.md is reassembled deterministically from the
 * same sources `generate` uses (`expectedContent`), so byte-equality proves
 * Agentplan produced the on-disk file and may remove it. Any divergence, or any
 * failure to compute the oracle (a config that no longer resolves), preserves
 * it: clean never clobbers a file it cannot prove it owns.
 */
function decideAgents(configPath: string, rootDir: string): CleanAgentsReport {
  const agentsPath = path.join(rootDir, 'AGENTS.md')
  // lstat, never exists/read: if the user replaced AGENTS.md with a symlink
  // (even one whose target bytes match the re-assembly), the proof must not
  // follow it and delete their link. Only a regular file is provable.
  let stats: fs.Stats

  try {
    stats = fs.lstatSync(agentsPath)
  } catch {
    return { state: 'missing' }
  }

  if (!stats.isFile()) {
    return { state: 'preserved', reason: 'unverifiable' }
  }

  let expected: string

  try {
    expected = expectedContent(configPath).content
  } catch {
    return { state: 'preserved', reason: 'unverifiable' }
  }

  const onDisk = fs.readFileSync(agentsPath, 'utf8')

  if (onDisk === expected) {
    return { state: 'removed' }
  }

  return { state: 'preserved', reason: 'drifted' }
}

/**
 * What clean should report (and do) about the managed `.gitignore` block, using
 * the SAME well-formed-block scanner generate's reconcile/strip use so detection
 * and action can never disagree. The substring check this replaced reported a
 * malformed block as strippable, then strip (which only acts on a well-formed
 * pair) left it in place, so clean falsely claimed it had stripped it. The
 * scanner returns 'present' (strippable), 'absent' (nothing to do), or
 * 'malformed' (leave untouched, warn).
 */
function gitignoreReportState(rootDir: string): CleanGitignoreReport['state'] {
  const state = scanGitignoreBlock(rootDir)

  if (state === 'present') return 'stripped'
  if (state === 'malformed') return 'malformed'
  return 'absent'
}

/**
 * Removes everything a prior generate produced, lock-first as the manifest.
 *
 * Fails closed on the lock read: a missing lock is `nothing-to-clean`; a lock
 * that exists but cannot be read as a manifest (corrupt JSON, not an object, or
 * no `artifacts` array) is `lock-unreadable` and removes and deletes NOTHING,
 * so the real generated files are never orphaned under a deleted lock.
 *
 * Ordering and safety, once the lock reads OK:
 *  1. Remove all owned artifacts (files and symlinks), each re-proving
 *     ownership at the unlink. A drifted artifact is preserved.
 *  2. Decide AGENTS.md by comparing its bytes to the deterministic re-assembly;
 *     remove only on an exact match, preserve otherwise.
 *  3. Delete the schema then the lock LAST, and ONLY when every artifact was
 *     removed (none preserved), AGENTS.md was not preserved, and every listed
 *     entry was accounted for (none dropped as malformed/proof-less). If
 *     anything was preserved or any entry could not be accounted for, keep the
 *     lock and schema so a future run still owns the survivors; never orphan an
 *     owned file by deleting the manifest under it.
 *
 * `agentplan.jsonc` (the user's source config) is never touched.
 *
 * On `dryRun`, the same proof checks run through the shared planners but no
 * unlink and no delete is performed; the report describes the would-be plan.
 */
function cleanWorkspace({
  configPath,
  dryRun = false,
}: {
  configPath: string
  dryRun?: boolean
}): CleanResult {
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')
  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')

  // Read the lock as a discriminated result so clean fails closed. A missing
  // lock is nothing to clean; an unreadable lock removes and deletes nothing
  // (never orphan the real files); only an OK lock proceeds.
  const lockRead = readLockForClean(lockPath)

  if (lockRead.status === 'missing') {
    return { status: 'nothing-to-clean' }
  }

  if (lockRead.status === 'unreadable') {
    return { status: 'lock-unreadable' }
  }

  const rootDir = path.dirname(path.resolve(configPath))
  const { owned } = lockRead
  // Entries that did not parse back to a usable proof. They may still be on
  // disk and cannot be safely removed, so their count alone retains the lock.
  const { unaccountedCount } = lockRead

  const fileRemovals = owned
    .filter((artifact) => artifact.kind === 'file')
    .map((artifact) => fileRemoval(artifact))

  const linkRemovals = owned
    .filter((artifact) => artifact.kind === 'symlink')
    .map(symlinkRemoval)

  // Map each owned path to its kind so report rows carry the right label
  // regardless of which removal list produced the outcome.
  const kindByPath = new Map(owned.map((a) => [a.path, a.kind]))

  // Step 1: artifacts. Real runs go through the unchanged executor; dry runs
  // go through the shared read-only planners, which run the identical decision
  // tree without unlinking.
  const removalOutcomes: ArtifactOutcome[] = dryRun
    ? [
        ...fileRemovals.map((removal) => ({
          rootRelativePath: removal.rootRelativePath,
          operation: 'remove' as const,
          result: planRemovalResult(removal, rootDir),
        })),
        ...linkRemovals.map((removal) => ({
          rootRelativePath: removal.rootRelativePath,
          operation: 'unlink' as const,
          result: planLinkRemovalResult(removal, rootDir),
        })),
      ]
    : materializeArtifacts({
        operations: {
          ensureDirs: [],
          writes: [],
          removals: fileRemovals,
          linkWrites: [],
          linkRemovals,
        },
        rootDir,
      })

  const artifacts: CleanArtifactReport[] = removalOutcomes.map((outcome) => ({
    path: outcome.rootRelativePath,
    kind: kindByPath.get(outcome.rootRelativePath) ?? 'file',
    state: artifactStateFromResult(outcome.result),
  }))

  // Step 2: AGENTS.md (not ledger-owned). The decision compares its bytes to
  // the deterministic re-assembly; remove it here only on an exact match and
  // only on a real run.
  const agents = decideAgents(configPath, rootDir)

  if (agents.state === 'removed' && !dryRun) {
    fs.rmSync(path.join(rootDir, 'AGENTS.md'), { force: true })
  }

  // Step 2b: the managed `.gitignore` block. clean strips it regardless of the
  // config flag (it undoes what generate added), preserving every other line.
  // The strip is bounded ownership: the markers bound exactly what agentplan
  // wrote, so no proof-by-hash is needed. It uses the same well-formed scanner
  // generate uses, so a malformed (ambiguous) marker shape is left UNTOUCHED and
  // reported as such, never falsely reported stripped. Stripping does not feed
  // the lock-retention decision; it is independent of the artifact survivors.
  const gitignore: CleanGitignoreReport = {
    state: gitignoreReportState(rootDir),
  }

  if (gitignore.state === 'stripped' && !dryRun) {
    stripManagedGitignore(rootDir)
  }

  // Step 3: lock + schema. Delete only when nothing was preserved AND every
  // listed entry was accounted for, so a surviving drifted file (or an entry
  // we could not parse and therefore could not remove) always still has a
  // manifest that owns it. Unaccounted entries fail closed: retain the lock.
  const preservedCount =
    artifacts.filter((report) => report.state === 'preserved').length +
    (agents.state === 'preserved' ? 1 : 0)

  let meta: CleanMetaReport

  if (preservedCount === 0 && unaccountedCount === 0) {
    if (!dryRun) {
      // Schema first, then the lock, so a crash between them never leaves a
      // lock without its schema (the inverse is the tolerable state: a stray
      // schema with no lock is ignored by every reader).
      fs.rmSync(schemaPath, { force: true })
      fs.rmSync(lockPath, { force: true })
    }

    meta = { state: 'deleted' }
  } else {
    meta = { state: 'retained', preservedCount, unaccountedCount }
  }

  return { status: 'cleaned', dryRun, artifacts, agents, gitignore, meta }
}

export { cleanWorkspace }
export type {
  CleanAgentsReport,
  CleanArtifactReport,
  CleanGitignoreReport,
  CleanMetaReport,
  CleanResult,
}
