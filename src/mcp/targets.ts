import { mcpSurfaces } from '../agents/index.ts'
import type { AgentMcpOutputFamily, AgentId } from '../agents/index.ts'
import {
  isContainedRelativePath,
  parseOwnedArtifacts,
} from '../artifacts/ledger.ts'
import type { ArtifactLedgerRecord } from '../artifacts/ledger.ts'
import { resolveAgentGate } from '../gate.ts'
import type { McpPreferenceSource, TargetPreference } from '../gate.ts'
import { isRecord } from '../validation.ts'
import { OWNED_ENTRY_MCP_SURFACE_IDS } from './owned-entry-surfaces.ts'
import type { McpConfig, McpServer } from './validator.ts'

/** Lock ledger ids for whole-file MCP surfaces are namespaced with this prefix. */
const MCP_LEDGER_PREFIX = 'mcp:'

/**
 * Lock ledger ids for owned-entry MCP surfaces (per-server ownership inside a
 * user-owned native config file) are namespaced with this prefix.
 *
 * It is disjoint from `MCP_LEDGER_PREFIX` by construction: an id starting with
 * `mcp-entries:` cannot also start with `mcp:` (the fourth character is `-`, not
 * `:`) and vice versa. That disjointness is the mixed-rollout guarantee from
 * design-04 — while some surfaces still write whole-file `mcp:<id>` records and
 * others write per-entry `mcp-entries:<id>` records into the same lock, the
 * ownership reader can never double-count a surface across the two shapes.
 */
const MCP_OWNED_ENTRIES_LEDGER_PREFIX = 'mcp-entries:'

type McpArtifactStatus =
  | 'write'
  | 'update'
  | 'unchanged'
  | 'preserve'
  | 'skip'
  | 'remove'
type McpArtifactReasonCode =
  | 'content-drifted'
  | 'content-matches'
  | 'content-outdated'
  | 'locked-artifact-missing'
  | 'no-mcp-servers'
  | 'target-disabled'
  | 'target-enabled'
  | 'unsupported-server-shape'
  | 'user-owned-artifact'
type McpServerPlanStatus = 'emit' | 'omit-disabled'
type McpServerPlanReasonCode =
  | 'server-disabled'
  | 'server-disabled-not-supported'
  | 'server-enabled'

type McpTargetMetadata = {
  /**
   * Stable identity for this MCP surface, unique across all surfaces. Keys the
   * plan, the lock ledger, desired-artifact lookups, and list/verify. Equals
   * `targetId` for every harness today; the two diverge only when one agent
   * owns multiple mcp surfaces.
   */
  surfaceId: string
  /** The agent id whose `targets.<agentId>` entry gates this surface. */
  targetId: AgentId
  rootRelativePath: string
  outputFamily: AgentMcpOutputFamily
  supportsDisabledEntries: boolean
}

type McpServerPlan = {
  serverName: string
  enabled: boolean
  status: McpServerPlanStatus
  reason: McpServerPlanReasonCode
}

type McpTargetPlan = McpTargetMetadata & {
  preference: TargetPreference
  preferenceSource: McpPreferenceSource
  status: McpArtifactStatus
  reason: McpArtifactReasonCode
  contentHash?: string
  previousContentHash?: string
  serverPlans: McpServerPlan[]
}

type McpMaterializationPlan = {
  targets: McpTargetPlan[]
  /**
   * Lock-owned artifacts at paths that are no longer the current artifact path
   * for their target (e.g. a target whose artifact path was relocated between
   * releases). The materializer removes each one if it is still lock-owned, so
   * the old file is not orphaned.
   */
  orphanedArtifacts: ArtifactLedgerRecord[]
}

type McpPlannedArtifact = {
  contentHash: string
}

type McpExistingArtifact = {
  contentHash?: string
}

type McpMaterializationPlanOptions = {
  /** Desired artifact hashes from target mappers, keyed by surface id. Omitted before mapper output exists. */
  desiredArtifacts?: Record<string, McpPlannedArtifact>
  /** Previous lock target records used to prove ownership. */
  previousTargets?: ArtifactLedgerRecord[]
  /** Current on-disk artifact hashes keyed by root-relative artifact path. */
  existingArtifacts?: Record<string, McpExistingArtifact>
  /** Lock entries whose artifact path no longer matches the target's current path. */
  orphanedArtifacts?: ArtifactLedgerRecord[]
  /**
   * Target ids whose harness was detected as installed. Computed at the CLI
   * boundary so the registry and this planner stay free of host-fs probing.
   * A target is detection-defaulted only when it appears here.
   */
  detectedTargets?: Set<AgentId>
  /**
   * Detection-defaulted surfaces (keyed by surface id) whose builder could not
   * represent a declared server shape. They degrade to a skip instead of
   * aborting the whole run.
   */
  degradedTargets?: Set<string>
}

