// The pre-plan owned-entry migration (design-04 "Migration"). A user upgrading
// from a whole-file-owned opencode.json / .gemini/settings.json / .codex/config.toml
// carries a lock that still records WHOLE-FILE ownership of those files — either a
// unified `mcp:<surfaceId>` artifact record or a legacy `mcp.targets[]` record.
// design-04 inverted ownership: the file is the user's, agentplan owns only the
// individual MCP server entries. This module converts the stale whole-file claim
// into per-entry `mcp-entries:<surfaceId>` records BEFORE the owned-entry planners
// run, so their removal-derivation sees the previously-managed servers and splices
// out the ones the config no longer declares (no untracked squatter left behind).
//
// It is a PURE transform of the parsed lock document: it reads the on-disk file
// with the surface's own format strategy, decides adoption per case, and returns a
// migrated lock whose `artifacts[]` has each migrated surface's whole-file record
// removed and a synthesized per-entry record added. The legacy `mcp.targets[]`
// section vanishes naturally (generate rebuilds the lock without it). The written
// lock's per-entry records are later rebuilt from execution outcomes, so this
// module only has to feed the planners' previousHashes; the hashes it adopts use
// the SAME canonicalization law the planner and executor use, so an adopted entry
// self-heals to `unchanged` on the very next plan.
//
// Per surface, from the whole-file record and the on-disk file:
//
// - Case A (agentplan authored the whole file): the file's content hash matches
//   the whole-file record's contentHash. Every server entry in the container is
//   agentplan's; adopt them all (hash each on-disk canonical value). A server the
//   config since dropped is still adopted, so the planner sees it in previousHashes
//   and removes it — this is the rename-leak fix.
// - Case B (drift-divorced: the file no longer matches the record — the motivating
//   population): adopt a server ONLY when its on-disk canonical value equals what
//   the surface would generate for it now. User-added / hand-edited entries stay
//   user-owned. Zero adoptable entries: no record, the file is plainly the user's.
// - Case C (unparseable file): no migration; the whole-file record is KEPT so a
//   later run retries once the file parses, and a diagnostic tells the user.
//
// The whole-file record is dropped for a surface only once it migrated (Case A/B
// produced a record, or the file/record is genuinely gone). The user's file is
// never deleted.

import fs from 'node:fs'
import path from 'node:path'

import { hashText, isRecord } from '../validation.ts'
import { hashCanonicalValue } from '../artifacts/canonical-value.ts'
import {
  parseOwnedArtifacts,
  serializeOwnedEntryRecord,
} from '../artifacts/ledger.ts'
import type { OwnedArtifact, OwnedEntryHashes } from '../artifacts/ledger.ts'
import { mapMcpToCodexEntries } from '../agents/codex/index.ts'
import { warning as diagWarning } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { OWNED_ENTRY_MCP_SURFACES } from './owned-entry-surfaces.ts'
import type { OwnedEntryMcpSurface } from './owned-entry-surfaces.ts'
import {
  mcpLedgerId,
  mcpOwnedEntriesLedgerId,
  readLegacyMcpTargets,
} from './targets.ts'
import type { McpConfig } from './validator.ts'

/**
 * The whole-file ownership claim still in the lock for one owned-entry surface,
 * read from EITHER pre-migration shape and normalized. `unified` wins on conflict,
 * matching `readUnifiedMcpOwnership`'s union semantics: a surface recorded in both
 * shapes is treated as one claim proven by the unified record's hash.
 */
type WholeFileClaim = {
  /** The recorded content hash proving agentplan authored the whole file. */
  contentHash: string
  /** The artifact path the whole-file record pointed at. */
  path: string
}

/**
 * Finds the whole-file claim for a surface: the unified `mcp:<surfaceId>` file
 * record first, then the legacy `mcp.targets[]` record, or `undefined` when
 * neither is present. Read structurally through the shared parsers, so a record
 * missing its proof hash carries no authority and is ignored.
 */
function readWholeFileClaim(
  surface: OwnedEntryMcpSurface,
  lock: unknown,
): WholeFileClaim | undefined {
  const artifacts = isRecord(lock) ? parseOwnedArtifacts(lock.artifacts) : []
  const wantedId = mcpLedgerId(surface.surfaceId)
  const unified = artifacts.find(
    (record) => record.kind === 'file' && record.id === wantedId,
  )

  if (unified && unified.kind === 'file') {
    return { contentHash: unified.contentHash, path: unified.path }
  }

  const legacy = readLegacyMcpTargets(lock).find(
    (record) => record.targetId === surface.surfaceId,
  )

  // readLegacyMcpTargets only returns records that carry a content hash.
  if (legacy?.contentHash === undefined) return undefined

  return { contentHash: legacy.contentHash, path: legacy.artifactPath }
}

