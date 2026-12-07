import path from 'node:path'

import { hasErrors } from '../../diagnostics.ts'
import type {
  ArtifactOperations,
  ArtifactOutcome,
} from '../../artifacts/materialize.ts'
import type {
  OwnedEntryOperation,
  OwnedEntryOutcome,
} from '../../artifacts/owned-entry.ts'
import type { SurfacedOwnedEntryOutcome } from '../../apply.ts'
import type {
  SettingsArrayDeclined,
  SettingsMergeOperation,
} from '../../settings/settings-merge.ts'
import type { GenerateResult } from '../../generate.ts'
import type { GenerateReportData } from '../../generate-workspace.ts'
import type { SkillRuntimePlan } from '../../skills/runtime-artifacts.ts'
import { stdoutColor } from './colors.ts'
import type { StyleTextStyle } from './colors.ts'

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
  /**
   * True when generation reports errors, a skill needs manual repair, or an
   * instruction file Agentplan owns could not be updated. generate exits 1.
   */
  incomplete: boolean
  /** True when nothing changed on any surface this run. */
  noOp: boolean
  /**
   * Canonical instruction status: a dry-run write is 'planned'; real runs
   * report 'updated', 'unchanged', or 'preserved'. Null means no canonical
   * operation was planned or executed.
   */
  agentsMd: 'planned' | 'updated' | 'unchanged' | 'preserved' | null
  /**
   * Owned MCP entry rows (opencode, Gemini): one row per managed server entry,
   * in `file :: entry` form, verbed per entry ('written' | 'removed' |
   * 'preserved' | 'unchanged'). Sourced from the executor's per-entry outcomes
   * (surfaceId 'mcp') on a real run and from the planned MCP operations on a dry
   * run. Settings keys ride `settingsOwnedEntryArtifacts`, never this list.
   */
  ownedEntryArtifacts: GenerateSurfaceRow[]
  /**
   * Owned settings key rows: one row per managed top-level key spliced
   * into a user-owned harness config file, in `file :: key` form, verbed per key
   * like the MCP rows. Sourced from the executor's per-entry outcomes (surfaceId
   * 'settings') on a real run and from the planned settings operations on a dry
   * run. Kept separate from `ownedEntryArtifacts` so a settings write is reported
   * under "Settings keys:" and is visible in `--dry-run`, not mislabeled as MCP.
   */
  settingsOwnedEntryArtifacts: GenerateSurfaceRow[]
  /**
   * Array elements the array merge preserved and left to the user, tagged
   * with their target file, key, path, and reason. Rendered as a "Settings array
   * merge:" note grouped by reason. Empty on a dry run (no merge executes) and in
   * the common case (every element merged cleanly).
   */
  settingsArrayMergeDeclined: (SettingsArrayDeclined & {
    rootRelativePath: string
  })[]
  /** Harness surface rows: instruction bridges and skills bridge symlinks. */
  bridgeArtifacts: GenerateSurfaceRow[]
  /** Skills runtime rows: copied packages and proxy packages. */
  skillArtifacts: GenerateSurfaceRow[]
  /** Custom-agent rows: per-harness subagent definition files. */
  customAgentArtifacts: GenerateSurfaceRow[]
  /** Harness-file rows: whole-file harness artifacts. */
  harnessFileArtifacts: GenerateSurfaceRow[]
}