// Keyed by surface id, the stable identity each materializing surface owns.
// An agent may own several mcp surfaces, so a plain object keyed by AgentId
// would collapse them; surface ids stay distinct. The keys flow from
// `surface.surfaceId` (a string), so no cast is needed to prove membership.
const MCP_TARGETS: Record<string, McpTargetMetadata> = (() => {
  const targets: Record<string, McpTargetMetadata> = {}

  for (const { surface } of mcpSurfaces()) {
    // Owned-entry surfaces (opencode, Gemini) leave the whole-file lifecycle
    // entirely (design-04): they are planned, materialized, doctored, and
    // cleaned through the owned-entry path, never here. Excluding them from
    // MCP_TARGETS keeps buildMcpMaterializationPlan / resolveTargetStatus /
    // buildMcpLedger / splitMcpOwnership free of them, so no whole-file write,
    // remove, or ledger record is ever produced for their paths.
    if (surface.ownershipMode === 'owned-entries') continue

    targets[surface.surfaceId] = {
      surfaceId: surface.surfaceId,
      targetId: surface.targetId,
      rootRelativePath: surface.artifactPath,
      outputFamily: surface.outputFamily,
      supportsDisabledEntries: surface.supportsDisabledEntries,
    }
  }

  return targets
})()

function buildMcpMaterializationPlan(
  mcp: McpConfig,
  targets: Record<string, TargetPreference>,
  options: McpMaterializationPlanOptions = {},
): McpMaterializationPlan {
  const hasServers = Object.keys(mcp.servers).length > 0
  const detectedTargets = options.detectedTargets || new Set<AgentId>()
  const degradedTargets = options.degradedTargets || new Set<string>()
  // Previous lock entries are keyed by surface id (the lock's `targetId` field
  // carries the surface identity, equal to the agent id for every harness today).
  const previousTargetsById = new Map(
    (options.previousTargets || []).map((target) => [target.targetId, target]),
  )

  return {
    orphanedArtifacts: options.orphanedArtifacts || [],
    targets: Object.values(MCP_TARGETS).map((target) => {
      const preference = resolveAgentGate(
        target.targetId,
        targets,
        detectedTargets.has(target.targetId),
      )

      const serverPlans = buildServerPlans(target, mcp.servers)
      const desiredArtifact = options.desiredArtifacts?.[target.surfaceId]
      const previousTarget = previousTargetsById.get(target.surfaceId)
      const existingArtifact =
        options.existingArtifacts?.[target.rootRelativePath]

      return {
        ...target,
        preference: preference.value,
        preferenceSource: preference.source,
        ...resolveTargetStatus({
          hasServers,
          preference: preference.value,
          preferenceSource: preference.source,
          degraded: degradedTargets.has(target.surfaceId),
          target,
          desiredArtifact,
          existingArtifact,
          previousTarget,
        }),
        ...(desiredArtifact
          ? { contentHash: desiredArtifact.contentHash }
          : {}),
        ...(previousTarget?.contentHash
          ? { previousContentHash: previousTarget.contentHash }
          : {}),
        serverPlans,
      }
    }),
  }
}