/**
 * The canonical value the surface would generate for one server, or `undefined`
 * when it omits the server (a disabled server on a harness that cannot persist
 * disablement, e.g. Gemini). opencode/Gemini map per server via `mapServer`;
 * codex has no per-server mapper and maps the whole config through
 * `mapMcpToCodexEntries`, so its desired values are precomputed by the caller.
 */
function desiredValueMap(
  surface: OwnedEntryMcpSurface,
  mcp: McpConfig,
): Map<string, unknown> {
  const desired = new Map<string, unknown>()

  if (surface.mapServer) {
    for (const [name, server] of Object.entries(mcp.servers)) {
      const value = surface.mapServer(server)
      if (value !== undefined) desired.set(name, value)
    }
    return desired
  }

  // Codex: the whole-config mapper produces one entry per declared server.
  for (const [name, value] of Object.entries(mapMcpToCodexEntries(mcp))) {
    desired.set(name, value)
  }
  return desired
}

/**
 * The adopted per-entry hashes for one surface, given its parsed on-disk document,
 * whether the file matched the whole-file record (Case A vs B), and the values the
 * surface would generate now. In Case A every container entry is agentplan's, so
 * each is adopted at its on-disk canonical hash. In Case B only entries whose
 * on-disk canonical value equals the surface's freshly-generated value are adopted;
 * everything else stays user-owned. Either way the adopted hash is
 * `hashCanonicalValue` of a value the planner will next re-derive identically, so
 * the entry self-heals to `unchanged` rather than re-writing.
 */
function adoptEntries(
  surface: OwnedEntryMcpSurface,
  doc: unknown,
  fileMatchedRecord: boolean,
  desired: Map<string, unknown>,
): OwnedEntryHashes {
  const strategy = surface.createStrategy()
  const entries: OwnedEntryHashes = {}

  if (fileMatchedRecord) {
    // Case A: agentplan authored the whole file. Every on-disk container entry
    // is agentplan's — including a server the config since dropped, which must be
    // adopted so the planner removes it (rename-leak fix). Enumerate the on-disk
    // entries via the union of desired names and previously-generated names is not
    // enough; the file may hold servers neither knows. Adopt every entry the
    // strategy can extract by walking the desired set plus any extra on-disk name.
    for (const name of onDiskEntryNames(strategy, doc, desired)) {
      const current = strategy.extractEntryValue(doc, name)
      if (current === undefined) continue
      entries[name] = strategy.hashCanonicalValue(current)
    }
    return entries
  }

  // Case B: adopt only entries that match what the surface would generate now.
  for (const [name, desiredValue] of desired) {
    const current = strategy.extractEntryValue(doc, name)
    if (current === undefined) continue
    if (
      strategy.hashCanonicalValue(current) ===
      strategy.hashCanonicalValue(desiredValue)
    ) {
      entries[name] = strategy.hashCanonicalValue(desiredValue)
    }
  }
  return entries
}

/**
 * Every managed-container entry name present on disk. The format strategies expose
 * no "list container members" primitive (they extract by name), so Case A derives
 * the candidate names from the desired set plus any surviving on-disk name found by
 * probing the container directly. The strategies' `residueWithoutEntries` and
 * `extractEntryValue` operate on the plain value tree, so the container object is
 * reachable generically here through the strategy-agnostic document shape.
 */
function onDiskEntryNames(
  strategy: ReturnType<OwnedEntryMcpSurface['createStrategy']>,
  doc: unknown,
  desired: Map<string, unknown>,
): Set<string> {
  const names = new Set<string>(desired.keys())
  // ponytail: the strategy exposes no member enumeration, so Case A probes the
  // known container keys across all owned-entry surfaces directly to adopt servers
  // the current config no longer declares — opencode `mcp`, Gemini/Claude
  // Code/Cursor/Junie `mcpServers`, codex `mcp_servers`, Copilot/VS Code `servers`.
  // Ceiling: this list must include every registered surface's container key, so a
  // new key silently misses Case A adoption (the exact bug that left a VS Code
  // `servers` entry un-spliced during clean). Upgrade path: an `entryNames(doc)`
  // method on OwnedEntryFormatStrategy would let this ask the strategy instead of
  // hardcoding keys. Reading is by `extractEntryValue`, which fails closed on absence.
  if (isRecord(doc)) {
    for (const containerKey of [
      'mcp',
      'mcpServers',
      'mcp_servers',
      'servers',
    ]) {
      const container = doc[containerKey]
      if (isRecord(container)) {
        for (const name of Object.keys(container)) {
          if (strategy.extractEntryValue(doc, name) !== undefined) {
            names.add(name)
          }
        }
      }
    }
  }
  return names
}

