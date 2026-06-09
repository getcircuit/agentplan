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

// 'detected' marks a target enabled by the default rule (harness installed plus
// user MCP opt-in), distinct from 'explicit' (named in mcp.targets) and
// 'default' (the disabled fallback).
type McpPreferenceSource = 'explicit' | 'detected' | 'default'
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
   * Whether the user config (not the extended base) opted into MCP by declaring
   * an `mcp` key. Required for any detection default to apply: the shared base
   * config must never auto-materialize MCP servers onto a machine.
   */
  userMcpOptIn?: boolean
  /**
   * Detection-defaulted targets whose builder could not represent a declared
   * server shape. They degrade to a skip instead of aborting the whole run.
   */
  degradedTargets?: Set<AgentId>
}

// The cast below claims totality over AgentId even though the construction
// filters agents without an mcp surface. Today every registered agent declares
// one, and the registry invariants test pins that assumption; revisit this
// typing (Partial plus narrowing) when an agent ships with mcp: null.
const MCP_TARGETS: Record<AgentId, McpTargetMetadata> = Object.fromEntries(
  AGENTS.flatMap((agent) => {
    if (!agent.mcp) {
      return []
    }

    return [
      [
        agent.mcp.targetId,
        {
          targetId: agent.mcp.targetId,
          rootRelativePath: agent.mcp.artifactPath,
          outputFamily: agent.mcp.outputFamily,
          supportsDisabledEntries: agent.mcp.supportsDisabledEntries,
        },
      ],
    ]
  }),
) as Record<AgentId, McpTargetMetadata>

function buildMcpMaterializationPlan(
  mcp: McpConfig,
  options: McpMaterializationPlanOptions = {},
): McpMaterializationPlan {
  const hasServers = Object.keys(mcp.servers).length > 0
  const detectedTargets = options.detectedTargets || new Set<AgentId>()
  const userMcpOptIn = options.userMcpOptIn || false
  const degradedTargets = options.degradedTargets || new Set<AgentId>()
  const previousTargetsById = new Map(
    (options.previousTargets || []).map((target) => [target.targetId, target]),
  )

  return {
    orphanedArtifacts: options.orphanedArtifacts || [],
    targets: Object.values(MCP_TARGETS).map((target) => {
      const preference = resolveTargetPreference(
        target,
        mcp.targets,
        hasServers,
        detectedTargets.has(target.targetId),
        userMcpOptIn,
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

// The single rule for whether a target is materialized, shared by the plan and
// by buildMcpArtifacts so the two never drift:
//
//  1. An explicit mcp.targets entry always wins, in both directions.
//  2. Otherwise a target defaults on only when ALL hold: servers are declared,
//     the user config opted into MCP, and the target's harness is detected as
//     installed. This is uniform across targets (opencode is no longer special).
//  3. Otherwise the target stays off.
//
// Guard 2 (user MCP opt-in) is a supply-chain guard: MCP servers run commands,
// so the shared checked-in base config must never auto-materialize them onto a
// machine; only the user's own gitignored config opting into MCP does.
function resolveTargetPreference(
  target: { targetId: AgentId },
  preferences: Record<string, McpTargetPreference>,
  hasServers: boolean,
  detected: boolean,
  userMcpOptIn: boolean,
): { value: McpTargetPreference; source: McpPreferenceSource } {
  const explicitPreference = preferences[target.targetId]
  if (explicitPreference) {
    return { value: explicitPreference, source: 'explicit' }
  }

  if (hasServers && userMcpOptIn && detected) {
    return { value: 'enabled', source: 'detected' }
  }

  return { value: 'disabled', source: 'default' }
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

/** Narrows a raw (e.g. lock-file) string to a known MCP target id. */
function isAgentId(value: string): value is AgentId {
  return value in MCP_TARGETS
}

export {
  MCP_TARGETS,
  buildMcpMaterializationPlan,
  isAgentId,
  resolveTargetPreference,
}
export type {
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