function resolveTargetStatus({
  hasServers,
  preference,
  preferenceSource,
  degraded,
  target,
  desiredArtifact,
  existingArtifact,
  previousTarget,
}: {
  hasServers: boolean
  preference: TargetPreference
  preferenceSource: McpPreferenceSource
  degraded: boolean
  target: McpTargetMetadata
  desiredArtifact?: McpPlannedArtifact
  existingArtifact?: McpExistingArtifact
  previousTarget?: ArtifactLedgerRecord
}): { status: McpArtifactStatus; reason: McpArtifactReasonCode } {
  // A detection-defaulted target whose builder rejected a server shape degrades
  // to a non-destructive skip rather than aborting the run. It leaves any
  // existing file untouched, so it never produces a lock-owned write or remove.
  if (degraded) {
    return { status: 'skip', reason: 'unsupported-server-shape' }
  }

  if (!hasServers && preferenceSource === 'default') {
    return resolveRemovedTargetStatus({
      existingArtifact,
      previousTarget,
      reason: 'no-mcp-servers',
    })
  }

  if (preference === 'disabled') {
    return resolveRemovedTargetStatus({
      existingArtifact,
      previousTarget,
      reason: 'target-disabled',
    })
  }

  if (!hasServers) {
    return resolveRemovedTargetStatus({
      existingArtifact,
      previousTarget,
      reason: 'no-mcp-servers',
    })
  }

  if (!desiredArtifact) {
    return { status: 'write', reason: 'target-enabled' }
  }

  if (!existingArtifact) {
    return previousTarget
      ? { status: 'write', reason: 'locked-artifact-missing' }
      : { status: 'write', reason: 'target-enabled' }
  }

  // Byte-identical content is safe to claim regardless of what the lock
  // remembers: adopting it re-records ownership, which self-heals a lock that
  // was rewritten by another agentplan version (e.g. a branch switch) or lost
  // in a crash between the artifact write and the lock write.
  if (existingArtifact.contentHash === desiredArtifact.contentHash) {
    return { status: 'unchanged', reason: 'content-matches' }
  }

  if (!previousTarget?.contentHash) {
    return { status: 'preserve', reason: 'user-owned-artifact' }
  }

  if (existingArtifact.contentHash !== previousTarget.contentHash) {
    return { status: 'preserve', reason: 'content-drifted' }
  }

  return { status: 'update', reason: 'content-outdated' }
}

function resolveRemovedTargetStatus({
  existingArtifact,
  previousTarget,
  reason,
}: {
  existingArtifact?: McpExistingArtifact
  previousTarget?: ArtifactLedgerRecord
  reason: 'no-mcp-servers' | 'target-disabled'
}): { status: McpArtifactStatus; reason: McpArtifactReasonCode } {
  // A lock entry without a content hash is a reporting record (skip, preserve,
  // and remove statuses never store one), not proof that Agentplan wrote the
  // file. Without this guard a user-owned artifact at a disabled target would
  // be planned as a removal of "managed" content.
  if (!previousTarget?.contentHash) {
    return { status: 'skip', reason }
  }

  if (!existingArtifact) {
    return { status: 'skip', reason: 'locked-artifact-missing' }
  }

  if (existingArtifact.contentHash !== previousTarget.contentHash) {
    return { status: 'preserve', reason: 'content-drifted' }
  }

  return { status: 'remove', reason }
}

function buildServerPlans(
  target: McpTargetMetadata,
  servers: Record<string, McpServer>,
): McpServerPlan[] {
  return Object.entries(servers)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([serverName, server]) => {
      if (server.enabled) {
        return {
          serverName,
          enabled: true,
          status: 'emit',
          reason: 'server-enabled',
        }
      }

      if (target.supportsDisabledEntries) {
        return {
          serverName,
          enabled: false,
          status: 'emit',
          reason: 'server-disabled',
        }
      }

      return {
        serverName,
        enabled: false,
        status: 'omit-disabled',
        reason: 'server-disabled-not-supported',
      }
    })
}

/** The ledger id a whole-file MCP surface owns its artifact under in the unified ledger. */
function mcpLedgerId(surfaceId: string): string {
  return `${MCP_LEDGER_PREFIX}${surfaceId}`
}

/**
 * The ledger id an owned-entry MCP surface records its per-server ownership
 * under. Disjoint from `mcpLedgerId` by the prefix construction above, so a
 * whole-file `mcp:<id>` record and a per-entry `mcp-entries:<id>` record for the
 * same surface never alias during a mixed rollout (design-04).
 */
function mcpOwnedEntriesLedgerId(surfaceId: string): string {
  return `${MCP_OWNED_ENTRIES_LEDGER_PREFIX}${surfaceId}`
}

/**
 * Reads the MCP previous-ownership records from a parsed lock, unioning the
 * unified ledger with the legacy `mcp.targets[]` section.
 *
 * The unified ledger (`artifacts[]` entries whose id starts with `mcp:`) is the
 * authoritative source. A surface still recorded only under the legacy section
 * (an old lock written before the format change, or one mid-migration) is
 * filled in so the remainder is never orphaned. Unified wins per surface, so a
 * partially-migrated lock keeps both halves' ownership.
 *
 * Every record carries a content hash: that is the proof readback the planner
 * reads, and `parseOwnedArtifacts` already drops file entries without one.
 */
