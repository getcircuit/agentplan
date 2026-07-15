// State projection for the custom-agents surface: which canonical agents
// resolve, and the per-harness fate of each. Pure projection over a fresh plan;
// nothing is persisted beyond the ledger. The planner is the single place that
// decides each (agent, surface) cell's fate, and this module surfaces that
// verdict directly so neither the CLI nor the UI re-derives it.

import { agentLabel } from '../agents/index.ts'
import type { AgentId } from '../agents/contract.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { resolveCustomAgents } from './sources.ts'
import type { CustomAgentSources } from './sources.ts'
import { mergeCustomAgentSources } from './generate.ts'
import { planCustomAgentArtifacts } from './runtime-artifacts.ts'
import type { CustomAgentTargetStatus } from './runtime-artifacts.ts'

/** One harness's fate for one agent, for the dashboard's per-agent detail. */
type CustomAgentHarnessRow = {
  surfaceId: string
  /** Human-facing harness name (`claudeCode` renders as "Claude Code"). */
  label: string
  status: CustomAgentTargetStatus
  /** The root-relative file path, present only when the status is `written`. */
  artifactPath: string | null
}

/** One canonical agent plus where it resolves and how each harness treats it. */
type CustomAgentRow = {
  name: string
  description: string
  /**
   * The effective surfacing intent. `primary` exposes the agent on a harness's
   * primary surface; `delegate` keeps it delegation-only. An omitted source
   * `surface` resolves to `delegate` here, because absence renders identically
   * to `delegate` downstream, so the list always shows a concrete value.
   */
  surface: 'delegate' | 'primary'
  /** Root-relative source file the agent was parsed from. */
  sourcePath: string
  harnesses: CustomAgentHarnessRow[]
}

type ListCustomAgentsResult = {
  /** One row per resolved canonical agent, with its per-harness target rows. */
  resolvedAgents: CustomAgentRow[]
}

/** Projects the custom-agents surface state from config and host detection. */
function listCustomAgents({
  rootDir,
  sources,
  extends: extendsValue,
  enabledTargets,
  previousArtifacts,
}: {
  rootDir: string
  sources: CustomAgentSources | undefined
  extends?: string | string[]
  /** The resolved enabled-harness set (resolveAgentGate verdict, fix #1). */
  enabledTargets: Set<AgentId>
  previousArtifacts: OwnedArtifact[]
}): ListCustomAgentsResult {
  const mergedSources = mergeCustomAgentSources(rootDir, extendsValue, sources)
  const resolved = resolveCustomAgents({ rootDir, sources: mergedSources })
  const plan = planCustomAgentArtifacts({
    agents: resolved.agents,
    enabledTargets,
    previousArtifacts,
  })

  // The written file path per (agent, surface), so a `written` harness row can
  // carry its artifact path. id shape: custom-agent:<surfaceId>:<agentName>.
  // Only the first two colons are separators; an agentName may itself contain
  // `:` (a valid filename on Linux), so the remainder is the full agent name.
  const pathByCell = new Map(
    plan.ledger.map((entry) => {
      const firstColon = entry.id.indexOf(':')
      const secondColon = entry.id.indexOf(':', firstColon + 1)
      const surfaceId = entry.id.slice(firstColon + 1, secondColon)
      const agentName = entry.id.slice(secondColon + 1)

      return [`${surfaceId}:${agentName}`, entry.path]
    }),
  )

  // Group the planner's per-cell statuses by agent so each agent carries its own
  // harness rows. The planner reports every (agent, surface) pair it considered,
  // so this is a faithful regroup, not a re-derivation.
  const harnessRowsByAgent = new Map<string, CustomAgentHarnessRow[]>()

  for (const report of plan.targetStatuses) {
    const rows = harnessRowsByAgent.get(report.agentName) ?? []

    rows.push({
      surfaceId: report.surfaceId,
      label: agentLabel(report.targetId),
      status: report.status,
      artifactPath:
        report.status === 'written'
          ? (pathByCell.get(`${report.surfaceId}:${report.agentName}`) ?? null)
          : null,
    })
    harnessRowsByAgent.set(report.agentName, rows)
  }

  const resolvedAgents: CustomAgentRow[] = resolved.agents.map((agent) => ({
    name: agent.name,
    description: agent.description,
    // An omitted source `surface` is treated as `delegate` everywhere downstream,
    // so the projected row carries the effective value, never undefined.
    surface: agent.surface ?? 'delegate',
    sourcePath: agent.sourcePath,
    harnesses: harnessRowsByAgent.get(agent.name) ?? [],
  }))

  return { resolvedAgents }
}

export { listCustomAgents }
export type { CustomAgentHarnessRow, CustomAgentRow, ListCustomAgentsResult }
