import type { CustomAgentRow } from './custom-agents/list-custom-agents.ts'
import type { Diagnostic } from './diagnostics.ts'
import type { SkillProblem } from './skills/list-skills.ts'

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
 * `list()` MCP result; carries only the verify diagnostics the projection
 * consumes, never the raw per-server MCP internals. (There is no whole-file
 * artifact drift: every MCP surface is owned-entry.)
 */
type McpIssueFacts = {
  diagnostics: Diagnostic[]
}

/**
 * Maps a materialized artifact id back to the declared server that owns it, the
 * same membership test the dashboard used to run client-side: a server owns the
 * artifact when one of its materialized harness ids is a substring of it. Best
 * effort; null when no declared server claims it.
 */
function serverForArtifact(
  artifact: string,
  servers: Array<{ name: string; materializedHarnesses: string[] }>,
): string | null {
  const match = servers.find((server) =>
    server.materializedHarnesses.some((harnessId) =>
      artifact.includes(harnessId),
    ),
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
    // showing its message and next step. Keying off the code, not the prose, means
    // rewording a message never silently reclassifies the issue.
    const isExternalStaleness = problem.code === 'external-staleness'
    let message = problem.message

    if (problem.nextStep) message += ` Fix: ${problem.nextStep}`

    return {
      id: `skill-problem-${index}`,
      section: 'skills',
      severity: isExternalStaleness ? 'warning' : 'error',
      entity: 'Skills plan',
      message: isExternalStaleness
        ? 'Config was edited outside the dashboard. Regenerate to resync.'
        : message,
      anchorKey: null,
      ...(isExternalStaleness ? { action: 'regenerate' as const } : {}),
    }
  })
}

/** MCP issues: verify diagnostics keyed to the owning server where one is named. */
function mcpIssues(
  mcp: McpIssueFacts,
  servers: Array<{ name: string; materializedHarnesses: string[] }>,
): ProjectedIssue[] {
  const out: ProjectedIssue[] = []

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
 * Why the dashboard cannot edit or regenerate: the lock file's name and the
 * refusal the config pipeline returns for it (a 1.x, newer-version or
 * unreadable lock).
 */
type LockRefusal = {
  file: string
  message: string
}

/**
 * Every dashboard issue, projected from the same facts the CLI formats: the
 * lock refusal, the skills-plan problems, the MCP artifact-drift and verify
 * diagnostics, and the custom-agent per-harness verdicts. The UI renders this
 * list directly, so the severity, entity, and message decisions live here, not
 * in the browser.
 */
function projectIssues({
  lockRefusal,
  skillProblems,
  mcp,
  servers,
  customAgents,
  configDiagnostics,
}: {
  /** Set when the lock blocks every dashboard edit and regenerate. */
  lockRefusal: LockRefusal | null
  skillProblems: SkillProblem[]
  mcp: McpIssueFacts | null
  servers: Array<{ name: string; materializedHarnesses: string[] }>
  customAgents: CustomAgentRow[]
  /** Warnings for missing or malformed extends bases, shown with or without a lock. */
  configDiagnostics: Diagnostic[]
}): ProjectedIssue[] {
  const configCodes = new Set(
    configDiagnostics.map((diagnostic) => diagnostic.code),
  )
  // Regenerate is refused while the lock blocks it, so the lock issue takes the
  // place of the staleness warning that would offer it.
  const actionableProblems = lockRefusal
    ? skillProblems.filter((problem) => problem.code !== 'external-staleness')
    : skillProblems

  return [
    ...(lockRefusal ? [lockRefusalIssue(lockRefusal)] : []),
    ...configIssues(configDiagnostics),
    ...skillIssues(actionableProblems),
    // The MCP plan repeats the base warnings; they are listed once, above.
    ...(mcp
      ? mcpIssues(
          {
            diagnostics: mcp.diagnostics.filter(
              (diagnostic) => !configCodes.has(diagnostic.code),
            ),
          },
          servers,
        )
      : []),
    ...customAgentIssues(customAgents),
  ]
}

/**
 * The issue for a lock the dashboard cannot write. Listed under Instructions
 * with the extends-base issues because it blocks every surface; it carries no
 * action, since the only fix is running `agentplan generate` from a terminal.
 */
function lockRefusalIssue(refusal: LockRefusal): ProjectedIssue {
  return {
    id: 'lock-refusal',
    section: 'instructions',
    severity: 'error',
    entity: refusal.file,
    message: refusal.message,
    anchorKey: null,
  }
}

/** Extends-base issues, listed under Instructions because they block every surface's generation. */
function configIssues(diagnostics: Diagnostic[]): ProjectedIssue[] {
  return diagnostics.map((diagnostic, index) => ({
    id: `config-diag-${index}`,
    section: 'instructions',
    severity: diagnostic.severity === 'error' ? 'error' : 'warning',
    entity: diagnostic.source ?? 'extends',
    message: diagnosticMessage(diagnostic),
    anchorKey: null,
  }))
}

export { projectIssues }
export type { ProjectedIssue, IssueSection, McpIssueFacts }
