import path from 'node:path'

import type {
  ArtifactOperations,
  ArtifactOutcome,
} from '../artifacts/materialize.ts'
import type {
  OwnedEntryOperation,
  OwnedEntryOutcome,
} from '../artifacts/owned-entry.ts'
import type { GenerateResult } from '../generate.ts'
import type { GenerateReportData } from '../generate-workspace.ts'
import { projectMcpGenerateState } from '../mcp/state-projection.ts'
import type { McpGenerateArtifactState } from '../mcp/state-projection.ts'
import { stdoutColor } from './colors.ts'
import type { StyleTextStyle } from './colors.ts'

type GenerateMcpArtifactReport = {
  targetId: string
  artifactPath: string
  state: McpGenerateArtifactState
  status: string
  reason: string
  preference: string
  preferenceSource: string
  outputFamily: string
}

/**
 * One materialized (or, on a dry run, planned) change on a non-MCP surface,
 * with the verb already projected into the report's vocabulary. `state` is
 * 'written' | 'removed' | 'linked' | 'unlinked' | 'preserved'.
 */
type GenerateSurfaceRow = {
  state: string
  artifactPath: string
}

type GenerateReport = {
  configPath: string
  dryRun: boolean
  /** True when nothing changed on any surface this run. */
  noOp: boolean
  /**
   * What happened to AGENTS.md: 'updated' when written or rewritten,
   * 'unchanged' when already current, null when this run produced no
   * AGENTS.md content (e.g. a dry run, or a workspace with no sources).
   */
  agents: 'updated' | 'unchanged' | null
  mcpArtifacts: GenerateMcpArtifactReport[]
  /**
   * Owned MCP entry rows (opencode, Gemini): one row per managed server entry,
   * in `file :: entry` form, verbed per entry ('written' | 'removed' |
   * 'preserved' | 'unchanged'). Sourced from the executor's per-entry outcomes
   * on a real run and from the planned operations on a dry run.
   */
  ownedEntryArtifacts: GenerateSurfaceRow[]
  /** Harness surface rows: instruction file copies and bridge symlinks. */
  harnessArtifacts: GenerateSurfaceRow[]
  /** Skills runtime rows: package symlinks, proxy packages, legacy cleanup. */
  skillArtifacts: GenerateSurfaceRow[]
  /** Custom-agent rows: per-harness subagent definition files. */
  customAgentArtifacts: GenerateSurfaceRow[]
}

