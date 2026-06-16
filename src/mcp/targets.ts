import {
  AGENTS,
  type AgentMcpOutputFamily,
  type AgentId,
} from '../agents/index.ts'
import { type ArtifactLedgerRecord } from '../artifacts/ledger.ts'
import {
  type McpConfig,
  type McpServer,
  type McpTargetPreference,
} from './validator.ts'

// 'explicit' marks a gate set by a root `targets` entry; 'detected' marks one
// the agent earned by host detection; 'default' marks the disabled fallback for
// an undetected agent with no explicit entry.
type McpPreferenceSource = 'explicit' | 'detected' | 'default'

/**
 * The one shared per-agent gate, resolved once from the root `targets` map and
 * the detected-agent set. Both the harness-bridge planner and the MCP planner
 * consume it; each surface then ANDs its own intrinsic precondition (only MCP
 * has one: servers must be declared). See ADR 0002, Constraint A.
 *
 *   gate(agent) = explicit targets[agent] if present, else (detected ? enabled : disabled)
 */
type AgentGate = {
  value: McpTargetPreference
  source: McpPreferenceSource
}

function resolveAgentGate(
  agentId: AgentId,
  targets: Record<string, McpTargetPreference>,
  detected: boolean,
): AgentGate {
  const explicit = targets[agentId]
  if (explicit) {
    return { value: explicit, source: 'explicit' }
  }
  if (detected) {
    return { value: 'enabled', source: 'detected' }
  }
  return { value: 'disabled', source: 'default' }
}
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
  preference: McpTargetPreference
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
  /** Desired artifact hashes from target mappers. Omitted before mapper output exists. */
  desiredArtifacts?: Partial<Record<AgentId, McpPlannedArtifact>>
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
   * Detection-defaulted targets whose builder could not represent a declared
   * server shape. They degrade to a skip instead of aborting the whole run.
   */
  degradedTargets?: Set<AgentId>
}

// Partial over AgentId: only agents that declare an mcp surface get a target.
// Every current agent does, but the type stays honest about an agent shipping
// `mcp: null` (an instruction-only harness), so consumers narrow before use.
// Built with a typed accumulator rather than `Object.fromEntries(...) as ...`:
// the keys flow from `agent.mcp.targetId` (already an AgentId), so no cast is
// needed to prove key membership.
const MCP_TARGETS: Partial<Record<AgentId, McpTargetMetadata>> = (() => {
  const targets: Partial<Record<AgentId, McpTargetMetadata>> = {}
  for (const agent of AGENTS) {
    if (!agent.mcp) continue
    targets[agent.mcp.targetId] = {
      targetId: agent.mcp.targetId,
      rootRelativePath: agent.mcp.artifactPath,
      outputFamily: agent.mcp.outputFamily,
      supportsDisabledEntries: agent.mcp.supportsDisabledEntries,
    }
  }
  return targets
})()

function buildMcpMaterializationPlan(
  mcp: McpConfig,
  targets: Record<string, McpTargetPreference>,
  options: McpMaterializationPlanOptions = {},
): McpMaterializationPlan {
  const hasServers = Object.keys(mcp.servers).length > 0
  const detectedTargets = options.detectedTargets || new Set<AgentId>()
  const degradedTargets = options.degradedTargets || new Set<AgentId>()
  const previousTargetsById = new Map(
    (options.previousTargets || []).map((target) => [target.targetId, target]),
  )

  const definedTargets = Object.values(MCP_TARGETS).filter(
    (target): target is McpTargetMetadata => target !== undefined,
  )

  return {
    orphanedArtifacts: options.orphanedArtifacts || [],
    targets: definedTargets.map((target) => {
      const preference = resolveAgentGate(
        target.targetId,
        targets,
        detectedTargets.has(target.targetId),
      )
      const serverPlans = buildServerPlans(target, mcp.servers)
      const desiredArtifact = options.desiredArtifacts?.[target.targetId]
      const previousTarget = previousTargetsById.get(target.targetId)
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
          degraded: degradedTargets.has(target.targetId),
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
  preference: McpTargetPreference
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

/**
 * Narrows a raw (e.g. lock-file) string to a known MCP target id. This is an
 * MCP-target check, not a general AgentId check: an instruction-only agent
 * (`mcp: null`) is a valid AgentId but is intentionally not a target here.
 */
function isMcpTargetId(value: string): value is AgentId {
  // Object.hasOwn, not `in`: a lock file can carry any string, and `in` would
  // also match inherited keys like `toString`.
  return Object.hasOwn(MCP_TARGETS, value)
}

export {
  MCP_TARGETS,
  buildMcpMaterializationPlan,
  isMcpTargetId,
  resolveAgentGate,
}
export type {
  AgentGate,
  McpArtifactReasonCode,
  McpArtifactStatus,
  McpExistingArtifact,
  McpMaterializationPlan,
  McpMaterializationPlanOptions,
  McpPlannedArtifact,
  McpPreferenceSource,
  McpServerPlan,
  McpServerPlanReasonCode,
  McpServerPlanStatus,
  McpTargetMetadata,
  McpTargetPlan,
}
