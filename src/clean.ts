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
  parentRealpathWithinRoot,
  planLinkRemovalResult,
  planRemovalResult,
  staysWithinRoot,
} from './artifacts/materialize.ts'
import type {
  ArtifactLinkRemoval,
  ArtifactOutcome,
  ArtifactRemoval,
} from './artifacts/materialize.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import type { OwnedArtifact, OwnedEntryArtifact } from './artifacts/ledger.ts'
import {
  entryProofPasses,
  executeOwnedEntryOperation,
} from './artifacts/owned-entry.ts'
import type {
  OwnedEntryChange,
  OwnedEntryFormatStrategy,
  OwnedEntryOperation,
  OwnedEntryResult,
} from './artifacts/owned-entry.ts'
import { isRecord } from './validation.ts'
import { resolveOwnedEntryStrategy } from './mcp/owned-entry-resolver.ts'
import { migrateOwnedEntryLock } from './mcp/owned-entry-migration.ts'
import { OWNED_ENTRY_MCP_SURFACES } from './mcp/owned-entry-surfaces.ts'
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

/**
 * What happened (or, on a dry run, would happen) to one owned-entry record: the
 * managed server entries agentplan spliced into a user-owned native config file.
 * clean removes the entries in place and NEVER deletes the file (design-04), so
 * this is a per-entry report, not a whole-file removal. `entries` carries each
 * managed entry's fate: 'removed' spliced it out, 'preserved' left a drifted
 * entry as the user's, 'missing' found it already gone.
 *
 * `unresolvedStrategy` is true when clean had no format strategy for this
 * record's file (no production surface emits owned-entry records yet, and clean
 * cannot parse the file without one). The record's entries are then left
 * untouched and the lock is retained, failing closed exactly like an
 * unaccountable whole-file entry.
 */
type CleanOwnedEntryReport = {
  path: string
  entries: OwnedEntryChange[]
  unresolvedStrategy: boolean
}

/**
 * Resolves the format strategy for one owned-entry record so clean can splice
 * its managed entries out. Returns undefined when no strategy is known for the
 * record's file. Production has no resolver yet (the JSONC/TOML strategies are
 * later beads), so clean's default resolves nothing and every owned-entry record
 * fails closed to lock retention; tests inject a resolver to exercise removal.
 */
type OwnedEntryStrategyResolver = (
  record: OwnedEntryArtifact,
) => OwnedEntryFormatStrategy | undefined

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
      /**
       * Per-file owned-entry removals (managed entries spliced out of user-owned
       * native config files, opencode.json and .gemini/settings.json).
       */
      ownedEntries: CleanOwnedEntryReport[]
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
  | {
      status: 'ok'
      owned: OwnedArtifact[]
      unaccountedCount: number
    }