/** Projects engine results into the structured generate report consumed by JSON and text output. */
export function buildGenerateReport(
  configPath: string,
  data: GenerateReportData,
): GenerateReport {
  const { result, applied, dryRunPlans } = data

  // On a real run, harness and skill rows come from the executor's outcomes,
  // already filtered to what actually changed. On a dry run there are no
  // outcomes, so both sections are derived from the planned operations.
  const bridgeArtifacts = result.dryRun
    ? planRowsFromOperations(harnessSurfaceOperations(result))
    : outcomeRows(applied?.harnessOutcomes ?? []).filter(
        (row) => row.state !== 'unchanged',
      )

  const skillArtifacts = result.dryRun
    ? skillPlanRows(dryRunPlans?.skillRuntime ?? null)
    : outcomeRows(applied?.skillOutcomes ?? [])

  const customAgentArtifacts = result.dryRun
    ? planRowsFromOperations(
        dryRunPlans?.customAgentOperations ?? emptyArtifactOperations(),
      )
    : outcomeRows(applied?.customAgentOutcomes ?? [])

  const harnessFileArtifacts = result.dryRun
    ? planRowsFromOperations(
        dryRunPlans?.harnessFileOperations ?? emptyArtifactOperations(),
      )
    : outcomeRows(applied?.harnessFileOutcomes ?? [])

  // Owned MCP entries (opencode, Gemini): the executor's per-entry outcomes on
  // a real run (only the 'mcp'-surface outcomes; settings ride their own list
  // below); the planned per-entry edits on a dry run (the mcp surface plan carries
  // the operations in both modes).
  const ownedEntryArtifacts = result.dryRun
    ? ownedEntryPlanRows(mcpOwnedEntryOperations(result))
    : ownedEntryOutcomeRows(
        ownedEntryOutcomesForSurface(applied?.ownedEntryOutcomes, 'mcp'),
      )

  // Owned settings keys: the same split, from the 'settings'-surface
  // outcomes on a real run and the planned settings operations on a dry run. Kept
  // apart from the MCP rows so a settings write reports under its own header and
  // shows up in a dry run, instead of being lumped under the MCP section.
  const settingsOwnedEntryArtifacts = result.dryRun
    ? [
        ...ownedEntryPlanRows(dryRunPlans?.settingsOperations ?? []),
        ...settingsMergePlanRows(dryRunPlans?.settingsMergeOperations ?? []),
      ]
    : ownedEntryOutcomeRows(
        ownedEntryOutcomesForSurface(applied?.ownedEntryOutcomes, 'settings'),
      )

  // Declined array elements come only from a real run's merge execution.
  const settingsArrayMergeDeclined = applied?.settingsArrayMergeDeclined ?? []

  const canonicalWritePlanned = result.surfacePlans.some((surface) =>
    surface.operations.writes.some(
      (write) => write.rootRelativePath === 'AGENTS.md',
    ),
  )
  const agentsMd =
    result.dryRun && canonicalWritePlanned
      ? 'planned'
      : (applied?.agentsOutcome ?? null)

  const harnessChanged = bridgeArtifacts.some(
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

  // A settings-only change (a new/updated/removed owned settings key) must flip
  // noOp too: its file changes through settings owned-entry outcomes, so without
  // this a run whose only change was a settings key would report "No changes".
  const settingsEntriesChanged = settingsOwnedEntryArtifacts.some(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  // A harness-file-only change (a new/updated/removed harnessFiles pair) likewise
  // must flip noOp: without this a run whose only change was a native source
  // edit would report "No changes" while disk changed.
  const harnessFilesChanged = harnessFileArtifacts.some(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  const noOp =
    agentsMd !== 'updated' &&
    agentsMd !== 'planned' &&
    agentsMd !== 'preserved' &&
    !ownedEntriesChanged &&
    !settingsEntriesChanged &&
    !harnessChanged &&
    !skillsChanged &&
    !customAgentsChanged &&
    !harnessFilesChanged

  return {
    configPath: path.resolve(configPath),
    dryRun: result.dryRun,
    incomplete: hasErrors(data.diagnostics) || data.blockedUpdates.length > 0,
    noOp,
    agentsMd,
    ownedEntryArtifacts,
    settingsOwnedEntryArtifacts,
    settingsArrayMergeDeclined,
    bridgeArtifacts,
    skillArtifacts,
    customAgentArtifacts,
    harnessFileArtifacts,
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
 * The owned-entry outcomes produced by ONE surface ('mcp' or 'settings'), from
 * the flat tagged list apply returns. Splitting on the surface tag is what keeps
 * a settings write out of the MCP section (and vice versa) on a real run.
 */
function ownedEntryOutcomesForSurface(
  outcomes: SurfacedOwnedEntryOutcome[] | undefined,
  surfaceId: string,
): OwnedEntryOutcome[] {
  return (outcomes ?? []).filter((outcome) => outcome.surfaceId === surfaceId)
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
 * Derives planned per-key pseudo-rows for the dry-run report from the array-merge
 * operations, in the executed rows' vocabulary. Ownership decisions
 * (per-element proofs) run at touch time, so a dry run shows each array-containing
 * key as a plain 'written' row under "Settings keys:", beside the whole-value ones.
 */
function settingsMergePlanRows(
  operations: SettingsMergeOperation[],
): GenerateSurfaceRow[] {
  const rows: GenerateSurfaceRow[] = []

  for (const operation of operations) {
    for (const desire of operation.desired) {
      rows.push({
        state: 'written',
        artifactPath: `${operation.rootRelativePath} :: ${desire.key}`,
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

  const operations = harness?.operations ?? emptyArtifactOperations()
  return {
    ...operations,
    writes: operations.writes.filter(
      (write) => write.rootRelativePath !== 'AGENTS.md',
    ),
  }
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
  const labels: Record<ArtifactOutcome['operation'], string> = {
    write: 'written',
    remove: 'removed',
    link: 'linked',
    unlink: 'unlinked',
  }
  return labels[outcome.operation]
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

/**
 * Lists the planned skills runtime as report rows, in the order a real run
 * applies them: whole packages to delete, packages to copy, then plain
 * operations such as scoped proxy files. Packages are named by their folder,
 * as a real run reports them.
 */
function skillPlanRows(runtime: SkillRuntimePlan | null): GenerateSurfaceRow[] {
  if (!runtime) return []

  return [
    ...runtime.packageRemovals.map((removal) => ({
      state: 'removed',
      artifactPath: removal.rootRelativePath,
    })),
    ...runtime.packageWrites.map((write) => ({
      state: 'written',
      artifactPath: write.rootRelativePath,
    })),
    ...planRowsFromOperations(runtime.operations),
  ]
}

/** Renders the generate report as the human-facing text block. */
export function formatGenerateReportText(report: GenerateReport): string {
  let heading = report.incomplete
    ? 'Generate incomplete.'
    : 'Generate complete.'

  if (report.dryRun) {
    heading = report.incomplete
      ? 'Dry run found blocked updates. No files were written.'
      : 'Dry run complete. No files were written.'
  }

  const lines = [heading, `Config: ${report.configPath}`]

  // Nothing touched any surface: a single line, no section headers.
  if (report.noOp) {
    lines.push('', 'No changes.')

    return lines.join('\n')
  }

  if (report.agentsMd === 'updated') {
    lines.push('', 'AGENTS.md updated')
  } else if (report.agentsMd === 'planned') {
    lines.push('', 'AGENTS.md update planned')
  } else if (report.agentsMd === 'preserved') {
    lines.push('', 'AGENTS.md preserved (ownership could not be verified)')
  }

  appendSurfaceSection(lines, 'Bridges:', report.bridgeArtifacts)
  appendSurfaceSection(lines, 'Skills runtime:', report.skillArtifacts)
  appendSurfaceSection(lines, 'Custom agents:', report.customAgentArtifacts)
  appendSurfaceSection(lines, 'Harness files:', report.harnessFileArtifacts)
  appendSurfaceSection(
    lines,
    'Managed MCP entries:',
    report.ownedEntryArtifacts,
  )
  appendSurfaceSection(
    lines,
    'Settings keys:',
    report.settingsOwnedEntryArtifacts,
  )

  appendSettingsArrayMergeNote(lines, report.settingsArrayMergeDeclined)

  return lines.join('\n')
}

/** The human-readable label for each array-merge decline reason. */
const ARRAY_MERGE_REASON_LABEL: Record<
  SettingsArrayDeclined['reason'],
  string
> = {
  'user-squatter-collision': 'You already wrote these (left to you):',
  'owned-element-removed': 'You removed these, so they were not re-added:',
  'owned-duplicate-ambiguous':
    'These appear more than once, so they were left to you (no longer claimed):',
}

/**
 * Appends the "Settings array merge:" note: the array elements the
 * merge preserved and left to the user, grouped by reason so a reader sees at a
 * glance what was NOT touched and why. Suppressed when nothing was declined.
 */
function appendSettingsArrayMergeNote(
  lines: string[],
  declined: (SettingsArrayDeclined & { rootRelativePath: string })[],
): void {
  if (declined.length === 0) return

  lines.push('', 'Settings array merge:')

  const reasons: SettingsArrayDeclined['reason'][] = [
    'user-squatter-collision',
    'owned-element-removed',
    'owned-duplicate-ambiguous',
  ]
  for (const reason of reasons) {
    const forReason = declined.filter((item) => item.reason === reason)
    if (forReason.length === 0) continue

    lines.push(`  ${ARRAY_MERGE_REASON_LABEL[reason]}`)
    for (const item of forReason) {
      const location = `${item.rootRelativePath} :: ${item.path.join('.')}`
      lines.push(`    ${location}  ${JSON.stringify(item.conflict)}`)
    }
  }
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