function readUnifiedMcpOwnership(lock: unknown): ArtifactLedgerRecord[] {
  const bySurface = new Map<string, ArtifactLedgerRecord>()

  // Unified ledger first: parse structurally (the shared parser drops paths
  // that escape the root and entries missing their proof), then keep only the
  // MCP-namespaced file entries, deriving the surface id from the ledger id.
  const unified = isRecord(lock) ? parseOwnedArtifacts(lock.artifacts) : []

  for (const entry of unified) {
    if (entry.kind !== 'file') continue
    if (!entry.id.startsWith(MCP_LEDGER_PREFIX)) continue
    const surfaceId = entry.id.slice(MCP_LEDGER_PREFIX.length)
    // A stale whole-file record for a surface that now owns entries (opencode,
    // Gemini) must NOT flow into the whole-file ownership set: split would call
    // it orphaned (no MCP_TARGETS entry) and schedule a removal that deletes the
    // user's file. The owned-entry planner's migration guard owns these records
    // instead — it leaves the file untouched and tells the user to migrate.
    if (OWNED_ENTRY_MCP_SURFACE_IDS.has(surfaceId)) continue

    bySurface.set(surfaceId, {
      targetId: surfaceId,
      artifactPath: entry.path,
      contentHash: entry.contentHash,
    })
  }

  // Legacy fill-missing: add any surface present only in `mcp.targets[]`, with
  // the same owned-entry exclusion so a legacy whole-file record for one of
  // those surfaces is not resurrected as a removable whole-file orphan.
  for (const record of readLegacyMcpTargets(lock)) {
    if (bySurface.has(record.targetId)) continue
    if (OWNED_ENTRY_MCP_SURFACE_IDS.has(record.targetId)) continue
    bySurface.set(record.targetId, record)
  }

  return [...bySurface.values()]
}

/**
 * Parses the legacy `mcp.targets[]` lock section into ownership records. Only
 * entries with a string targetId, a contained relative path, and a content hash
 * carry ownership; hashless entries are reporting residue with no authority.
 * The migration into the unified ledger reads through here.
 */
function readLegacyMcpTargets(lock: unknown): ArtifactLedgerRecord[] {
  if (
    !isRecord(lock) ||
    !isRecord(lock.mcp) ||
    !Array.isArray(lock.mcp.targets)
  ) {
    return []
  }

  const records: ArtifactLedgerRecord[] = []

  for (const target of lock.mcp.targets) {
    if (!isRecord(target)) continue
    if (typeof target.targetId !== 'string') continue
    if (typeof target.artifactPath !== 'string') continue
    // The lock arrives from disk and can carry any path (e.g. via a pulled
    // branch); the materializer joins and unlinks these, so refuse paths that
    // resolve outside the workspace root.
    if (!isContainedRelativePath(target.artifactPath)) continue
    if (typeof target.contentHash !== 'string') continue
    records.push({
      targetId: target.targetId,
      artifactPath: target.artifactPath,
      contentHash: target.contentHash,
    })
  }

  return records
}

/**
 * Splits MCP ownership records into `current` (still at the surface's registry
 * path) and `orphaned` (a known surface whose recorded path no longer matches,
 * i.e. the artifact was relocated, or a surface that no longer exists). Orphaned
 * entries are scheduled for lock-owned removal so the old file is not left behind.
 */
function splitMcpOwnership(records: ArtifactLedgerRecord[]): {
  current: ArtifactLedgerRecord[]
  orphaned: ArtifactLedgerRecord[]
} {
  const current: ArtifactLedgerRecord[] = []
  const orphaned: ArtifactLedgerRecord[] = []

  for (const record of records) {
    const meta = MCP_TARGETS[record.targetId]

    if (meta && record.artifactPath === meta.rootRelativePath) {
      current.push(record)
    } else {
      orphaned.push(record)
    }
  }

  return { current, orphaned }
}

export {
  MCP_TARGETS,
  buildMcpMaterializationPlan,
  mcpLedgerId,
  mcpOwnedEntriesLedgerId,
  readLegacyMcpTargets,
  readUnifiedMcpOwnership,
  splitMcpOwnership,
}
export type {
  McpArtifactReasonCode,
  McpArtifactStatus,
  McpExistingArtifact,
  McpMaterializationPlan,
  McpMaterializationPlanOptions,
  McpPlannedArtifact,
  McpServerPlan,
  McpServerPlanReasonCode,
  McpServerPlanStatus,
  McpTargetMetadata,
  McpTargetPlan,
}