function readLockForClean(lockPath: string, rootDir: string): LockReadResult {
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

  // Pre-plan migration, degrade-to-preserve (design-04). clean has no config in
  // scope, so it runs the migration with `mcp: undefined`: a whole-file `mcp:<id>`
  // record for an owned-entry surface (opencode/Gemini/codex) that hash-matches an
  // agentplan-authored file (Case A) is converted to per-entry ownership here, so
  // the removal planning below splices ENTRIES out and never whole-file-deletes
  // the user's config file; a drift-divorced (Case B) or unparseable (Case C)
  // file cannot be judged without the config, so its whole-file claim is preserved
  // and left untouched. Without this, a whole-file record whose hash still matches
  // an unedited file would be planned as a normal file removal and DELETE the
  // user-owned file — the exact hazard design-04 forbids.
  //
  // `carryForward` carries the preserved Case B/C whole-file claims NORMALIZED to
  // the unified shape (a legacy-only `mcp.targets[]` claim lives nowhere in
  // `migrated.lock.artifacts`, only here). They are merged into the artifact list
  // clean reasons over so the preserved claim is counted toward lock retention:
  // deleting the lock/schema would drop the ownership the next generate needs to
  // migrate. The path-level removal filter (cleanWorkspace) keeps them from ever
  // being actioned as a whole-file unlink.
  const migrated = migrateOwnedEntryLock(parsed, undefined, rootDir)
  const migratedLock = isRecord(migrated.lock) ? migrated.lock : parsed
  const migratedArtifacts = Array.isArray(migratedLock.artifacts)
    ? migratedLock.artifacts
    : []
  // Merge only carry-forward records not already present in the artifacts list.
  // A unified Case C record stays in `migrated.lock.artifacts` AND is carried
  // forward (a normalized copy), so a naive concat would double-count it; a
  // legacy-only claim lives ONLY in carryForward (`parseOwnedArtifacts` never
  // reads `mcp.targets[]`), so it must be added. Dedupe by (id, path) to keep
  // exactly one record per preserved claim.
  const presentKeys = new Set(
    migratedArtifacts
      .filter(isRecord)
      .map((entry) => `${String(entry.id)} ${String(entry.path)}`),
  )
  const uniqueCarryForward = migrated.carryForward.filter(
    (record) => !presentKeys.has(`${record.id} ${record.path}`),
  )
  const artifacts = [...migratedArtifacts, ...uniqueCarryForward]

  const rawCount = artifacts.length
  const owned = parseOwnedArtifacts(artifacts)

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

/**
 * The set of root-relative paths agentplan owns per ENTRY, never as a whole file
 * (opencode.json, .gemini/settings.json, .codex/config.toml). Under design-04 these
 * three files are user-owned; agentplan only ever splices individual MCP server
 * entries into them. clean must therefore NEVER plan a whole-file unlink of any of
 * these paths, whatever a lock record's id or kind says.
 */
const OWNED_ENTRY_SURFACE_PATHS = new Set(
  OWNED_ENTRY_MCP_SURFACES.map((surface) => surface.artifactPath),
)

/**
 * True for a whole-file `file` record whose PATH is one agentplan owns per entry
 * (opencode.json / .gemini/settings.json / .codex/config.toml). The check is on the
 * PATH, not the ledger id: a record with a malformed or renamed id (e.g.
 * `mcp:opencode-old`) pointing at `opencode.json` is still a whole-file claim over a
 * user-owned file, and deleting that file is exactly the hazard design-04 forbids.
 * Enforcing the invariant by path — not by recognizing a well-formed id — makes it
 * hold by construction: no lock state can route one of these paths into a
 * whole-file removal. agentplan never legitimately whole-file-owns these paths, so
 * there is no false-preserve risk. Entry-splicing (`owned-entries` records) is
 * unaffected — those are not `file` records.
 */
function isOwnedEntrySurfaceFilePath(record: OwnedArtifact): boolean {
  return record.kind === 'file' && OWNED_ENTRY_SURFACE_PATHS.has(record.path)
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

/** Maps an owned-entry executor (or planner) result into the clean report state. */
function ownedEntryChangeFromResult(
  name: string,
  result: OwnedEntryResult,
): OwnedEntryChange {
  // Removal outcomes: 'applied' spliced the entry out (removed), 'declined' is a
  // drifted entry left as the user's (preserved), 'missing' was already gone.
  // 'unchanged' cannot arise for a removal but maps defensively to 'missing'.
  const state: OwnedEntryResult =
    result === 'applied' || result === 'declined' || result === 'missing'
      ? result
      : 'missing'

  // Every clean desire is a removal, so the action flag is constant here.
  return { name, result: state, removed: true }
}

/**
 * The removal operation that splices every managed entry of an owned-entry
 * record out of its file. Each entry becomes a removal desire; the record's
 * recorded per-entry hashes are the touch-time proofs, so a drifted entry
 * (user-edited) fails its proof and is preserved. The file is never deleted.
 */
function ownedEntryRemovalOperation(
  record: OwnedEntryArtifact,
  strategy: OwnedEntryFormatStrategy,
): OwnedEntryOperation {
  return {
    ledgerId: record.id,
    rootRelativePath: record.path,
    desiredEntries: Object.keys(record.entries).map((name) => ({
      name,
      removed: true,
    })),
    previousHashes: record.entries,
    strategy,
  }
}

/**
 * The would-be per-entry removal states for an owned-entry record, computed with
 * NO filesystem change (the dry-run path). Mirrors the executor's decision tree
 * verdict by verdict, so a dry run and a real clean report the same fates:
 *
 * - Absent file: every entry 'missing' (the executor's removals-only birth path
 *   — nothing to remove, the desired end state already holds).
 * - EXISTING file that is a squatter (symlink, directory, special file), fails
 *   the containment guards, or does not parse: every entry 'declined', matching
 *   the executor's declineWholeOperation. Reporting these as 'missing' would let
 *   a dry run predict lock deletion while the real run declines and retains it.
 * - Parsed file, per entry: absent is 'missing', proof-passing is 'applied'
 *   (would be spliced out), a failed proof is 'declined' (drifted, preserved).
 */
function planOwnedEntryRemovals(
  record: OwnedEntryArtifact,
  strategy: OwnedEntryFormatStrategy,
  rootDir: string,
): OwnedEntryChange[] {
  const names = Object.keys(record.entries)
  const allEntries = (result: OwnedEntryResult): OwnedEntryChange[] =>
    names.map((name) => ownedEntryChangeFromResult(name, result))

  const absolutePath = path.join(rootDir, record.path)

  // Containment, exactly as the executor refuses it: an escaping path or a
  // symlinked ancestor redirecting outside the root declines the whole record.
  if (
    !staysWithinRoot(rootDir, record.path) ||
    !parentRealpathWithinRoot(rootDir, absolutePath)
  ) {
    return allEntries('declined')
  }

  // lstat, never following a symlink at the path: a user who replaced the config
  // with a symlink keeps it, mirroring the executor's readFileState.
  let stats: fs.Stats

  try {
    stats = fs.lstatSync(absolutePath)
  } catch {
    // No file at all: nothing to remove, the desired end state holds.
    return allEntries('missing')
  }

  if (!stats.isFile()) {
    // A squatter (symlink, directory, special file) is the user's: the executor
    // declines the whole operation, so the plan must predict the same.
    return allEntries('declined')
  }

  let doc: unknown

  try {
    doc = strategy.parse(fs.readFileSync(absolutePath, 'utf8'))
  } catch {
    doc = undefined
  }

  if (doc === undefined) {
    // The file EXISTS but cannot be read or parsed: the executor fails closed
    // and declines everything, leaving the file untouched and the lock's claims
    // live. Predicting 'missing' here would falsely promise a full clean.
    return allEntries('declined')
  }

  return names.map((name) => {
    const current = strategy.extractEntryValue(doc, name)

    if (current === undefined) {
      return ownedEntryChangeFromResult(name, 'missing')
    }

    const proven = entryProofPasses(strategy, doc, name, record.entries[name])

    return ownedEntryChangeFromResult(name, proven ? 'applied' : 'declined')
  })
}

/**
 * Cleans every owned-entry record: splices its managed entries out of the
 * user-owned file (never deleting the file), reporting each entry's fate. A
 * record whose format strategy cannot be resolved is left entirely untouched and
 * flagged `unresolvedStrategy` so the lock is retained (fail closed). Dry runs
 * predict the same states through the shared decision without touching disk.
 */
function cleanOwnedEntryRecords(
  records: OwnedEntryArtifact[],
  resolveStrategy: OwnedEntryStrategyResolver,
  rootDir: string,
  dryRun: boolean,
): CleanOwnedEntryReport[] {
  return records.map((record) => {
    const strategy = resolveStrategy(record)

    if (!strategy) {
      return {
        path: record.path,
        entries: Object.keys(record.entries).map((name) => ({
          name,
          result: 'declined',
          removed: true,
        })),
        unresolvedStrategy: true,
      }
    }

    const entries = dryRun
      ? planOwnedEntryRemovals(record, strategy, rootDir)
      : executeOwnedEntryOperation(
          ownedEntryRemovalOperation(record, strategy),
          rootDir,
        ).entries.map((change) =>
          ownedEntryChangeFromResult(change.name, change.result),
        )

    return { path: record.path, entries, unresolvedStrategy: false }
  })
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
  resolveOwnedEntryStrategy: resolveStrategy = resolveOwnedEntryStrategy,
}: {
  configPath: string
  dryRun?: boolean
  /**
   * Resolves the format strategy for an owned-entry record so its managed
   * entries can be spliced out. Defaults to the production resolver, which maps
   * opencode/Gemini owned-entry records to their JSONC strategy from the lock
   * alone (Codex/TOML resolves to nothing until its bead, failing closed).
   * Tests inject a strategy to exercise removal against a chosen shape.
   */
  resolveOwnedEntryStrategy?: OwnedEntryStrategyResolver
}): CleanResult {
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')
  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')
  const rootDir = path.dirname(path.resolve(configPath))

  // Read the lock as a discriminated result so clean fails closed. A missing
  // lock is nothing to clean; an unreadable lock removes and deletes nothing
  // (never orphan the real files); only an OK lock proceeds. The read runs the
  // degrade-to-preserve owned-entry migration, so a whole-file record for an
  // owned-entry surface is converted to per-entry (Case A) or preserved (Case
  // B/C) before removals are planned — never whole-file-deleted.
  const lockRead = readLockForClean(lockPath, rootDir)

  if (lockRead.status === 'missing') {
    return { status: 'nothing-to-clean' }
  }

  if (lockRead.status === 'unreadable') {
    return { status: 'lock-unreadable' }
  }

  // Entries that did not parse back to a usable proof. They may still be on
  // disk and cannot be safely removed, so their count alone retains the lock.
  const { unaccountedCount, owned: allOwned } = lockRead

  // A `file` record whose PATH is an owned-entry surface path (opencode.json /
  // .gemini/settings.json / .codex/config.toml) must NEVER be actioned as a
  // whole-file removal — those files are user-owned by declaration (design-04),
  // regardless of the record's id. Such a record can survive clean's
  // degrade-to-preserve migration as a Case B/C claim it could not convert (a
  // drift-divorced or unparseable file, judgeable only with the config generate
  // has), or as a malformed/renamed-id record migration never recognized. Either
  // way it is set aside here: excluded from removals by PATH so no lock state can
  // route it into a whole-file unlink, and counted as a preserved survivor so the
  // lock is retained until a generate can migrate it.
  const preservedWholeFileRecords = allOwned.filter(isOwnedEntrySurfaceFilePath)
  const owned = allOwned.filter(
    (artifact) => !isOwnedEntrySurfaceFilePath(artifact),
  )

  const fileRemovals = owned
    .filter((artifact) => artifact.kind === 'file')
    .map((artifact) => fileRemoval(artifact))

  const linkRemovals = owned
    .filter((artifact) => artifact.kind === 'symlink')
    .map(symlinkRemoval)

  // Map each owned path to its kind so report rows carry the right label
  // regardless of which removal list produced the outcome. Owned-entry records
  // are excluded: clean removes managed entries in place and never deletes these
  // user-owned files (design-04), so they produce no whole-file removal outcome
  // and never appear in a report row.
  const kindByPath = new Map(
    owned
      .filter(
        (
          artifact,
        ): artifact is Exclude<typeof artifact, { kind: 'owned-entries' }> =>
          artifact.kind !== 'owned-entries',
      )
      .map((a) => [a.path, a.kind]),
  )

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

  // Step 1b: owned-entry records. clean splices each record's managed entries
  // out of its user-owned file (never deleting the file, never pruning its
  // tree), re-proving ownership per entry so a drifted entry is preserved. A
  // record with no resolvable strategy is left untouched and retains the lock.
  const ownedEntryRecords = owned.filter(
    (artifact): artifact is OwnedEntryArtifact =>
      artifact.kind === 'owned-entries',
  )
  const ownedEntries = cleanOwnedEntryRecords(
    ownedEntryRecords,
    resolveStrategy,
    rootDir,
    dryRun,
  )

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
  //
  // Owned-entry records join this decision so a lock whose ONLY records are
  // owned-entry records is not deleted while their claims are still live: a
  // record with any drifted (preserved) entry keeps a live claim and counts as
  // preserved, and a record whose strategy could not be resolved could not be
  // acted on at all and counts as unaccounted. Only once every managed entry of
  // a record is removed or already missing does that record stop blocking
  // deletion — matching design-04's "after a clean that removed all managed
  // entries, the records (and then possibly the lock) may go".
  const ownedEntryPreservedCount = ownedEntries.filter(
    (report) =>
      !report.unresolvedStrategy &&
      report.entries.some((entry) => entry.result === 'declined'),
  ).length

  const ownedEntryUnaccountedCount = ownedEntries.filter(
    (report) => report.unresolvedStrategy,
  ).length

  // A preserved owned-entry-surface whole-file record (a Case B/C claim clean's
  // migration could not convert) was never actioned; it is a live claim over a
  // user-owned file, so it retains the lock exactly like a drifted survivor.
  const preservedCount =
    artifacts.filter((report) => report.state === 'preserved').length +
    ownedEntryPreservedCount +
    preservedWholeFileRecords.length +
    (agents.state === 'preserved' ? 1 : 0)

  const totalUnaccountedCount = unaccountedCount + ownedEntryUnaccountedCount

  let meta: CleanMetaReport

  if (preservedCount === 0 && totalUnaccountedCount === 0) {
    if (!dryRun) {
      // Schema first, then the lock, so a crash between them never leaves a
      // lock without its schema (the inverse is the tolerable state: a stray
      // schema with no lock is ignored by every reader).
      fs.rmSync(schemaPath, { force: true })
      fs.rmSync(lockPath, { force: true })
    }

    meta = { state: 'deleted' }
  } else {
    meta = {
      state: 'retained',
      preservedCount,
      unaccountedCount: totalUnaccountedCount,
    }
  }

  return {
    status: 'cleaned',
    dryRun,
    artifacts,
    ownedEntries,
    agents,
    gitignore,
    meta,
  }
}

export { cleanWorkspace }
export type {
  CleanAgentsReport,
  CleanArtifactReport,
  CleanGitignoreReport,
  CleanMetaReport,
  CleanOwnedEntryReport,
  CleanResult,
  OwnedEntryStrategyResolver,
}