/**
 * The result of migrating the lock's owned-entry surfaces: the migrated lock the
 * planners read (whole-file claims replaced by per-entry records for migrated
 * surfaces), plus any Case C diagnostics (unparseable file, migration deferred).
 */
type OwnedEntryMigration = {
  /**
   * The lock document with each migrated surface's whole-file `mcp:<id>` record
   * removed and a synthesized `mcp-entries:<id>` record added, so the owned-entry
   * planners' previousHashes see the adopted servers. A surface with no whole-file
   * claim, or one deferred by Case C, is left exactly as it was. Legacy
   * `mcp.targets[]` records for migrated surfaces are dropped here too; the lock
   * generate rebuilds carries no legacy section, so they do not resurface.
   */
  lock: unknown
  /**
   * Whole-file `mcp:<id>` records for Case C surfaces (unparseable file, migration
   * deferred), normalized to the unified shape. The rebuilt lock is composed from
   * ledgers, not from the previous lock, so these must be carried forward
   * explicitly or the deferred surface's claim would vanish and a later run — once
   * the file parses again — would have nothing to migrate. A legacy-only claim is
   * normalized here because the rebuilt lock has no legacy `mcp` section.
   */
  carryForward: OwnedArtifact[]
  /** Case C diagnostics: an unparseable file whose migration was deferred. */
  diagnostics: Diagnostic[]
}

/**
 * Migrates every owned-entry surface's whole-file lock claim to per-entry records.
 * Pure: reads the on-disk files but never writes them, and returns a new lock
 * document rather than mutating the input.
 *
 * `mcp` is the canonical config; pass it (generate) to enable Case B, which adopts
 * an on-disk entry only when it equals what the surface would generate now. Pass
 * `undefined` (clean, which has no config in scope) to run in DEGRADE-TO-PRESERVE
 * mode: Case A (agentplan authored the whole file, proven by hash) still converts
 * to per-entry ownership because it needs no config, but a Case B drift-divorced
 * file cannot be judged without the config, so its whole-file claim is PRESERVED
 * (carried forward) rather than dropped. The load-bearing invariant is that a
 * whole-file record for an owned-entry surface is NEVER left in a state where a
 * downstream whole-file delete could fire: generate reads the returned lock so the
 * owned-entry surfaces are excluded from whole-file ownership, and clean converts
 * Case A to per-entry (entries-only removal) while preserving Case B/C.
 *
 * The generate flow feeds the returned lock to both the whole-file readers and the
 * owned-entry planners, so a migrated surface's previousHashes carry the adopted
 * servers and removal-derivation splices out the ones the config dropped.
 */