/** Projects engine results into the structured generate report consumed by JSON and text output. */
export function buildGenerateReport(
  configPath: string,
  data: GenerateReportData,
): GenerateReport {
  const { result, applied, dryRunPlans } = data
  // Dry runs report the plan; real runs report what the executor did, so a
  // write declined at the last moment shows up as preserved, not created.
  const outcomesByPath = new Map(
    (applied?.mcpOutcomes ?? []).map((outcome) => [
      outcome.rootRelativePath,
      outcome,
    ]),
  )

  const mcpArtifacts = result.mcpPlan.targets.map((target) => ({
    targetId: target.targetId,
    artifactPath: target.rootRelativePath,
    state: projectMcpGenerateState(
      target,
      outcomesByPath.get(target.rootRelativePath),
    ),
    status: target.status,
    reason: target.reason,
    preference: target.preference,
    preferenceSource: target.preferenceSource,
    outputFamily: target.outputFamily,
  }))

  // On a real run, harness and skill rows come from the executor's outcomes,
  // already filtered to what actually changed. On a dry run there are no
  // outcomes, so both sections are derived from the planned operations.
  const harnessArtifacts = result.dryRun
    ? planRowsFromOperations(harnessSurfaceOperations(result))
    : outcomeRows(applied?.harnessOutcomes ?? [])

  const skillArtifacts = result.dryRun
    ? planRowsFromOperations(
        dryRunPlans?.skillOperations ?? emptyArtifactOperations(),
      )
    : outcomeRows(applied?.skillOutcomes ?? [])

  const customAgentArtifacts = result.dryRun
    ? planRowsFromOperations(
        dryRunPlans?.customAgentOperations ?? emptyArtifactOperations(),
      )
    : outcomeRows(applied?.customAgentOutcomes ?? [])

  // Owned MCP entries (opencode, Gemini): the executor's per-entry outcomes on
  // a real run; the planned per-entry edits on a dry run (the surface plans
  // carry the operations in both modes).
  const ownedEntryArtifacts = result.dryRun
    ? ownedEntryPlanRows(mcpOwnedEntryOperations(result))
    : ownedEntryOutcomeRows(applied?.ownedEntryOutcomes ?? [])

  const agents = applied?.agentsOutcome ?? null

  const mcpChanged = mcpArtifacts.some(
    (artifact) => !['unchanged', 'skipped-inactive'].includes(artifact.state),
  )

  const harnessChanged = harnessArtifacts.some(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  const skillsChanged = skillArtifacts.some(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  const customAgentsChanged = customAgentArtifacts.some(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  // An opencode/Gemini-only change must flip noOp: their files change through
  // owned-entry outcomes, not whole-file MCP outcomes, so without this a run
  // that rewrote opencode.json would still report "No changes".
  const ownedEntriesChanged = ownedEntryArtifacts.some(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  const noOp =
    agents !== 'updated' &&
    !mcpChanged &&
    !ownedEntriesChanged &&
    !harnessChanged &&
    !skillsChanged &&
    !customAgentsChanged

  return {
    configPath: path.resolve(configPath),
    dryRun: result.dryRun,
    noOp,
    agents,
    mcpArtifacts,
    ownedEntryArtifacts,
    harnessArtifacts,
    skillArtifacts,
    customAgentArtifacts,
  }
}

/**
 * The mcp surface's grouped owned-entry operations (opencode, Gemini), used to
 * render the dry-run per-entry rows. Empty when no owned-entry surface planned
 * anything this run.
 */
function mcpOwnedEntryOperations(
  result: GenerateResult,
): OwnedEntryOperation[] {
  const mcp = result.surfacePlans.find((surface) => surface.surfaceId === 'mcp')

  return mcp?.ownedEntryOperations ?? []
}

/**
 * Projects executed owned-entry outcomes into report rows, one per managed
 * entry in `file :: entry` form. 'missing' entries are non-events (a removal
 * found nothing) and produce no row; 'unchanged' rows are kept for JSON and
 * hidden from text, matching every other surface. An applied entry is verbed by
 * its desire: 'removed' for a removal, 'written' for an upsert; a declined
 * entry is 'preserved' (user-edited, left as found).
 */
function ownedEntryOutcomeRows(
  outcomes: OwnedEntryOutcome[],
): GenerateSurfaceRow[] {
  const rows: GenerateSurfaceRow[] = []

  for (const outcome of outcomes) {
    for (const entry of outcome.entries) {
      if (entry.result === 'missing') continue

      const state =
        entry.result === 'declined'
          ? 'preserved'
          : entry.result === 'unchanged'
            ? 'unchanged'
            : entry.removed
              ? 'removed'
              : 'written'

      rows.push({
        state,
        artifactPath: `${outcome.rootRelativePath} :: ${entry.name}`,
      })
    }
  }

  return rows
}

/**
 * Derives planned per-entry pseudo-rows for the dry-run report from the grouped
 * owned-entry operations, in the executed rows' vocabulary. There are no
 * ownership decisions at plan time (proofs run at touch time), so every desired
 * edit becomes a row.
 */
function ownedEntryPlanRows(
  operations: OwnedEntryOperation[],
): GenerateSurfaceRow[] {
  const rows: GenerateSurfaceRow[] = []

  for (const operation of operations) {
    for (const entry of operation.desiredEntries) {
      rows.push({
        state: entry.removed ? 'removed' : 'written',
        artifactPath: `${operation.rootRelativePath} :: ${entry.name}`,
      })
    }
  }

  return rows
}

/**
 * The harness surface's planned operations, used to render the dry-run harness
 * rows. Falls back to an empty record if no harness surface plan is present.
 */
function harnessSurfaceOperations(result: GenerateResult): ArtifactOperations {
  const harness = result.surfacePlans.find(
    (surface) => surface.surfaceId === 'harness',
  )

  return harness?.operations ?? emptyArtifactOperations()
}

/** An empty operations record, used when no skill plan reached the report. */
function emptyArtifactOperations(): ArtifactOperations {
  return {
    ensureDirs: [],
    writes: [],
    removals: [],
    linkWrites: [],
    linkRemovals: [],
  }
}

/** The report verb for one executed outcome. */
function surfaceStateFromOutcome(outcome: ArtifactOutcome): string {
  // Ownership could not be proven, so the file was left untouched. Worth
  // surfacing so the user knows Agentplan deferred to their copy.
  if (outcome.result === 'declined') return 'preserved'
  // The path already matched the plan, so nothing was written. The text report
  // hides these; JSON keeps them so machines see the full picture.
  if (outcome.result === 'unchanged') return 'unchanged'
  switch (outcome.operation) {
    case 'write':
      return 'written'
    case 'remove':
      return 'removed'
    case 'link':
      return 'linked'
    case 'unlink':
      return 'unlinked'
  }
}

/**
 * The surface states the text report hides: 'unchanged' rows describe paths
 * that already matched the plan, which is noise in the human view but kept in
 * JSON so machines get every row.
 */
const HIDDEN_TEXT_SURFACE_STATES = new Set(['unchanged'])

/**
 * Projects executor outcomes into report rows. 'missing' (a removal found
 * nothing to remove) is a genuine non-event and produces no row at all;
 * 'unchanged' rows are kept so the JSON report is complete and are filtered out
 * of the text report at render time.
 */
function outcomeRows(outcomes: ArtifactOutcome[]): GenerateSurfaceRow[] {
  const rows: GenerateSurfaceRow[] = []

  for (const outcome of outcomes) {
    if (outcome.result === 'missing') continue
    rows.push({
      state: surfaceStateFromOutcome(outcome),
      artifactPath: outcome.rootRelativePath,
    })
  }

  return rows
}

/**
 * Derives planned pseudo-rows from artifact operations for the dry-run report,
 * using the same vocabulary as executed outcomes. There are no ownership
 * decisions at plan time, so every planned operation becomes a row.
 */
function planRowsFromOperations(
  operations: ArtifactOperations,
): GenerateSurfaceRow[] {
  const rows: GenerateSurfaceRow[] = []

  for (const removal of operations.removals) {
    rows.push({ state: 'removed', artifactPath: removal.rootRelativePath })
  }

  for (const removal of operations.linkRemovals) {
    rows.push({ state: 'unlinked', artifactPath: removal.rootRelativePath })
  }

  for (const write of operations.writes) {
    rows.push({ state: 'written', artifactPath: write.rootRelativePath })
  }

  for (const write of operations.linkWrites) {
    rows.push({ state: 'linked', artifactPath: write.rootRelativePath })
  }

  return rows
}

/** Renders the generate report as the human-facing text block. */
export function formatGenerateReportText(report: GenerateReport): string {
  const lines = [
    report.dryRun
      ? 'Dry run complete. No files were written.'
      : 'Generate complete.',
    `Config: ${report.configPath}`,
  ]

  // Nothing touched any surface: a single line, no section headers.
  if (report.noOp) {
    lines.push('', 'No changes.')

    return lines.join('\n')
  }

  if (report.agents === 'updated') {
    lines.push('', 'AGENTS.md updated')
  }

  appendSurfaceSection(lines, 'Harness surfaces:', report.harnessArtifacts)
  appendSurfaceSection(lines, 'Skills runtime:', report.skillArtifacts)
  appendSurfaceSection(lines, 'Custom agents:', report.customAgentArtifacts)
  appendMcpSection(lines, report.mcpArtifacts)
  appendSurfaceSection(
    lines,
    'Managed MCP entries:',
    report.ownedEntryArtifacts,
  )

  return lines.join('\n')
}

/**
 * Color for a generate-report verb. Constructive verbs (written, updated,
 * linked, adopted) are green; destructive verbs (removed, unlinked) are
 * yellow; preserved is cyan because it signals a user-edit that the reader
 * may want to act on; unchanged is dim because it is the absence of news.
 */
function verbColor(state: string): StyleTextStyle {
  if (PRESERVED_VERBS.has(state)) return 'cyan'
  if (DESTRUCTIVE_VERBS.has(state)) return 'yellow'
  if (UNCHANGED_VERBS.has(state)) return 'dim'
  return 'green'
}

const PRESERVED_VERBS = new Set(['preserved', 'preserved-user-owned'])
const DESTRUCTIVE_VERBS = new Set(['removed', 'unlinked'])
const UNCHANGED_VERBS = new Set(['unchanged'])

/**
 * Appends the MCP section, keeping its target-id column and dropping the
 * skipped-inactive rows that describe targets Agentplan never materializes.
 */
function appendMcpSection(
  lines: string[],
  artifacts: GenerateMcpArtifactReport[],
): void {
  const activeArtifacts = artifacts.filter(
    (artifact) => artifact.state !== 'skipped-inactive',
  )

  if (activeArtifacts.length === 0) return

  const targetW = Math.max(
    6,
    ...activeArtifacts.map((artifact) => artifact.targetId.length),
  )

  const stateW = Math.max(
    5,
    ...activeArtifacts.map((artifact) => artifact.state.length),
  )

  lines.push('', 'MCP artifacts:')
  for (const artifact of activeArtifacts) {
    lines.push(
      `  ${stdoutColor(artifact.state.padEnd(stateW), verbColor(artifact.state))}  ${artifact.targetId.padEnd(targetW)}  ${artifact.artifactPath}`,
    )
  }
}

/**
 * Appends a non-MCP surface section, padding the state column to the widest
 * state within that section. Rows whose state the text view hides (unchanged
 * paths) are dropped first; the section is suppressed when nothing visible
 * remains.
 */
function appendSurfaceSection(
  lines: string[],
  header: string,
  rows: GenerateSurfaceRow[],
): void {
  const visibleRows = rows.filter(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  if (visibleRows.length === 0) return

  const stateW = Math.max(...visibleRows.map((row) => row.state.length))

  lines.push('', header)
  for (const row of visibleRows) {
    lines.push(
      `  ${stdoutColor(row.state.padEnd(stateW), verbColor(row.state))}  ${row.artifactPath}`,
    )
  }
}
