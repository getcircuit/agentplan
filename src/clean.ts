// The lock-driven uninstall transaction. `clean` removes everything a prior
// `generate` produced, using the lock's unified artifacts ledger as the
// manifest. Removal re-proves content and physical path identity immediately
// before commit, preserving drifted artifacts. The commit revokes authority
// first by deleting or rewriting the lock, then strips only the revoked claims;
// surviving artifact claims keep the lock.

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
import {
  parseOwnedArtifacts,
  serializeOwnedArrayEntryRecord,
  serializeOwnedEntryRecord,
} from './artifacts/ledger.ts'
import type {
  OwnedArrayArtifact,
  OwnedArtifact,
  OwnedEntryArtifact,
  OwnedEntryHashes,
} from './artifacts/ledger.ts'
import {
  computeOwnedEntryEdit,
  entryProofPasses,
  executeFileSteps,
} from './artifacts/owned-entry.ts'
import type {
  OwnedEntryChange,
  OwnedEntryFormatStrategy,
  OwnedEntryOperation,
  OwnedEntryResult,
} from './artifacts/owned-entry.ts'
import { isRecord } from './validation.ts'
import {
  computeSettingsMergeEdit,
  declinedSettingsMergeEdit,
} from './settings/settings-merge.ts'
import type {
  SettingsMergeEdit,
  SettingsMergeOperation,
} from './settings/settings-merge.ts'
import { resolveSettingsArrayCleanOperation } from './settings/settings-resolver.ts'
import { resolveOwnedEntryStrategy } from './owned-entry-resolver.ts'
import { migrateOwnedEntryLock } from './mcp/owned-entry-migration.ts'
import { isOwnedEntrySurfacePath } from './owned-entry-paths.ts'
import { canonicalizeRootRelativePath, siblingGeneratedPath } from './paths.ts'
import { expectedContent } from './generate.ts'
import { scanGitignoreBlock, stripManagedGitignore } from './gitignore-block.ts'
import { writeIfChanged } from './write-atomic.ts'
import { MANAGED_MARKER, managedPackageHash } from './managed-packages.ts'

/** What happened (or, on a dry run, would happen) to one owned artifact. */
type CleanArtifactReport = {
  path: string
  kind: 'file' | 'symlink' | 'native-file' | 'package'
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

/**
 * What happened (or, on a dry run, would happen) to one owned-array-entries record
 * (design-08): the managed array ELEMENTS agentplan merged into a user-owned
 * settings file (`.claude/settings.json`'s `permissions.allow`, ...). clean
 * splices agentplan's owned elements out in place, preserving the user's elements
 * and never deleting the file.
 *
 * Under the three-phase clean model, an array record is stripped uniformly with
 * every other record kind: clean rewrites the lock dropping the stripped record's
 * claim, so the strip is safe whether the lock is deleted or rewritten. The gate
 * that once left array records alone on a retained lock is gone; only an UNKNOWN
 * (unparseable) raw lock artifact forces the whole lock to be retained byte-for-byte
 * (no record is stripped at all in that case).
 *
 * - 'removed': agentplan's owned elements were spliced out (or nothing of ours was
 *   left to strip); the record's claim is dropped or reduced to its survivors.
 * - 'relinquished': the strip DECLINED against a PARSED file (a layout the splicer
 *   cannot edit), so the element is left on disk. Ownership is RE-PROVEN against the
 *   live document, so the claim keeps only what still proves out; the orphaned element
 *   never becomes stale deletion authority.
 * - 'retained': the strip declined against an UNINSPECTED file (unparseable, squatter,
 *   or containment refusal), so agentplan could not read it. Its prior claim is kept
 *   fail-closed and its element left in place; a byte-for-byte fail-closed clean also
 *   reports every array record 'retained'.
 * - 'unresolved': no strategy is known for this record (an unknown/tampered surface
 *   id or path), so it is left untouched and its claim kept, failing closed exactly
 *   like an unresolvable owned-entry record.
 */
type CleanArrayEntryReport = {
  path: string
  state: 'removed' | 'relinquished' | 'retained' | 'unresolved'
}

/**
 * Builds the array-element strip operation for one owned-array-entries record so
 * clean can splice its owned elements out, or undefined when no settings surface
 * owns the record (unknown/tampered id or path). Defaults to the production
 * settings resolver; tests may inject one.
 */
type ArrayCleanOperationResolver = (
  record: OwnedArrayArtifact,
) => SettingsMergeOperation | undefined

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
 * 'retained' means a valid block was observed but the whole transaction failed
 * closed before any strip was attempted.
 */
type CleanGitignoreReport = {
  state: 'stripped' | 'absent' | 'malformed' | 'retained'
}

/** What happened (or would happen) to the lock and schema files. */
type CleanMetaReport =
  /** Every owned artifact was removed, so the manifest itself was deleted. */
  | { state: 'deleted' }
  /**
   * The lock is kept so a future run still owns whatever was left behind. It was
   * either REWRITTEN dropping the stripped records' claims and keeping the drifted
   * survivors' claims (the common case), or, when an UNKNOWN raw artifact made the
   * lock unsafe to rewrite, retained BYTE-FOR-BYTE with nothing stripped.
   * `preservedCount` is the survivors whose claim was kept (a drifted file, symlink,
   * or entry, a re-proven settings element, a preserved whole-file surface record,
   * or a preserved AGENTS.md). `unaccountedCount` is records that could not be parsed
   * back to a usable proof, or whose surface strategy could not be resolved, so they
   * could not be safely acted on and their claim was kept fail-closed.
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
      /**
       * Per-file owned-array-entries splices (managed array elements removed from
       * user-owned settings files, `.claude/settings.json` permissions, ...).
       */
      arrayEntries: CleanArrayEntryReport[]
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
      /**
       * The migrated lock document (all fields but `artifacts`), used as the base
       * for a rewritten lock: clean replaces `artifacts` with the surviving records'
       * canonical serialization and preserves every other field. Never written on the
       * byte-for-byte fail-closed path, where the original file is left untouched.
       */
      baseLock: Record<string, unknown>
      /** Exact Phase-A bytes used to parse and plan the lock. */
      lockBytes: string
    }

type ClaimedGrains = {
  wholePath: boolean
  logicalPaths: string[][]
}

type OwnershipPathIdentity = {
  key: string
  fingerprint: string
  safe: boolean
}

function nodeFingerprint(stats: fs.BigIntStats, includeCtime = false): string {
  let kind = 'other'
  if (stats.isFile()) kind = 'file'
  else if (stats.isDirectory()) kind = 'directory'
  else if (stats.isSymbolicLink()) kind = 'symlink'
  // An inode can be reused after an unlink. The leaf ctime changes when a
  // replacement is created, preventing a same-byte replacement from inheriting
  // deletion authority during clean's plan-to-commit window. Ancestor ctimes
  // remain excluded: clean can remove a managed sibling in the same directory
  // before it strips this file.
  const ctime = includeCtime ? `:${stats.ctimeNs}` : ''
  return `${stats.dev}:${stats.ino}${ctime}:${kind}`
}

