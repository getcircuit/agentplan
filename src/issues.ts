import type { CustomAgentRow } from './custom-agents/list-custom-agents.ts'
import type { Diagnostic } from './diagnostics.ts'
import type { SkillProblem } from './skills/index.ts'

/**
 * The dashboard section an issue routes to. Mirrors the UI's `SectionId` minus
 * the concept-only Overview, so a projected issue can drive the sidebar health
 * dot and the issues-tray navigation. Kept here (not imported from the UI) so
 * the engine stays the source of truth for the contract the UI renders.
 */
type IssueSection =
  | 'skills'
  | 'mcp'
  | 'instructions'
  | 'harnesses'
  | 'custom-agents'

/**
 * One projected dashboard issue: the engine decides severity, the human entity
 * and message, and which section it belongs to, so the UI renders the row
 * without re-deriving any of it from raw diagnostics or artifact arrays.
 *
 * `anchorKey` is the stable per-section key the offending row is keyed by (a
 * server name, an agent name), or null when the issue has no row to scroll to.
 * The UI turns it into a DOM id; the engine never speaks DOM. `action` is an
 * optional one-click remedy the tray renders a button for (`regenerate` resyncs
 * the runtime after an out-of-band config edit).
 */
type ProjectedIssue = {
  id: string
  section: IssueSection
  severity: 'error' | 'warning'
  entity: string
  message: string
  anchorKey: string | null
  action?: 'regenerate'
}

/**
 * The narrow MCP facts the issue projector reads. Sourced from the engine's own
 * `list()` MCP result; carries only the artifact-drift arrays and diagnostics
 * the projection consumes, never the raw per-target MCP internals.
 */
type McpIssueFacts = {
  divergedManagedArtifacts: string[]
  staleManagedArtifacts: string[]
  diagnostics: Diagnostic[]
}

/**
 * Maps a materialized artifact id back to the declared server that owns it, the
 * same membership test the dashboard used to run client-side: a server owns the
 * artifact when one of its materialized target ids is a substring of it. Best
 * effort; null when no declared server claims it.
 */
function serverForArtifact(
  artifact: string,
  servers: Array<{ name: string; materializedTargets: string[] }>,
): string | null {
  const match = servers.find((server) =>
    server.materializedTargets.some((target) => artifact.includes(target)),
  )

  return match?.name ?? null
}

/** Flattens a diagnostic's structured fix into the single message line the tray shows. */
function diagnosticMessage(diagnostic: Diagnostic): string {
  if (diagnostic.fix?.kind === 'run') {
    return `${diagnostic.summary} Fix: ${diagnostic.fix.command}`
  }

  if (diagnostic.fix?.kind === 'edit') {
    return `${diagnostic.summary} Edit ${diagnostic.fix.path}: ${diagnostic.fix.instruction}`
  }

  if (diagnostic.fix?.kind === 'note') {
    return `${diagnostic.summary} ${diagnostic.fix.text}`
  }

  return diagnostic.summary
}

/** Skill-plan problems: external staleness reads as an actionable resync, the rest stay hard errors. */
function skillIssues(problems: SkillProblem[]): ProjectedIssue[] {
  return problems.map((problem, index) => {
    // An `external-staleness` code is a true external-edit staleness: the user
    // (or a CLI) edited agentplan.jsonc outside the dashboard, so the lock is
    // behind. That is a one-click resync, not a failure, so it reads as an
    // actionable warning. Every other skills problem stays a hard error,
    // showing its message verbatim. Keying off the code, not the prose, means
    // rewording a message never silently reclassifies the issue.
    const isExternalStaleness = problem.code === 'external-staleness'

    return {
      id: `skill-problem-${index}`,
      section: 'skills',
      severity: isExternalStaleness ? 'warning' : 'error',
      entity: 'Skills plan',
      message: isExternalStaleness
        ? 'Config was edited outside the dashboard. Regenerate to resync.'
        : problem.message,
      anchorKey: null,
      ...(isExternalStaleness ? { action: 'regenerate' as const } : {}),
    }
  })
}

/** MCP issues: drift errors keyed to the owning server, stale-artifact and verify-diagnostic warnings. */
function mcpIssues(
  mcp: McpIssueFacts,
  servers: Array<{ name: string; materializedTargets: string[] }>,
): ProjectedIssue[] {
  const out: ProjectedIssue[] = []

  for (const artifact of mcp.divergedManagedArtifacts) {
    const server = serverForArtifact(artifact, servers)

    out.push({
      id: `mcp-diverged-${artifact}`,
      section: 'mcp',
      severity: 'error',
      entity: server ?? artifact,
      message: `Materialized config drifted from the plan at ${artifact}.`,
      anchorKey: server,
    })
  }

  for (const artifact of mcp.staleManagedArtifacts) {
    out.push({
      id: `mcp-stale-${artifact}`,
      section: 'mcp',
      severity: 'warning',
      entity: artifact,
      message: `Stale managed artifact left on disk: ${artifact}. Run agentplan generate to clean it up.`,
      anchorKey: null,
    })
  }

  for (const [index, diagnostic] of mcp.diagnostics.entries()) {
    if (diagnostic.severity === 'notice') continue
    out.push({
      id: `mcp-diag-${index}`,
      section: 'mcp',
      severity: diagnostic.severity === 'error' ? 'error' : 'warning',
      entity: diagnostic.source ?? 'MCP',
      message: diagnosticMessage(diagnostic),
      anchorKey: diagnostic.source
        ? serverForArtifact(diagnostic.source, servers)
        : null,
    })
  }

  return out
}

/** Custom-agent issues: a reader-conflict is a hard error, a capability skip a warning; other verdicts are normal. */
function customAgentIssues(agents: CustomAgentRow[]): ProjectedIssue[] {
  const out: ProjectedIssue[] = []

  for (const agent of agents) {
    for (const harness of agent.harnesses) {
      if (
        harness.status !== 'reader-conflict' &&
        harness.status !== 'skipped-capability'
      ) {
        continue
      }

      const isConflict = harness.status === 'reader-conflict'

      out.push({
        id: `custom-agent-${harness.status}-${agent.name}-${harness.surfaceId}`,
        section: 'custom-agents',
        severity: isConflict ? 'error' : 'warning',
        entity: agent.name,
        message: isConflict
          ? `Agent "${agent.name}" was not written for ${harness.label}: another enabled harness reading that dir cannot express a restriction it sets.`
          : `Agent "${agent.name}" was skipped for ${harness.label}: the harness cannot express a field the agent sets.`,
        anchorKey: agent.name,
      })
    }
  }

  return out
}

/**
 * Every dashboard issue, projected from the same facts the CLI formats: the
 * skills-plan problems, the MCP artifact-drift and verify diagnostics, and the
 * custom-agent per-harness verdicts. The UI renders this list directly, so the
 * severity, entity, and message decisions live here, not in the browser.
 */
function projectIssues({
  skillProblems,
  mcp,
  servers,
  customAgents,
}: {
  skillProblems: SkillProblem[]
  mcp: McpIssueFacts | null
  servers: Array<{ name: string; materializedTargets: string[] }>
  customAgents: CustomAgentRow[]
}): ProjectedIssue[] {
  return [
    ...skillIssues(skillProblems),
    ...(mcp ? mcpIssues(mcp, servers) : []),
    ...customAgentIssues(customAgents),
  ]
}

export { projectIssues, serverForArtifact }
export type { ProjectedIssue, IssueSection, McpIssueFacts }