function migrateOwnedEntryLock(
  lock: unknown,
  mcp: McpConfig | undefined,
  rootDir: string,
): OwnedEntryMigration {
  const diagnostics: Diagnostic[] = []
  const carryForward: OwnedArtifact[] = []

  // Nothing to migrate when the lock is not a record: no claims to read.
  if (!isRecord(lock)) return { lock, carryForward, diagnostics }

  // The artifacts to drop (migrated whole-file records) and add (per-entry records),
  // accumulated across surfaces, then applied once to a shallow lock copy.
  const dropWholeFileIds = new Set<string>()
  const addedRecords: OwnedArtifact[] = []

  for (const surface of OWNED_ENTRY_MCP_SURFACES) {
    const claim = readWholeFileClaim(surface, lock)
    if (!claim) continue

    const absolutePath = path.join(rootDir, surface.artifactPath)

    let fileText: string | undefined
    try {
      const stats = fs.lstatSync(absolutePath)
      // A squatter (symlink, directory) or a missing file: the whole-file record
      // has nothing to migrate. Drop it — the file agentplan once owned is gone or
      // was replaced, and no per-entry record should claim a file that is not a
      // plain regular file.
      fileText = stats.isFile()
        ? fs.readFileSync(absolutePath, 'utf8')
        : undefined
    } catch {
      fileText = undefined
    }

    if (fileText === undefined) {
      // File genuinely gone (or a squatter): the whole-file claim has nothing to
      // migrate, so drop it. Never recreate the user's file.
      dropWholeFileIds.add(surface.surfaceId)
      continue
    }

    const strategy = surface.createStrategy()
    const doc = strategy.parse(fileText)

    if (doc === undefined) {
      // Case C: unparseable file. Defer migration and CARRY FORWARD the whole-file
      // record (normalized to the unified shape) so a later run retries once the
      // file parses. The owned-entry planner's operation will itself decline
      // against this file (the executor fails closed on an unparseable file), so
      // nothing is written meanwhile. The record stays in the in-memory lock too,
      // so the whole-file readers keep ignoring it (owned-entry surfaces are
      // excluded from readUnifiedMcpOwnership).
      diagnostics.push(migrationDeferredDiagnostic(surface.artifactPath))
      carryForward.push({
        id: mcpLedgerId(surface.surfaceId),
        path: claim.path,
        kind: 'file',
        contentHash: claim.contentHash,
      })
      continue
    }

    const fileMatchedRecord = hashText(fileText) === claim.contentHash

    // Case B without config (clean context): the drift-divorced file cannot be
    // judged entry-by-entry without knowing what the surface would generate, so
    // DEGRADE TO PRESERVE — keep the whole-file claim rather than drop it. The
    // record is never actioned as a whole-file delete (owned-entry surfaces are
    // excluded from readUnifiedMcpOwnership), so preserving it keeps the file
    // intact until a generate (which has the config) can migrate it properly.
    if (!fileMatchedRecord && mcp === undefined) {
      carryForward.push({
        id: mcpLedgerId(surface.surfaceId),
        path: claim.path,
        kind: 'file',
        contentHash: claim.contentHash,
      })
      continue
    }

    // Case A needs no config (every on-disk entry is agentplan's, enumerated by
    // probing the container). Case B needs `desired`, present only when `mcp` is.
    const desired = mcp
      ? desiredValueMap(surface, mcp)
      : new Map<string, unknown>()
    const adopted = adoptEntries(surface, doc, fileMatchedRecord, desired)

    // The whole-file record is consumed (Case A always; Case B when config is
    // present). Zero adopted entries (Case B with nothing recognizable) still
    // drops the record — the file is plainly the user's now, and a stale
    // whole-file claim must not linger.
    dropWholeFileIds.add(surface.surfaceId)

    if (Object.keys(adopted).length > 0) {
      addedRecords.push(
        serializeOwnedEntryRecord({
          id: mcpOwnedEntriesLedgerId(surface.surfaceId),
          path: surface.artifactPath,
          entries: adopted,
        }),
      )
    }
  }

  if (dropWholeFileIds.size === 0 && addedRecords.length === 0) {
    return { lock, carryForward, diagnostics }
  }

  return {
    lock: applyMigration(lock, dropWholeFileIds, addedRecords),
    carryForward,
    diagnostics,
  }
}

/**
 * Returns a shallow copy of the lock with each migrated surface's whole-file
 * `mcp:<id>` artifact removed from `artifacts[]`, the legacy `mcp.targets[]` entry
 * for those surfaces removed, and the synthesized per-entry records appended.
 * Never mutates the input.
 */
function applyMigration(
  lock: Record<string, unknown>,
  dropWholeFileIds: Set<string>,
  addedRecords: OwnedArtifact[],
): Record<string, unknown> {
  const dropIds = new Set(
    [...dropWholeFileIds].map((surfaceId) => mcpLedgerId(surfaceId)),
  )

  const artifacts = Array.isArray(lock.artifacts) ? lock.artifacts : []
  const keptArtifacts = artifacts.filter(
    (entry) => !(isRecord(entry) && dropIds.has(entry.id as string)),
  )

  const migrated: Record<string, unknown> = {
    ...lock,
    artifacts: [...keptArtifacts, ...addedRecords],
  }

  // Drop the legacy `mcp.targets[]` claims for migrated surfaces so a mid-migration
  // reader never re-reads them as live whole-file ownership. Any remaining legacy
  // target (a non-owned-entry surface) is preserved untouched.
  if (isRecord(lock.mcp) && Array.isArray(lock.mcp.targets)) {
    const keptTargets = lock.mcp.targets.filter(
      (target) =>
        !(
          isRecord(target) &&
          typeof target.targetId === 'string' &&
          dropWholeFileIds.has(target.targetId)
        ),
    )
    migrated.mcp = { ...lock.mcp, targets: keptTargets }
  }

  return migrated
}

/**
 * The diagnostic for a deferred Case C migration: the whole-file record is still
 * present but the on-disk file does not parse, so agentplan cannot split it into
 * per-entry records this run. The file is left untouched; the user fixes the parse
 * error and regenerates.
 */
function migrationDeferredDiagnostic(artifactPath: string): Diagnostic {
  return diagWarning(
    'mcp-owned-entry-migration-deferred',
    `Could not migrate ${artifactPath} to per-entry MCP ownership: the file did not parse`,
    {
      source: artifactPath,
      detail:
        `agentplan now owns individual MCP server entries inside ${artifactPath} instead of the whole file, ` +
        'but the file could not be parsed, so its previously-managed entries could not be split into per-entry ' +
        'ownership records this run. agentplan left the file untouched. Fix the parse error and run generate again.',
    },
  )
}

export { migrateOwnedEntryLock, migrationDeferredDiagnostic }
export type { OwnedEntryMigration }