function sameOwnershipPath(
  left: OwnershipPathIdentity,
  right: OwnershipPathIdentity,
): boolean {
  return (
    left.safe &&
    right.safe &&
    left.key === right.key &&
    left.fingerprint === right.fingerprint
  )
}

function ownershipPathIdentity(
  rootDir: string,
  rootRelativePath: string,
): OwnershipPathIdentity {
  const canonical = canonicalizeRootRelativePath(rootRelativePath)
  if (!staysWithinRoot(rootDir, canonical)) {
    return { key: canonical, fingerprint: '', safe: false }
  }

  const parts = canonical.split('/').filter(Boolean)
  const physicalParts: string[] = []
  const fingerprints: string[] = []
  let currentDir = rootDir

  for (const [index, part] of parts.entries()) {
    const candidate = path.join(currentDir, part)
    let stats: fs.BigIntStats

    try {
      stats = fs.lstatSync(candidate, { bigint: true })
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') {
        physicalParts.push(...parts.slice(index))
        fingerprints.push(`missing:${parts.slice(index).join('/')}`)
        return {
          key: physicalParts.join('/'),
          fingerprint: fingerprints.join('/'),
          safe: true,
        }
      }
      return { key: canonical, fingerprint: '', safe: false }
    }

    const directoryEntries = fs.readdirSync(currentDir)
    let actualPart = directoryEntries.find((entry) => entry === part)

    if (actualPart === undefined) {
      actualPart = directoryEntries.find((entry) => {
        if (entry.toLowerCase() !== part.toLowerCase()) return false
        try {
          const entryStats = fs.lstatSync(path.join(currentDir, entry), {
            bigint: true,
          })
          return entryStats.dev === stats.dev && entryStats.ino === stats.ino
        } catch {
          return false
        }
      })
    }

    if (actualPart === undefined) {
      return { key: canonical, fingerprint: '', safe: false }
    }
    physicalParts.push(actualPart)
    fingerprints.push(nodeFingerprint(stats, index === parts.length - 1))

    if (index < parts.length - 1 && stats.isSymbolicLink()) {
      return {
        key: physicalParts.join('/'),
        fingerprint: fingerprints.join('/'),
        safe: false,
      }
    }
    currentDir = path.join(currentDir, actualPart)
  }

  return {
    key: physicalParts.join('/'),
    fingerprint: fingerprints.join('/'),
    safe: true,
  }
}

function parseClaimedArrayPath(key: string): string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(key)
    return Array.isArray(parsed) &&
      parsed.every((part) => typeof part === 'string')
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}

function pathsOverlap(left: string[], right: string[]): boolean {
  const sharedLength = Math.min(left.length, right.length)
  for (let index = 0; index < sharedLength; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/** Counts lock claims that independently authorize mutation of the same grain. */
function conflictingOwnershipCount(
  owned: OwnedArtifact[],
  rootDir: string,
  resolveStrategy: OwnedEntryStrategyResolver,
): number {
  const byPath = new Map<string, ClaimedGrains>()
  let conflicts = 0

  for (const record of owned) {
    const identity = ownershipPathIdentity(rootDir, record.path)
    if (!identity.safe) {
      conflicts += 1
      continue
    }
    const grains = byPath.get(identity.key) ?? {
      wholePath: false,
      logicalPaths: [],
    }
    byPath.set(identity.key, grains)

    if (
      record.kind === 'file' ||
      record.kind === 'native-file' ||
      record.kind === 'symlink' ||
      record.kind === 'package'
    ) {
      if (grains.wholePath || grains.logicalPaths.length > 0) conflicts += 1
      grains.wholePath = true
      continue
    }

    const claimedPaths: string[][] = []
    if (record.kind === 'owned-entries') {
      const strategy = resolveStrategy(record)
      if (!strategy) {
        if (!cleanPathIsMissing(rootDir, record.path)) conflicts += 1
        continue
      }
      for (const name of Object.keys(record.entries)) {
        claimedPaths.push([...strategy.containerPath, name])
      }
    } else {
      for (const key of Object.keys(record.paths)) {
        const claimedPath = parseClaimedArrayPath(key)
        if (!claimedPath || claimedPath.length === 0) {
          conflicts += 1
          continue
        }
        claimedPaths.push(claimedPath)
      }
    }

    for (const claimedPath of claimedPaths) {
      if (
        grains.wholePath ||
        grains.logicalPaths.some((existing) =>
          pathsOverlap(existing, claimedPath),
        )
      ) {
        conflicts += 1
      }
      grains.logicalPaths.push(claimedPath)
    }
  }

  return conflicts
}

function readLockForClean(
  lockPath: string,
  rootDir: string,
  resolveStrategy: OwnedEntryStrategyResolver,
): LockReadResult {
  if (!fs.existsSync(lockPath)) {
    return { status: 'missing' }
  }

  let parsed: unknown
  let lockBytes: string

  try {
    lockBytes = fs.readFileSync(lockPath, 'utf8')
    parsed = JSON.parse(lockBytes)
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
  // Completeness is decided against the RAW artifact array before migration.
  // A malformed or future record must keep the original lock byte-for-byte; a
  // migration keyed by a sibling record's id must never hide that unknown entry.
  const rawArtifacts = parsed.artifacts
  const rawOwned = parseOwnedArtifacts(rawArtifacts)
  const rawUnaccountedCount = rawArtifacts.length - rawOwned.length
  const rawConflictCount = conflictingOwnershipCount(
    rawOwned,
    rootDir,
    resolveStrategy,
  )

  if (rawUnaccountedCount > 0 || rawConflictCount > 0) {
    return {
      status: 'ok',
      owned: rawOwned,
      unaccountedCount: rawUnaccountedCount + rawConflictCount,
      baseLock: parsed,
      lockBytes,
    }
  }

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
      .map((entry) => `${String(entry.id)}\0${String(entry.path)}`),
  )
  const uniqueCarryForward = migrated.carryForward.filter(
    (record) => !presentKeys.has(`${record.id}\0${record.path}`),
  )
  const artifacts = [...migratedArtifacts, ...uniqueCarryForward]

  const rawCount = artifacts.length
  const owned = parseOwnedArtifacts(artifacts)
  const migratedConflictCount = conflictingOwnershipCount(
    owned,
    rootDir,
    resolveStrategy,
  )

  return {
    status: 'ok',
    owned,
    unaccountedCount: rawCount - owned.length + migratedConflictCount,
    baseLock: migratedLock,
    lockBytes,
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
 * True for a WHOLE-PATH-removal record of ANY kind (`file`, `native-file`, OR
 * `symlink`) whose PATH is one agentplan owns per entry or per key (opencode.json
 * / .gemini/settings.json / .codex/config.toml / .claude/settings.json /
 * .vscode/settings.json). The check is on the PATH, not the ledger id or kind: a
 * record with a malformed or renamed id (e.g. `mcp:opencode-old`), a stale
 * `native-file` record, or a forged `symlink` record pointing at one of these
 * files is still a whole-path claim over a user-owned co-authored file, and
 * removing it (unlinking the file OR the symlink) is exactly the hazard
 * design-04/06 forbid. Every whole-path-removal kind routes to a removal below
 * (`fileRemovals` for file/native-file, `linkRemovals` for symlink), so all three
 * must be caught here. Enforcing the invariant by path — not by recognizing a
 * well-formed id or a single kind — makes it hold by construction: NO lock state
 * can route one of these paths into a whole-path removal, whatever the id or kind.
 * agentplan never legitimately whole-path-owns these paths, so there is no
 * false-preserve risk. Only entry-splicing (`owned-entries` records) is exempt —
 * those splice managed entries in place and never remove the whole path, so they
 * are the one kind that legitimately touches these files.
 *
 * `owned-array-entries` records are likewise exempt: they splice managed array
 * ELEMENTS in place (design-08) and never remove the whole path, so — like
 * `owned-entries` — they are routed to their own in-place cleanup, not preserved
 * as an un-actionable whole-path claim.
 */
function isOwnedEntrySurfaceWholePathRecord(
  record: OwnedArtifact,
  rootDir: string,
): boolean {
  const identity = ownershipPathIdentity(rootDir, record.path)
  return (
    identity.safe &&
    record.kind !== 'owned-entries' &&
    record.kind !== 'owned-array-entries' &&
    isOwnedEntrySurfacePath(identity.key)
  )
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

/** Read-only ownership proof for a copied runtime package. */
function planPackageRemoval(
  artifact: Extract<OwnedArtifact, { kind: 'package' }>,
  rootDir: string,
): ArtifactOutcome['result'] {
  const packageDir = path.join(rootDir, artifact.path)
  if (!parentRealpathWithinRoot(rootDir, packageDir)) return 'declined'
  try {
    if (!fs.lstatSync(packageDir).isDirectory()) return 'declined'
    const marker = JSON.parse(
      fs.readFileSync(path.join(packageDir, MANAGED_MARKER), 'utf8'),
    ) as { schemaVersion?: unknown; packageSha256?: unknown }
    return marker.schemaVersion === 1 &&
      marker.packageSha256 === artifact.packageSha256 &&
      managedPackageHash(packageDir) === artifact.packageSha256
      ? 'applied'
      : 'declined'
  } catch {
    return fs.existsSync(packageDir) ? 'declined' : 'unchanged'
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
type FileContentSnapshot =
  | { state: 'file'; content: string }
  | { state: 'missing' }
  | { state: 'uninspected' }

type PlannedOwnedEntryRemovals = {
  entries: OwnedEntryChange[]
  snapshot: FileContentSnapshot
}

function snapshotMatches(
  snapshot: FileContentSnapshot,
  content: string | null,
): boolean {
  if (snapshot.state === 'file') return content === snapshot.content
  if (snapshot.state === 'missing') return content === null
  return false
}

function planOwnedEntryRemovals(
  record: OwnedEntryArtifact,
  strategy: OwnedEntryFormatStrategy,
  rootDir: string,
): PlannedOwnedEntryRemovals {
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
    return {
      entries: allEntries('declined'),
      snapshot: { state: 'uninspected' },
    }
  }

  // lstat, never following a symlink at the path: a user who replaced the config
  // with a symlink keeps it, mirroring the executor's readFileState.
  let stats: fs.Stats

  try {
    stats = fs.lstatSync(absolutePath)
  } catch {
    // No file at all: nothing to remove, the desired end state holds.
    return { entries: allEntries('missing'), snapshot: { state: 'missing' } }
  }

  if (!stats.isFile()) {
    // A squatter (symlink, directory, special file) is the user's: the executor
    // declines the whole operation, so the plan must predict the same.
    return {
      entries: allEntries('declined'),
      snapshot: { state: 'uninspected' },
    }
  }

  let content: string
  let doc: unknown

  try {
    content = fs.readFileSync(absolutePath, 'utf8')
    doc = strategy.parse(content)
  } catch {
    return {
      entries: allEntries('declined'),
      snapshot: { state: 'uninspected' },
    }
  }

  if (doc === undefined) {
    // The file EXISTS but cannot be parsed: the executor fails closed and keeps
    // the live bytes. No removal is planned from an unparseable document.
    return {
      entries: allEntries('declined'),
      snapshot: { state: 'file', content },
    }
  }

  const entries = names.map((name) => {
    const current = strategy.extractEntryValue(doc, name)

    if (current === undefined) {
      return ownedEntryChangeFromResult(name, 'missing')
    }

    const proven = entryProofPasses(strategy, doc, name, record.entries[name])

    return ownedEntryChangeFromResult(name, proven ? 'applied' : 'declined')
  })

  return { entries, snapshot: { state: 'file', content } }
}

/**
 * Canonically serializes a SURVIVING record for the rewritten lock. `file` /
 * `native-file` / `symlink` records are already in their canonical raw shape and pass
 * through; `owned-entries` and `owned-array-entries` records are re-serialized so
 * their proof maps stay sorted and the rewritten lock stays diff-clean.
 */
function serializeKeptArtifact(record: OwnedArtifact): OwnedArtifact {
  if (record.kind === 'owned-entries') {
    return serializeOwnedEntryRecord(record)
  }
  if (record.kind === 'owned-array-entries') {
    return serializeOwnedArrayEntryRecord(record)
  }
  return record
}

/**
 * The read-only plan for one owned-entry record: its predicted per-entry report and
 * the claim that survives into the rewritten lock. Computed with NO disk mutation so
 * the new lock can be written BEFORE any entry is spliced out (revoke-first).
 *
 * A record with no resolvable strategy is left untouched and its FULL claim kept,
 * failing closed exactly like the old retain path. Otherwise each entry is predicted
 * through the shared decision and its fate reduces the surviving claim.
 */
type OwnedEntryCleanPlan = {
  record: OwnedEntryArtifact
  strategy: OwnedEntryFormatStrategy | undefined
  report: CleanOwnedEntryReport
  snapshot: FileContentSnapshot
  pathIdentity: OwnershipPathIdentity
  newClaim: OwnedArtifact | undefined
}

function cleanPathIsMissing(
  rootDir: string,
  rootRelativePath: string,
): boolean {
  const absolutePath = path.join(rootDir, rootRelativePath)
  if (
    !staysWithinRoot(rootDir, rootRelativePath) ||
    !parentRealpathWithinRoot(rootDir, absolutePath)
  ) {
    return false
  }

  try {
    fs.lstatSync(absolutePath)
    return false
  } catch (error) {
    return isRecord(error) && error.code === 'ENOENT'
  }
}

function planOwnedEntryClean(
  record: OwnedEntryArtifact,
  resolveStrategy: OwnedEntryStrategyResolver,
  rootDir: string,
): OwnedEntryCleanPlan {
  const strategy = resolveStrategy(record)

  if (!strategy) {
    const missing = cleanPathIsMissing(rootDir, record.path)
    return {
      record,
      strategy: undefined,
      report: {
        path: record.path,
        entries: Object.keys(record.entries).map((name) => ({
          name,
          result: missing ? 'missing' : 'declined',
          removed: true,
        })),
        unresolvedStrategy: true,
      },
      snapshot: missing ? { state: 'missing' } : { state: 'uninspected' },
      pathIdentity: ownershipPathIdentity(rootDir, record.path),
      // A missing path already satisfies clean and ends authority. An existing
      // unresolved surface keeps its full claim fail-closed for a future version.
      newClaim: missing ? undefined : serializeKeptArtifact(record),
    }
  }

  const planned = planOwnedEntryRemovals(record, strategy, rootDir)

  return {
    record,
    strategy,
    report: {
      path: record.path,
      entries: planned.entries,
      unresolvedStrategy: false,
    },
    snapshot: planned.snapshot,
    pathIdentity: ownershipPathIdentity(rootDir, record.path),
    newClaim: ownedEntryNewClaim(record, planned.entries),
  }
}

/**
 * The owned-entry claim that survives clean: the ORIGINAL hash of every drifted
 * (`declined`) entry, keyed by name. Applied and already-missing entries are both
 * cleaned end states, so their authority ends before a user's later content can
 * occupy the same name. Zero survivors yields `undefined`, dropping the whole
 * record from the lock.
 */
function ownedEntryNewClaim(
  record: OwnedEntryArtifact,
  entries: OwnedEntryChange[],
): OwnedArtifact | undefined {
  const kept: OwnedEntryHashes = {}

  for (const change of entries) {
    if (change.result !== 'declined') continue
    const hash = record.entries[change.name]
    if (hash !== undefined) kept[change.name] = hash
  }

  if (Object.keys(kept).length === 0) return undefined

  return serializeOwnedEntryRecord({
    id: record.id,
    path: record.path,
    entries: kept,
  })
}

/**
 * Executes one owned-entry plan's strip for real (COMMIT phase), returning its
 * per-entry report. An unresolved-strategy plan is left untouched and returns its
 * predicted report. The strip re-proves each entry at execution, so a strip that now
 * declines leaves the entry in place; because its claim was already dropped from the
 * lock, that is an orphan, never stale authority.
 */
function declinedOwnedEntryExecution(
  plan: OwnedEntryCleanPlan,
): CleanOwnedEntryReport {
  return {
    path: plan.record.path,
    entries: plan.report.entries.map((change) =>
      change.result === 'applied'
        ? ownedEntryChangeFromResult(change.name, 'declined')
        : change,
    ),
    unresolvedStrategy: false,
  }
}

function ownedEntryExecutionReport(
  plan: OwnedEntryCleanPlan,
  changes: OwnedEntryChange[],
): CleanOwnedEntryReport {
  return {
    path: plan.record.path,
    entries: changes.map((change) =>
      ownedEntryChangeFromResult(change.name, change.result),
    ),
    unresolvedStrategy: false,
  }
}

/**
 * The read-only would-be strip of one array-clean operation (the dry-run path).
 * Mirrors `executeFileSteps`' guards verdict for verdict — containment, then a
 * squatter (symlink/dir/special) or absent-file check — so a dry run and a real
 * clean report the same fate, then defers to the SAME pure `computeSettingsMergeEdit`
 * the real run folds, TOUCHING NOTHING on disk.
 */
type PlannedArrayCleanEdit = {
  edit: SettingsMergeEdit
  snapshot: FileContentSnapshot
}

function planArrayCleanEdit(
  operation: SettingsMergeOperation,
  rootDir: string,
): PlannedArrayCleanEdit {
  const rootRelativePath = operation.rootRelativePath
  const absolutePath = path.join(rootDir, rootRelativePath)

  if (
    !staysWithinRoot(rootDir, rootRelativePath) ||
    !parentRealpathWithinRoot(rootDir, absolutePath)
  ) {
    return {
      edit: declinedSettingsMergeEdit(operation),
      snapshot: { state: 'uninspected' },
    }
  }

  let stats: fs.Stats

  try {
    stats = fs.lstatSync(absolutePath)
  } catch {
    // No file at all: the pure step reports the record's paths missing (nothing
    // to strip). `canBirth` is irrelevant with an empty desired.
    return {
      edit: computeSettingsMergeEdit(operation, null, false),
      snapshot: { state: 'missing' },
    }
  }

  if (!stats.isFile()) {
    // A squatter (symlink, directory, special file) is the user's: decline whole.
    return {
      edit: declinedSettingsMergeEdit(operation),
      snapshot: { state: 'uninspected' },
    }
  }

  const content = fs.readFileSync(absolutePath, 'utf8')
  return {
    edit: computeSettingsMergeEdit(operation, content, false),
    snapshot: { state: 'file', content },
  }
}

/** The clean report state for one array-merge strip edit (shared by predict + execute). */
function arrayEditState(
  edit: SettingsMergeEdit,
): CleanArrayEntryReport['state'] {
  // A non-declined file result spliced (or would splice) our elements out.
  if (edit.outcome.fileResult !== 'declined') return 'removed'
  // A declined edit over a PARSED file (`reproven`) left the element but re-proved
  // ownership; a declined edit over an UNINSPECTED file kept the prior claim closed.
  return edit.reproven ? 'relinquished' : 'retained'
}

/**
 * The read-only plan for one owned-array-entries record: its predicted report state
 * and the claim that survives into the rewritten lock, computed with NO disk mutation
 * so the new lock is written BEFORE any element is spliced out (revoke-first).
 *
 * A record with no resolvable surface keeps its FULL claim ('unresolved', fail
 * closed). Otherwise the pure merge with an empty desired predicts the strip: when the
 * file was inspected (`reproven`), the surviving claim is the merge's re-proven record
 * (a successful strip drops or reduces the claim; a parsed decline keeps only elements
 * still on disk), so no stale element hash survives to delete a user's re-added
 * element; when the file could not be read, the prior claim is kept fail-closed.
 */
type ArrayCleanPlan = {
  record: OwnedArrayArtifact
  operation: SettingsMergeOperation | undefined
  state: CleanArrayEntryReport['state']
  snapshot: FileContentSnapshot
  pathIdentity: OwnershipPathIdentity
  willStrip: boolean
  newClaim: OwnedArtifact | undefined
}

function planArrayClean(
  record: OwnedArrayArtifact,
  resolveOperation: ArrayCleanOperationResolver,
  rootDir: string,
): ArrayCleanPlan {
  const operation = resolveOperation(record)

  if (!operation) {
    const missing = cleanPathIsMissing(rootDir, record.path)
    return {
      record,
      operation: undefined,
      state: missing ? 'removed' : 'unresolved',
      snapshot: missing ? { state: 'missing' } : { state: 'uninspected' },
      pathIdentity: ownershipPathIdentity(rootDir, record.path),
      willStrip: false,
      newClaim: missing ? undefined : serializeKeptArtifact(record),
    }
  }

  const planned = planArrayCleanEdit(operation, rootDir)
  const { edit, snapshot } = planned

  return {
    record,
    operation,
    state: arrayEditState(edit),
    snapshot,
    pathIdentity: ownershipPathIdentity(rootDir, record.path),
    willStrip:
      snapshot.state === 'file' && edit.nextContent !== snapshot.content,
    // `reproven` means the file was inspected, so `edit.record` is authoritative (it
    // already dropped or reduced ownership to what still proves out). An uninspected
    // decline keeps the prior claim fail-closed.
    newClaim: edit.reproven ? edit.record : serializeKeptArtifact(record),
  }
}

/**
 * Executes one array plan's strip for real (COMMIT phase), returning its report
 * state. An unresolved plan is left untouched. The strip re-proves ownership against
 * the live file at execution; a strip that now declines leaves the element in place,
 * and because the surviving claim was already computed and written, the result is an
 * orphaned element, never stale deletion authority. Goes through the shared
 * `executeFileSteps` writer (one atomic read-modify-write, containment + squatter
 * guards, invariant nets), folding the SAME pure merge with an empty desired.
 */
type CoauthoredCleanPlan =
  | {
      kind: 'owned-entry'
      index: number
      plan: OwnedEntryCleanPlan
      strategy: OwnedEntryFormatStrategy
    }
  | {
      kind: 'array'
      index: number
      plan: ArrayCleanPlan
      operation: SettingsMergeOperation
    }

type CoauthoredCleanReport =
  | { kind: 'owned-entry'; report: CleanOwnedEntryReport }
  | { kind: 'array'; report: CleanArrayEntryReport }

/** Executes all approved edits for one co-authored file in one read/write fold. */
function executeCoauthoredCleanPlans(
  ownedEntryPlans: OwnedEntryCleanPlan[],
  arrayPlans: ArrayCleanPlan[],
  rootDir: string,
): {
  ownedEntries: CleanOwnedEntryReport[]
  arrayEntries: CleanArrayEntryReport[]
} {
  const ownedEntries = ownedEntryPlans.map((plan) => plan.report)
  const arrayEntries = arrayPlans.map(
    (plan): CleanArrayEntryReport => ({
      path: plan.record.path,
      state: plan.state,
    }),
  )
  const grouped = new Map<string, CoauthoredCleanPlan[]>()

  for (const [index, plan] of ownedEntryPlans.entries()) {
    if (
      !plan.strategy ||
      !plan.report.entries.some((change) => change.result === 'applied')
    ) {
      continue
    }
    const key = canonicalizeRootRelativePath(plan.record.path)
    const group = grouped.get(key) ?? []
    group.push({ kind: 'owned-entry', index, plan, strategy: plan.strategy })
    grouped.set(key, group)
  }

  for (const [index, plan] of arrayPlans.entries()) {
    if (!plan.operation || !plan.willStrip) continue
    const key = canonicalizeRootRelativePath(plan.record.path)
    const group = grouped.get(key) ?? []
    group.push({ kind: 'array', index, plan, operation: plan.operation })
    grouped.set(key, group)
  }

  for (const group of grouped.values()) {
    let initialContent: string | null | undefined
    const reports = executeFileSteps<CoauthoredCleanReport>(
      group.map((item) => ({
        rootRelativePath: item.plan.record.path,
        declined: (): CoauthoredCleanReport =>
          item.kind === 'owned-entry'
            ? {
                kind: 'owned-entry',
                report: declinedOwnedEntryExecution(item.plan),
              }
            : {
                kind: 'array',
                report: {
                  path: item.plan.record.path,
                  state: 'relinquished',
                },
              },
        compute: (content, canBirth) => {
          if (initialContent === undefined) initialContent = content
          const currentIdentity = ownershipPathIdentity(
            rootDir,
            item.plan.record.path,
          )
          if (
            !sameOwnershipPath(item.plan.pathIdentity, currentIdentity) ||
            !snapshotMatches(item.plan.snapshot, initialContent)
          ) {
            const payload: CoauthoredCleanReport =
              item.kind === 'owned-entry'
                ? {
                    kind: 'owned-entry',
                    report: declinedOwnedEntryExecution(item.plan),
                  }
                : {
                    kind: 'array',
                    report: {
                      path: item.plan.record.path,
                      state: 'relinquished',
                    },
                  }
            return { payload, nextContent: content }
          }

          if (item.kind === 'owned-entry') {
            const edit = computeOwnedEntryEdit(
              ownedEntryRemovalOperation(item.plan.record, item.strategy),
              content,
              canBirth,
            )
            return {
              payload: {
                kind: 'owned-entry' as const,
                report: ownedEntryExecutionReport(
                  item.plan,
                  edit.outcome.entries,
                ),
              },
              nextContent: edit.nextContent,
            }
          }

          const edit = computeSettingsMergeEdit(
            item.operation,
            content,
            canBirth,
          )
          return {
            payload: {
              kind: 'array' as const,
              report: {
                path: item.plan.record.path,
                state: arrayEditState(edit),
              },
            },
            nextContent: edit.nextContent,
          }
        },
      })),
      rootDir,
    )

    for (const [index, item] of group.entries()) {
      const report = reports[index]
      if (item.kind === 'owned-entry' && report.kind === 'owned-entry') {
        ownedEntries[item.index] = report.report
      } else if (item.kind === 'array' && report.kind === 'array') {
        arrayEntries[item.index] = report.report
      }
    }
  }

  return { ownedEntries, arrayEntries }
}

/**
 * Removes everything a prior generate produced, in three phases so the lock's
 * authority is always revoked BEFORE the content it authorizes is stripped.
 *
 * Fails closed on the lock read: a missing lock is `nothing-to-clean`; a lock
 * that exists but cannot be read as a manifest (corrupt JSON, not an object, or
 * no `artifacts` array) is `lock-unreadable` and removes and deletes NOTHING,
 * so the real generated files are never orphaned under a deleted lock.
 *
 * Once the lock reads OK, every record kind (whole-file, symlink, MCP/settings
 * owned-entry, settings array) goes through ONE uniform transaction:
 *
 *  PHASE A - PREDICT (read-only). Each record is classified with no disk mutation:
 *    a whole-path removal, an owned-entry splice, or an array-element strip is
 *    PREDICTED through the shared planners, and each record's SURVIVING claim is
 *    computed (the claim it should still hold once clean is done). A stripped
 *    record's claim is DROPPED; a drifted or unresolved record's claim is kept.
 *  PHASE B - DECIDE. If a raw record is unknown, ownership grains overlap, or
 *    a path traverses a symlinked parent, the lock cannot be safely rewritten:
 *    fail closed, retain it BYTE-FOR-BYTE, and strip nothing. Otherwise build the
 *    new lock from the surviving claims; an empty new lock (and no preserved
 *    AGENTS.md) means the lock file will be DELETED, else it is REWRITTEN.
 *  PHASE C - COMMIT (revoke-first). Write (or delete) the new lock FIRST, which
 *    atomically revokes the stripped records' authority, THEN strip their content.
 *    Each strip re-proves ownership at execution; a strip that now declines leaves
 *    the content in place, and because its claim was already dropped, the result
 *    is an orphaned agentplan artifact (SAFE), never stale deletion authority over
 *    a user's re-created element. A crash between the lock write and the strips has
 *    the same safe outcome. This is the required invariant.
 *
 * `agentplan.jsonc` (the user's source config) is never touched. On `dryRun`, the
 * same read-only predictions run but no lock is written and no content is stripped;
 * the report describes the would-be plan.
 */
type CleanWorkspaceOptions = {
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
  /**
   * Resolves the array-element strip operation for an owned-array-entries record
   * (design-08) so its managed elements can be spliced out. Defaults to the
   * production settings resolver, which maps a `settings-array:<surfaceId>` record
   * to its strip operation from the lock alone.
   */
  resolveArrayCleanOperation?: ArrayCleanOperationResolver
  /** Tests inject a disk change after planning to exercise commit-time guards. */
  beforeCommit?: () => void
}

function cleanWorkspace({
  configPath,
  dryRun = false,
  resolveOwnedEntryStrategy: resolveStrategy = resolveOwnedEntryStrategy,
  resolveArrayCleanOperation = resolveSettingsArrayCleanOperation,
  beforeCommit,
}: CleanWorkspaceOptions): CleanResult {
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')
  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')
  const rootDir = path.dirname(path.resolve(configPath))
  const lockRelativePath = path.relative(rootDir, lockPath)

  // Read the lock as a discriminated result so clean fails closed. A missing
  // lock is nothing to clean; an unreadable lock removes and deletes nothing
  // (never orphan the real files); only an OK lock proceeds. The read runs the
  // degrade-to-preserve owned-entry migration, so a whole-file record for an
  // owned-entry surface is converted to per-entry (Case A) or preserved (Case
  // B/C) before removals are planned, never whole-file-deleted.
  const lockRead = readLockForClean(lockPath, rootDir, resolveStrategy)

  if (lockRead.status === 'missing') {
    return { status: 'nothing-to-clean' }
  }

  if (lockRead.status === 'unreadable') {
    return { status: 'lock-unreadable' }
  }

  const { unaccountedCount, owned: allOwned, baseLock, lockBytes } = lockRead
  const lockPathIdentity = ownershipPathIdentity(rootDir, lockRelativePath)

  // A whole-path-removal record of ANY kind (`file`, `native-file`, OR `symlink`)
  // whose PATH is an owned-entry surface path (opencode.json /
  // .gemini/settings.json / .codex/config.toml / .claude/settings.json /
  // .vscode/settings.json) must NEVER be actioned as a whole-path removal: those
  // files are user-owned by declaration (design-04/06), regardless of the record's
  // id or kind. Such a record can survive clean's degrade-to-preserve migration as
  // a Case B/C claim it could not convert, or as a malformed/renamed-id or forged
  // record migration never recognized. It is set aside here: excluded from removals
  // by PATH so no lock state can route it into a whole-path unlink, and its claim is
  // KEPT (a preserved survivor) so a future generate can migrate it.
  const preservedWholeFileRecords = allOwned.filter((artifact) =>
    isOwnedEntrySurfaceWholePathRecord(artifact, rootDir),
  )
  const owned = allOwned.filter(
    (artifact) => !isOwnedEntrySurfaceWholePathRecord(artifact, rootDir),
  )

  const fileRecords = owned.filter(
    (artifact) => artifact.kind === 'file' || artifact.kind === 'native-file',
  )
  const linkRecords = owned.filter((artifact) => artifact.kind === 'symlink')
  const packageRecords = owned.filter(
    (artifact): artifact is Extract<OwnedArtifact, { kind: 'package' }> =>
      artifact.kind === 'package',
  )
  const ownedEntryRecords = owned.filter(
    (artifact): artifact is OwnedEntryArtifact =>
      artifact.kind === 'owned-entries',
  )
  const arrayRecords = owned.filter(
    (artifact): artifact is OwnedArrayArtifact =>
      artifact.kind === 'owned-array-entries',
  )

  // Map each owned whole-path to its kind so report rows carry the right label
  // regardless of which removal list produced the outcome. Owned-entry and array
  // records are excluded: clean edits them in place and never whole-file-removes
  // them, so they produce no whole-file removal outcome and never appear here.
  const kindByPath = new Map<string, CleanArtifactReport['kind']>(
    [...fileRecords, ...linkRecords, ...packageRecords].map((artifact) => [
      artifact.path,
      artifact.kind,
    ]),
  )

  // A native file is an agentplan-owned whole-file output like a plain file; its
  // removal proof is the same content hash, so clean removes it the same way.
  const fileRemovals = fileRecords.map((artifact) => fileRemoval(artifact))
  const linkRemovals = linkRecords.map((artifact) => symlinkRemoval(artifact))
  const filePathIdentities = fileRecords.map((record) =>
    ownershipPathIdentity(rootDir, record.path),
  )
  const linkPathIdentities = linkRecords.map((record) =>
    ownershipPathIdentity(rootDir, record.path),
  )
  const packagePathIdentities = packageRecords.map((record) =>
    ownershipPathIdentity(rootDir, record.path),
  )

  // ── PHASE A: PREDICT (read-only, no mutation) ──────────────────────────────────
  // Whole-path removals: 'applied' means the strip WILL run (proven + on-disk match),
  // while 'missing' already satisfies clean. Both end the claim; only a drifted
  // 'declined' artifact keeps authority.
  const filePredicted = fileRemovals.map((removal) =>
    planRemovalResult(removal, rootDir),
  )
  const linkPredicted = linkRemovals.map((removal) =>
    planLinkRemovalResult(removal, rootDir),
  )
  const packagePredicted = packageRecords.map((record) =>
    planPackageRemoval(record, rootDir),
  )

  const ownedEntryPlans = ownedEntryRecords.map((record) =>
    planOwnedEntryClean(record, resolveStrategy, rootDir),
  )
  const arrayPlans = arrayRecords.map((record) =>
    planArrayClean(record, resolveArrayCleanOperation, rootDir),
  )

  // AGENTS.md (not ledger-owned): byte-compared against the deterministic
  // re-assembly. A preserved (drifted) AGENTS.md keeps the lock alive even though it
  // holds no lock record, so a future run still owns it.
  const agents = decideAgents(configPath, rootDir)
  const agentsPathIdentity = ownershipPathIdentity(rootDir, 'AGENTS.md')
  const agentsPreserved = agents.state === 'preserved'

  // The managed `.gitignore` block, detected via the same well-formed scanner
  // generate uses so detection never disagrees with the strip.
  const gitignoreDetected = gitignoreReportState(rootDir)
  let gitignoreState: CleanGitignoreReport['state'] = gitignoreDetected

  // ── PHASE B: DECIDE ────────────────────────────────────────────────────────────
  // An unknown raw artifact, overlapping logical ownership grain, or unsafe
  // physical path means the lock cannot be rewritten safely. Fail closed: strip
  // NOTHING, retain the lock byte-for-byte, and report every record as retained.
  if (unaccountedCount > 0) {
    return retainedByteForByteResult({
      dryRun,
      fileRecords,
      filePredicted,
      linkRecords,
      linkPredicted,
      ownedEntryReports: ownedEntryPlans.map((plan) => plan.report),
      arrayRecords,
      agents,
      gitignoreState:
        gitignoreDetected === 'stripped' ? 'retained' : gitignoreDetected,
      kindByPath,
      unaccountedCount,
      knownRecordCount: allOwned.length,
    })
  }

  // Every artifact was understood. The new lock is the surviving claims only:
  // drifted/unresolved/preserved claims stay live; applied and already-missing
  // claims end. Owned-entry and array records carry their computed `newClaim`.
  const keptSurfaceClaims = preservedWholeFileRecords.map(serializeKeptArtifact)
  const keptFileClaims = fileRecords
    .filter((_, index) => filePredicted[index] === 'declined')
    .map(serializeKeptArtifact)
  const keptLinkClaims = linkRecords
    .filter((_, index) => linkPredicted[index] === 'declined')
    .map(serializeKeptArtifact)
  const keptPackageClaims = packageRecords
    .filter((_, index) => packagePredicted[index] === 'declined')
    .map(serializeKeptArtifact)
  const keptEntryClaims = ownedEntryPlans
    .map((plan) => plan.newClaim)
    .filter((claim): claim is OwnedArtifact => claim !== undefined)
  const keptArrayClaims = arrayPlans
    .map((plan) => plan.newClaim)
    .filter((claim): claim is OwnedArtifact => claim !== undefined)

  const newArtifacts: OwnedArtifact[] = [
    ...keptSurfaceClaims,
    ...keptFileClaims,
    ...keptLinkClaims,
    ...keptPackageClaims,
    ...keptEntryClaims,
    ...keptArrayClaims,
  ]

  // Delete the lock only when nothing survives it: no surviving claim AND no
  // preserved AGENTS.md (which holds no lock record but must still keep the manifest
  // so a future run owns it). Otherwise the lock is rewritten with the survivors.
  let deleteLock = newArtifacts.length === 0 && !agentsPreserved

  // ── PHASE C: COMMIT (revoke authority BEFORE stripping content) ────────────────
  let artifacts: CleanArtifactReport[]
  let ownedEntries: CleanOwnedEntryReport[]
  let arrayEntries: CleanArrayEntryReport[]
  let agentsReport = agents

  if (dryRun) {
    // No mutation: report the read-only predictions.
    artifacts = [
      ...fileRecords.map(
        (record, index): CleanArtifactReport => ({
          path: record.path,
          kind: kindByPath.get(record.path) ?? 'file',
          state: artifactStateFromResult(filePredicted[index]),
        }),
      ),
      ...linkRecords.map(
        (record, index): CleanArtifactReport => ({
          path: record.path,
          kind: kindByPath.get(record.path) ?? 'symlink',
          state: artifactStateFromResult(linkPredicted[index]),
        }),
      ),
      ...packageRecords.map(
        (record, index): CleanArtifactReport => ({
          path: record.path,
          kind: 'package',
          state: artifactStateFromResult(packagePredicted[index]),
        }),
      ),
    ]
    ownedEntries = ownedEntryPlans.map((plan) => plan.report)
    arrayEntries = arrayPlans.map(
      (plan): CleanArrayEntryReport => ({
        path: plan.record.path,
        state: plan.state,
      }),
    )
  } else {
    beforeCommit?.()

    // The lock is the authority source for the whole transaction. A replaced or
    // edited lock invalidates the Phase-A plan, so fail closed before any write.
    const currentLockIdentity = ownershipPathIdentity(rootDir, lockRelativePath)
    let currentLockBytes: string | undefined
    try {
      currentLockBytes = fs.readFileSync(lockPath, 'utf8')
    } catch {
      currentLockBytes = undefined
    }
    if (
      !sameOwnershipPath(lockPathIdentity, currentLockIdentity) ||
      currentLockBytes !== lockBytes
    ) {
      return retainedByteForByteResult({
        dryRun,
        fileRecords,
        filePredicted,
        linkRecords,
        linkPredicted,
        ownedEntryReports: ownedEntryPlans.map((plan) => plan.report),
        arrayRecords,
        agents,
        gitignoreState:
          gitignoreDetected === 'stripped' ? 'retained' : gitignoreDetected,
        kindByPath,
        unaccountedCount: Math.max(1, unaccountedCount),
        knownRecordCount: allOwned.length,
      })
    }

    // AGENTS.md has no ledger row, so refresh both content and directory-entry
    // identity before the manifest decision.
    if (agents.state === 'removed') {
      const touchTimeAgents = decideAgents(configPath, rootDir)
      const sameAgentsPath = sameOwnershipPath(
        agentsPathIdentity,
        ownershipPathIdentity(rootDir, 'AGENTS.md'),
      )
      agentsReport =
        touchTimeAgents.state === 'removed' && !sameAgentsPath
          ? { state: 'preserved', reason: 'unverifiable' }
          : touchTimeAgents
    }
    deleteLock = newArtifacts.length === 0 && agentsReport.state !== 'preserved'

    // 1. Persist the new authority FIRST. Deleting or rewriting the lock revokes the
    //    stripped records' claims atomically; a crash after this and before the strips
    //    below leaves agentplan content orphaned, never stale deletion authority.
    if (deleteLock) {
      // Delete the lock (revoking authority), then the schema; a crash between leaves
      // only a stray schema (ignored by every reader), never a lock without a schema.
      fs.rmSync(lockPath, { force: true })
      fs.rmSync(schemaPath, { force: true })
    } else {
      writeIfChanged(
        lockPath,
        `${JSON.stringify({ ...baseLock, artifacts: newArtifacts }, null, 2)}\n`,
      )
    }

    // AGENTS.md was re-proved immediately above. Unlink it directly after the
    // revoke-first manifest write, before the other content strips extend the gap.
    if (agentsReport.state === 'removed') {
      fs.rmSync(path.join(rootDir, 'AGENTS.md'), { force: true })
    }

    // 2. Execute only the removals Phase A approved and whose claims Phase B
    //    revoked. Touch-time proof may still decline one, leaving safe orphaned
    //    content; a record whose claim survived is never sent to the executor.
    const fileApprovedAtCommit = fileRecords.map(
      (record, index) =>
        filePredicted[index] === 'applied' &&
        sameOwnershipPath(
          filePathIdentities[index],
          ownershipPathIdentity(rootDir, record.path),
        ),
    )
    const linkApprovedAtCommit = linkRecords.map(
      (record, index) =>
        linkPredicted[index] === 'applied' &&
        sameOwnershipPath(
          linkPathIdentities[index],
          ownershipPathIdentity(rootDir, record.path),
        ),
    )
    const packageApprovedAtCommit = packageRecords.map(
      (record, index) =>
        packagePredicted[index] === 'applied' &&
        sameOwnershipPath(
          packagePathIdentities[index],
          ownershipPathIdentity(rootDir, record.path),
        ) &&
        planPackageRemoval(record, rootDir) === 'applied',
    )
    const approvedFileRemovals = fileRemovals.filter(
      (_, index) => fileApprovedAtCommit[index],
    )
    const approvedLinkRemovals = linkRemovals.filter(
      (_, index) => linkApprovedAtCommit[index],
    )
    const removalOutcomes = materializeArtifacts({
      operations: {
        ensureDirs: [],
        writes: [],
        removals: approvedFileRemovals,
        linkWrites: [],
        linkRemovals: approvedLinkRemovals,
      },
      rootDir,
    })
    const fileOutcomes = removalOutcomes.slice(0, approvedFileRemovals.length)
    const linkOutcomes = removalOutcomes.slice(approvedFileRemovals.length)
    let fileOutcomeIndex = 0
    let linkOutcomeIndex = 0
    const packageOutcomes = packageRecords.map((record, index) => {
      if (packagePredicted[index] !== 'applied') return packagePredicted[index]
      if (!packageApprovedAtCommit[index]) return 'declined'
      try {
        fs.rmSync(path.join(rootDir, record.path), {
          recursive: true,
          force: true,
        })
        return 'applied' as const
      } catch {
        return 'declined' as const
      }
    })

    artifacts = [
      ...fileRecords.map((record, index): CleanArtifactReport => {
        const predicted = filePredicted[index]
        let result = predicted
        if (predicted === 'applied') {
          result = fileApprovedAtCommit[index]
            ? (fileOutcomes[fileOutcomeIndex++]?.result ?? 'declined')
            : 'declined'
        }

        return {
          path: record.path,
          kind: kindByPath.get(record.path) ?? 'file',
          state: artifactStateFromResult(result),
        }
      }),
      ...linkRecords.map((record, index): CleanArtifactReport => {
        const predicted = linkPredicted[index]
        let result = predicted
        if (predicted === 'applied') {
          result = linkApprovedAtCommit[index]
            ? (linkOutcomes[linkOutcomeIndex++]?.result ?? 'declined')
            : 'declined'
        }

        return {
          path: record.path,
          kind: kindByPath.get(record.path) ?? 'symlink',
          state: artifactStateFromResult(result),
        }
      }),
      ...packageRecords.map(
        (record, index): CleanArtifactReport => ({
          path: record.path,
          kind: 'package',
          state: artifactStateFromResult(packageOutcomes[index]),
        }),
      ),
    ]
    const coauthored = executeCoauthoredCleanPlans(
      ownedEntryPlans,
      arrayPlans,
      rootDir,
    )
    ownedEntries = coauthored.ownedEntries
    arrayEntries = coauthored.arrayEntries

    // The `.gitignore` block strip is bounded ownership (its markers bound exactly
    // what agentplan wrote), independent of lock-backed authority, so it runs on the
    // commit path regardless of what survived.
    if (gitignoreDetected === 'stripped') {
      const stripResult = stripManagedGitignore(rootDir)
      gitignoreState =
        stripResult === 'stripped' || stripResult === 'malformed'
          ? stripResult
          : 'absent'
    }
  }

  const gitignore: CleanGitignoreReport = { state: gitignoreState }

  // Records with no resolvable strategy/surface could not be acted on; their claim
  // was kept fail-closed, so they count as unaccounted, not preserved.
  const unresolvedCount =
    ownedEntryPlans.filter(
      (plan) => plan.strategy === undefined && plan.newClaim !== undefined,
    ).length +
    arrayPlans.filter(
      (plan) => plan.operation === undefined && plan.newClaim !== undefined,
    ).length

  const meta: CleanMetaReport = deleteLock
    ? { state: 'deleted' }
    : {
        state: 'retained',
        preservedCount:
          newArtifacts.length -
          unresolvedCount +
          (agentsReport.state === 'preserved' ? 1 : 0),
        unaccountedCount: unresolvedCount,
      }

  return {
    status: 'cleaned',
    dryRun,
    artifacts,
    ownedEntries,
    arrayEntries,
    agents: agentsReport,
    gitignore,
    meta,
  }
}

/**
 * The FAIL-CLOSED result for a lock carrying an UNKNOWN raw artifact: strip nothing,
 * retain the lock byte-for-byte, and report every record as retained/left in place.
 * A lock clean cannot fully parse cannot be safely rewritten, so no content is touched
 * (no whole-path removal, no entry splice, no array strip, no AGENTS.md removal, no
 * gitignore strip) and the lock file is left exactly as found. A future run repairs or
 * drops the unknown record and cleans normally.
 */
function retainedByteForByteResult(input: {
  dryRun: boolean
  fileRecords: OwnedArtifact[]
  filePredicted: ArtifactOutcome['result'][]
  linkRecords: OwnedArtifact[]
  linkPredicted: ArtifactOutcome['result'][]
  ownedEntryReports: CleanOwnedEntryReport[]
  arrayRecords: OwnedArrayArtifact[]
  agents: CleanAgentsReport
  gitignoreState: CleanGitignoreReport['state']
  kindByPath: Map<string, CleanArtifactReport['kind']>
  unaccountedCount: number
  knownRecordCount: number
}): CleanResult {
  const artifacts: CleanArtifactReport[] = [
    ...input.fileRecords.map(
      (record, index): CleanArtifactReport => ({
        path: record.path,
        kind: input.kindByPath.get(record.path) ?? 'file',
        // Nothing is stripped: an on-disk record is left in place (preserved); an
        // already-absent one is reported missing.
        state:
          input.filePredicted[index] === 'missing' ? 'missing' : 'preserved',
      }),
    ),
    ...input.linkRecords.map(
      (record, index): CleanArtifactReport => ({
        path: record.path,
        kind: input.kindByPath.get(record.path) ?? 'symlink',
        state:
          input.linkPredicted[index] === 'missing' ? 'missing' : 'preserved',
      }),
    ),
  ]

  // Every managed entry is left untouched; report each as a non-event so the operator
  // sees nothing was stripped (the meta line carries the "lock retained" reason).
  const ownedEntries: CleanOwnedEntryReport[] = input.ownedEntryReports.map(
    (report): CleanOwnedEntryReport => ({
      ...report,
      entries: report.entries.map((entry) => ({
        ...entry,
        result: entry.result === 'missing' ? 'missing' : 'declined',
      })),
    }),
  )

  const arrayEntries: CleanArrayEntryReport[] = input.arrayRecords.map(
    (record): CleanArrayEntryReport => ({
      path: record.path,
      state: 'retained',
    }),
  )

  // AGENTS.md is left in place too: report its presence without claiming a removal.
  const agents: CleanAgentsReport =
    input.agents.state === 'missing'
      ? { state: 'missing' }
      : { state: 'preserved', reason: 'unverifiable' }

  return {
    status: 'cleaned',
    dryRun: input.dryRun,
    artifacts,
    ownedEntries,
    arrayEntries,
    agents,
    gitignore: { state: input.gitignoreState },
    meta: {
      state: 'retained',
      preservedCount:
        input.knownRecordCount + (input.agents.state === 'missing' ? 0 : 1),
      unaccountedCount: input.unaccountedCount,
    },
  }
}

export { cleanWorkspace }
export type {
  CleanAgentsReport,
  CleanArrayEntryReport,
  CleanArtifactReport,
  CleanGitignoreReport,
  CleanMetaReport,
  CleanOwnedEntryReport,
  CleanResult,
  OwnedEntryStrategyResolver,
}
