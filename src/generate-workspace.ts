import { UserFacingError } from './user-facing-error.ts'
import fs from 'node:fs'
import path from 'node:path'

import { generate, resolvedConfigDiagnostics } from './generate.ts'
import type { GenerateResult } from './generate.ts'
import type { UserConfig } from './user-config-contract.ts'
import { parseUserConfig } from './config-shape.ts'
import { readInheritedConfig } from './declared-config.ts'
import type { InheritedConfig } from './declared-config.ts'
import {
  computeResolvedSkillsAndSchema,
  generateSkills,
} from './skills/generate-skills.ts'
import type {
  GenerateResult as SkillGenerateResult,
  ShadowedSkill,
  SkillGeneratorOptions,
  SkillLockEntry,
} from './skills/generate-skills.ts'
import { generateCustomAgents } from './custom-agents/index.ts'
import type { CustomAgentsResult } from './custom-agents/index.ts'
import { applyGenerateOutputs, applySkillOutputs } from './apply.ts'
import { readLockOwnedArtifacts } from './lock.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import type { ApplyResult } from './apply.ts'
import { guardMaterializableSources } from './guard-materializable-sources.ts'
import { buildHarnessFilesOutputs } from './harness-files-outputs.ts'
import type { HarnessFilesOutputs as HarnessFilesSurface } from './harness-files-outputs.ts'
import { buildSettingsOutputs } from './settings/settings-outputs.ts'
import type { SettingsOutputs as SettingsSurface } from './settings/settings-outputs.ts'
import { parseJsonc } from './validation.ts'
import { hasErrors } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import type { ArtifactOperations } from './artifacts/materialize.ts'
import type { OwnedEntryOperation } from './artifacts/owned-entry.ts'
import type { SettingsMergeOperation } from './settings/settings-merge.ts'

/** One file Generate touched, for the UI's result summary. */
type GenerateChange = {
  path: string
  verb: 'written' | 'removed' | 'linked' | 'unlinked'
}

const OPERATION_VERB = {
  write: 'written',
  remove: 'removed',
  link: 'linked',
  unlink: 'unlinked',
} as const

/** Flattens the apply outcomes into the files that actually changed on disk. */
function collectChanges(applied: ApplyResult): GenerateChange[] {
  const changes: GenerateChange[] = []
  const outcomeGroups = [
    applied.mcpOutcomes,
    applied.harnessOutcomes,
    applied.skillOutcomes,
    applied.customAgentOutcomes,
    applied.harnessFileOutcomes,
  ]

  for (const outcomes of outcomeGroups) {
    for (const outcome of outcomes) {
      if (outcome.result === 'applied') {
        changes.push({
          path: outcome.rootRelativePath,
          verb: OPERATION_VERB[outcome.operation],
        })
      }
    }
  }

  // Owned-entry operations (opencode, Gemini) change their containing file in
  // one grouped splice: report the FILE as written once, matching the flat
  // per-path vocabulary of this summary (per-entry detail lives in the report).
  // A co-hosted file carries TWO applied outcomes for ONE physical file (an MCP
  // op and a settings op), so dedupe by path — the single grouped write must not
  // show up as two "written" rows.
  const writtenOwnedFiles = new Set<string>()
  for (const outcome of applied.ownedEntryOutcomes) {
    if (
      outcome.fileResult === 'applied' &&
      !writtenOwnedFiles.has(outcome.rootRelativePath)
    ) {
      writtenOwnedFiles.add(outcome.rootRelativePath)
      changes.push({ path: outcome.rootRelativePath, verb: 'written' })
    }
  }

  if (applied.agentsOutcome === 'updated') {
    changes.push({ path: 'AGENTS.md', verb: 'written' })
  }

  return changes
}

/**
 * The single place that marshals a parsed agentplan config into the typed inputs
 * every surface generator consumes. Both the CLI and the dashboard route through
 * here, so there is exactly one reader of `sources.skills`,
 * `sources.customAgents`, `extends`, `skills`, and the prior lock state. Returns
 * null when there is no config; the generators never touch the filesystem for
 * config themselves.
 */
type SurfaceInputs = {
  rootDir: string
  config: UserConfig
  /** The `extends` bases, loaded once for every surface. */
  inherited: InheritedConfig
  skillOptions: SkillGeneratorOptions
  customAgentsSources: string[] | undefined
  previousArtifacts: OwnedArtifact[]
}

/**
 * Reads + validates the user config file. The fallback for direct callers
 * (the skills-only fast path) that do not thread a shared snapshot; the full
 * generate path reads once in `generateWorkspace` and passes the parsed config
 * in instead. Returns null when the file is absent and throws a
 * `UserFacingError` for an unreadable file, malformed JSONC or an invalid shape, so read-only
 * callers can degrade on one error type.
 */
function readUserConfigForSurfaces(resolvedPath: string): UserConfig | null {
  if (!fs.existsSync(resolvedPath)) return null
  let text: string
  let raw: unknown

  try {
    text = fs.readFileSync(resolvedPath, 'utf8')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)

    throw new UserFacingError(
      `cannot read agentplan config ${resolvedPath}\n${reason}`,
    )
  }

  try {
    raw = parseJsonc<unknown>(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new UserFacingError(
      `invalid agentplan config in ${resolvedPath}\n${error.message}`,
    )
  }

  const { config, diagnostics } = parseUserConfig(raw)

  if (config === null) {
    const summary = diagnostics.map((d) => d.summary).join('\n')

    throw new UserFacingError(
      `invalid agentplan config in ${resolvedPath}\n${summary}`,
    )
  }

  return config
}

/**
 * Marshals surface inputs from a config. When `config` is provided it is used
 * verbatim (the shared single-read snapshot from `generateWorkspace`); when
 * omitted, the file is read here. `previousArtifacts`, when provided, are the
 * prior ownership records `generate` already planned against; when omitted,
 * the records of a current sibling lock are read here.
 */
function buildSurfaceInputs(
  configPath: string,
  overrides?: {
    dryRun?: boolean
    config?: UserConfig
    inherited?: InheritedConfig
    previousArtifacts?: OwnedArtifact[]
  },
): SurfaceInputs | null {
  const resolved = path.resolve(configPath)
  const config =
    overrides?.config ?? readUserConfigForSurfaces(resolved) ?? undefined

  if (!config) return null
  const rootDir = path.dirname(resolved)
  const inherited =
    overrides?.inherited ?? readInheritedConfig(rootDir, config.extends)
  const previousArtifacts =
    overrides?.previousArtifacts ?? readLockOwnedArtifacts(resolved)

  return {
    rootDir,
    config,
    inherited,
    skillOptions: {
      rootDir,
      sources: config.sources?.skills,
      skills: config.skills ?? {},
      inherited: inherited.layer,
      previousArtifacts,
      dryRun: overrides?.dryRun,
    },
    customAgentsSources: config.sources?.customAgents,
    previousArtifacts,
  }
}

/**
 * Rejects incomplete inheritance, a `harnesses` or `mcp` section that does not
 * resolve, and unsafe sources, before any mutation plan.
 */
function validateGenerationInputs(
  configPath: string,
  config: UserConfig,
  inherited: InheritedConfig,
): Diagnostic[] {
  const rootDir = path.dirname(configPath)
  const diagnostics: Diagnostic[] = [...inherited.diagnostics]

  if (hasErrors(diagnostics)) return diagnostics

  diagnostics.push(
    ...resolvedConfigDiagnostics(configPath, config, inherited.layer),
  )
  if (hasErrors(diagnostics)) return diagnostics

  diagnostics.push(
    ...guardMaterializableSources(rootDir, config, inherited.layer),
  )

  return diagnostics
}

/**
 * Builds the skill surface result from surface inputs, or null when there is no
 * config. The full generate path passes inputs it already built (one shared
 * read); the skills-only fast path passes a configPath and lets this read.
 * Shared by both so they resolve skills identically.
 */
function buildSkillOutputs(
  source: string | SurfaceInputs,
  overrides?: { dryRun?: boolean; previousArtifacts?: OwnedArtifact[] },
): SkillGenerateResult | null {
  const inputs =
    typeof source === 'string' ? buildSurfaceInputs(source, overrides) : source

  if (!inputs) return null
  return generateSkills(inputs.skillOptions)
}

/**
 * Builds the custom-agents surface result from the shared surface inputs plus
 * the generate result (resolved enabled harnesses). The same detection that gates
 * MCP and harness bridges gates the per-harness agent files, so the two cannot
 * disagree. Does NOT abort on an error diagnostic; the caller decides, after
 * emitting every diagnostic, so the CLI and dashboard share one abort point.
 */
function buildCustomAgentsResult(
  inputs: SurfaceInputs,
  result: GenerateResult,
): CustomAgentsResult {
  return generateCustomAgents({
    rootDir: inputs.rootDir,
    sources: inputs.customAgentsSources,
    inherited: inputs.inherited.layer,
    enabledHarnesses: result.enabledHarnesses,
    previousArtifacts: inputs.previousArtifacts,
  })
}

/**
 * Renders a surface's error diagnostics into one message, headed by the
 * surface name, eg. "settings generation failed".
 */
function formatSurfaceErrors(name: string, diagnostics: Diagnostic[]): string {
  const lines = diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => (d.detail ? `${d.summary}\n  ${d.detail}` : d.summary))

  return [`${name} generation failed`, ...lines].join('\n')
}

/** Renders one non-error custom-agent diagnostic into a single warning line. */
function formatCustomAgentNotice(diagnostic: Diagnostic): string {
  return diagnostic.detail
    ? `${diagnostic.summary}: ${diagnostic.detail}`
    : diagnostic.summary
}

/**
 * What the dry run planned for every surface besides MCP and the harness (whose
 * plan lives on the GenerateResult). Dry runs touch nothing, so the report
 * shows the planned operations instead of executed outcomes.
 */
type GenerateDryRunPlans = {
  skillOperations: ArtifactOperations
  customAgentOperations: ArtifactOperations
  harnessFileOperations: ArtifactOperations
  /**
   * The settings surface's planned per-key owned-entry operations. Threaded here
   * (unlike the MCP operations, which ride the GenerateResult's surfacePlans) so
   * the dry-run report can show a planned settings write under "Settings keys:".
   * Empty when no `sources.settings` are configured.
   */
  settingsOperations: OwnedEntryOperation[]
  /**
   * The settings surface's planned array-element merge operations,
   * threaded here for the same reason as `settingsOperations`, so the dry-run
   * report shows a planned array-containing settings key under "Settings keys:".
   * Empty when no owned key contains an array.
   */
  settingsMergeOperations: SettingsMergeOperation[]
}

const emptyArtifactOperations: ArtifactOperations = {
  ensureDirs: [],
  writes: [],
  removals: [],
  linkWrites: [],
  linkRemovals: [],
}

/**
 * Everything a frontend needs to report a full generate run, computed once by
 * the engine so the CLI and the dashboard read the SAME facts. `applied` holds
 * the executor outcomes on a real run; `dryRunPlans` holds the planned
 * operations on a dry run; exactly one is present, matching `result.dryRun`.
 * The diagnostics are carried (not printed) so the CLI emits them in its own
 * format and the dashboard can surface them too.
 */
type GenerateReportData = {
  result: GenerateResult
  diagnostics: Diagnostic[]
  applied: ApplyResult | null
  dryRunPlans: GenerateDryRunPlans | null
  /** Files that changed on disk, the dashboard's flat summary. Empty on a dry run. */
  changes: GenerateChange[]
  /** Non-error custom-agent diagnostics (capability skips), one line each. */
  notices: string[]
  /**
   * Updates Agentplan planned and could not make, one line each: an
   * instruction file or skill it owns changed or could not be proven. A
   * non-empty list makes the run incomplete, so the CLI exits 1 and the
   * dashboard shows each line as a warning.
   */
  blockedUpdates: string[]
}

/**
 * A successful generate carries the full report data; a failed generate carries
 * the diagnostics gathered up to the failure plus the error message, so the CLI
 * can emit those diagnostics and then exit nonzero exactly as before. The
 * dashboard reads `ok`/`error`/`changes`/`notices`; the CLI additionally reads
 * `report` to format its per-surface output.
 */
type GenerateWorkspaceResult =
  | {
      ok: true
      report: GenerateReportData
      changes: GenerateChange[]
      notices: string[]
    }
  | { ok: false; error: string; diagnostics: Diagnostic[] }

type GenerateWorkspaceOptions = {
  configPath: string
  dryRun?: boolean
}

/**
 * Runs the full `agentplan generate`: instruction, MCP, harness, skill, and
 * custom-agent surfaces, then applies them (or, with `dryRun`, plans them
 * without writing). The single full-generate engine entry: both the CLI
 * `generate` command and the dashboard "Generate" button call this, so they
 * assemble the same surfaces through the same code and compute "what changed"
 * one way.
 *
 * A custom-agent ERROR aborts before any write, mirroring how an MCP config
 * error aborts (UserFacingError from generate()): writing an agent the safety
 * model rejected (unknown frontmatter field, reader capability conflict) would
 * put a more-capable-than-declared file on disk, so the run finishes nonzero
 * with NOTHING applied. Non-error diagnostics (a `custom-agent-capability-dropped`
 * warning, where a harness cannot express a field the agent sets and the pair is
 * dropped) do NOT abort: they are carried out as `notices`.
 *
 * Returns a UserFacingError message rather than throwing it, so a frontend can
 * surface it; programmer errors still throw.
 */
function generateWorkspace({
  configPath,
  dryRun = false,
}: GenerateWorkspaceOptions): GenerateWorkspaceResult {
  let planned: PlannedGenerate | GenerateFailure

  try {
    planned = planGenerate(path.resolve(configPath), dryRun)
  } catch (error) {
    if (error instanceof UserFacingError) {
      return { ok: false, error: error.message, diagnostics: [] }
    }

    throw error
  }

  if (!planned.ok) return planned

  const { result, surfaces, diagnostics } = planned
  const notices = (surfaces.customAgents?.diagnostics ?? [])
    .filter((d) => d.severity !== 'error')
    .map(formatCustomAgentNotice)

  if (result.dryRun) {
    const report: GenerateReportData = {
      result,
      diagnostics,
      applied: null,
      dryRunPlans: {
        skillOperations:
          surfaces.skills?.runtime.operations ?? emptyArtifactOperations,
        customAgentOperations:
          surfaces.customAgents?.operations ?? emptyArtifactOperations,
        harnessFileOperations:
          surfaces.harnessFiles?.operations ?? emptyArtifactOperations,
        settingsOperations: surfaces.settings?.operations ?? [],
        settingsMergeOperations: surfaces.settings?.mergeOperations ?? [],
      },
      changes: [],
      notices,
      blockedUpdates: blockedUpdates(diagnostics, result, null),
    }

    return { ok: true, report, changes: [], notices }
  }

  const applied = applyGenerateOutputs({
    configPath: path.resolve(configPath),
    result,
    skillOutputs: surfaces.skills,
    customAgentsOutputs: surfaces.customAgents,
    harnessFilesOutputs: surfaces.harnessFiles,
    settingsOutputs: surfaces.settings,
  })
  const appliedDiagnostics = [...diagnostics, ...applied.diagnostics]
  const changes = collectChanges(applied)
  const report: GenerateReportData = {
    result,
    diagnostics: appliedDiagnostics,
    applied,
    dryRunPlans: null,
    changes,
    notices,
    blockedUpdates: blockedUpdates(appliedDiagnostics, result, applied),
  }

  return { ok: true, report, changes, notices }
}

/** A generate run that stopped before any write, with the diagnostics so far. */
type GenerateFailure = { ok: false; error: string; diagnostics: Diagnostic[] }

/**
 * Every surface of one generate run, planned and checked, ready to apply. A
 * surface is null when the run has no config for it.
 */
type PlannedGenerate = {
  ok: true
  result: GenerateResult
  surfaces: {
    skills: SkillGenerateResult | null
    customAgents: CustomAgentsResult | null
    harnessFiles: HarnessFilesSurface | null
    settings: SettingsSurface | null
  }
  diagnostics: Diagnostic[]
}

/**
 * Plans every surface of a generate run without writing. The config and its
 * `extends` bases are read once, checked, and handed to every surface, so all
 * of them plan from the same bytes and the same prior ownership. Fails before
 * any surface is planned when the config is unsafe, and after planning when a
 * surface reports an error, so nothing is written either way. Throws a
 * UserFacingError for a config that cannot be read or generated.
 */
function planGenerate(
  configPath: string,
  dryRun: boolean,
): PlannedGenerate | GenerateFailure {
  const userConfig = readUserConfigForSurfaces(configPath)
  const inherited = userConfig
    ? readInheritedConfig(path.dirname(configPath), userConfig.extends)
    : null

  // A configured source must never overlap a materialized output, or agentplan
  // would read and write the same location. Checked before any surface scans a
  // source or plans a write.
  if (userConfig && inherited) {
    const inputDiagnostics = validateGenerationInputs(
      configPath,
      userConfig,
      inherited,
    )

    if (hasErrors(inputDiagnostics)) {
      return {
        ok: false,
        error: inputDiagnostics.map((d) => d.summary).join('\n'),
        diagnostics: inputDiagnostics,
      }
    }
  }

  const result = generate({
    configPath,
    dryRun,
    userConfigSnapshot:
      userConfig && inherited
        ? { exists: true, config: userConfig, inherited }
        : { exists: false },
  })
  // Every surface plans against the prior ownership generate read from the
  // lock and gates on the harness set generate resolved.
  const inputs =
    userConfig && inherited
      ? buildSurfaceInputs(configPath, {
          dryRun,
          config: userConfig,
          inherited,
          previousArtifacts: result.previousArtifacts,
        })
      : null
  const skills = buildSkillOutputs(inputs ?? configPath, {
    dryRun,
    previousArtifacts: result.previousArtifacts,
  })
  const customAgents = inputs ? buildCustomAgentsResult(inputs, result) : null
  const harnessFiles = inputs
    ? buildHarnessFilesOutputs({
        rootDir: inputs.rootDir,
        userConfig: inputs.config,
        inherited: inputs.inherited.layer,
        previousArtifacts: inputs.previousArtifacts,
        enabledHarnesses: result.enabledHarnesses,
      })
    : null
  const settings = inputs
    ? buildSettingsOutputs({
        rootDir: inputs.rootDir,
        userConfig: inputs.config,
        inherited: inputs.inherited.layer,
        enabledHarnesses: result.enabledHarnesses,
        previousArtifacts: inputs.previousArtifacts,
      })
    : null
  const diagnostics = [
    ...result.diagnostics,
    ...(skills?.diagnostics ?? []),
    ...(customAgents?.diagnostics ?? []),
    ...(harnessFiles?.diagnostics ?? []),
    ...(settings?.diagnostics ?? []),
  ]

  // A surface error stops the run after every diagnostic is gathered, so the
  // caller can show the cause, and before any write. Checked in this order so
  // the first failing surface names the error.
  const failedSurface = [
    { name: 'custom-agent', surface: customAgents },
    { name: 'harness-file', surface: harnessFiles },
    { name: 'settings', surface: settings },
  ].find(({ surface }) => surface && hasErrors(surface.diagnostics))

  if (failedSurface?.surface) {
    return {
      ok: false,
      error: formatSurfaceErrors(
        failedSurface.name,
        failedSurface.surface.diagnostics,
      ),
      diagnostics,
    }
  }

  return {
    ok: true,
    result,
    surfaces: { skills, customAgents, harnessFiles, settings },
    diagnostics,
  }
}

/**
 * Diagnostic codes for an update that Agentplan planned and could not make,
 * because a file it owned changed or could not be proven.
 */
const BLOCKED_UPDATE_CODES = new Set([
  'skills-runtime-preserved',
  'bridge-preserve-drifted',
])

/**
 * Lists the updates this run could not make. Planning reports most of them
 * as diagnostics; an instruction write the executor declined during the run,
 * for example because the file changed after planning, is added by path.
 */
function blockedUpdates(
  diagnostics: Diagnostic[],
  result: GenerateResult | null,
  applied: ApplyResult | null,
): string[] {
  const blocked = diagnostics.filter((diagnostic) =>
    BLOCKED_UPDATE_CODES.has(diagnostic.code),
  )
  const lines = blocked.map((diagnostic) => diagnostic.summary)
  if (!result || !applied) return lines

  const reportedPaths = new Set(blocked.map((diagnostic) => diagnostic.source))
  const instructionPaths = new Set(
    result.instructionOwnership.desired.map((entry) => entry.path),
  )
  const canonicalOutcome =
    applied.agentsOutcome === 'preserved' ? ['AGENTS.md'] : []
  const declinedPaths = applied.harnessOutcomes
    .filter(
      (outcome) =>
        outcome.operation === 'write' &&
        outcome.result === 'declined' &&
        instructionPaths.has(outcome.rootRelativePath),
    )
    .map((outcome) => outcome.rootRelativePath)

  for (const declinedPath of [...canonicalOutcome, ...declinedPaths]) {
    if (reportedPaths.has(declinedPath)) continue
    lines.push(
      `Preserving existing ${declinedPath} because it changed during generation`,
    )
  }

  return lines
}

/**
 * Regenerates only the skill surface (runtime symlinks, skill lock records, schema),
 * leaving AGENTS.md, MCP files, and harness bridges untouched. Toggling a skill
 * preference or a skill source cannot change any of those, so a full generate
 * would only churn files and slow the round-trip. Returns the same `ok`/`error`
 * shape the dashboard reads.
 */
function generateSkillsWorkspace({
  configPath,
  dryRun = false,
}: {
  configPath: string
  dryRun?: boolean
}):
  | { ok: true; diagnostics: Diagnostic[]; blockedUpdates: string[] }
  | { ok: false; error: string; diagnostics: Diagnostic[] } {
  const resolved = path.resolve(configPath)
  const diagnostics: Diagnostic[] = []

  try {
    const config = readUserConfigForSurfaces(resolved)

    if (!config) {
      return {
        ok: false,
        error: `Config not found: ${configPath}`,
        diagnostics,
      }
    }

    const inherited = readInheritedConfig(
      path.dirname(resolved),
      config.extends,
    )

    diagnostics.push(...validateGenerationInputs(resolved, config, inherited))

    if (hasErrors(diagnostics)) {
      return {
        ok: false,
        error: diagnostics.map((diagnostic) => diagnostic.summary).join('\n'),
        diagnostics,
      }
    }

    const inputs = buildSurfaceInputs(resolved, { config, inherited, dryRun })
    const skillOutputs = inputs ? buildSkillOutputs(inputs) : null

    diagnostics.push(...(skillOutputs?.diagnostics ?? []))
    if (skillOutputs) applySkillOutputs(resolved, skillOutputs)
    // applySkillOutputs writes in place without reporting per-file outcomes;
    // config-edit mutations do not surface a change summary. The skills-only
    // path touches no custom agents, so there are never custom-agent notices.
    return {
      ok: true,
      diagnostics,
      blockedUpdates: blockedUpdates(diagnostics, null, null),
    }
  } catch (error) {
    // buildSurfaceInputs can throw the generic config UserFacingError, and
    // generateSkills throws the skills one; the fast path must report both as
    // a handled failure so config-edit returns runtimeStale instead of a 500.
    if (error instanceof UserFacingError) {
      return { ok: false, error: error.message, diagnostics }
    }

    throw error
  }
}

/**
 * The read side of the shared skill compute: recomputes the resolved skill
 * inventory purely from config + on-disk sources, with NO filesystem writes and
 * NO runtime materialization. `list` and `doctor` read this. The lock persists
 * no skills snapshot, so this recompute is the only per-skill authority, and its
 * facts and counts always match what `generate` would decide.
 *
 * The three outcomes are distinct so callers never conflate them:
 * - `no-config`: the config file is absent (`list` returns null; nothing to show).
 * - `invalid-config`: the config is present but cannot be resolved — either its
 *   SHAPE is malformed (`buildSurfaceInputs` threw the workspace
 *   `UserFacingError`) or a valid-shape config fails resolution on a bad
 *   preference or an unresolvable `file:` pin (`computeResolvedSkillsAndSchema`
 *   threw the skills `UserFacingError`). Read-only callers (`list`, `doctor`)
 *   degrade gracefully instead of crashing; the underlying error itself is
 *   surfaced by the dedicated config validators.
 * - `computed`: the config is present; `skills` holds the resolved inventory
 *   (possibly empty when the config discovers no sources — a valid state, not an error).
 *   `skillsProperty` is the canonical `properties.skills` the schema doctor
 *   compares the on-disk `agentplan.schema.json` against — the exact object
 *   `generate` would write, so schema-autocomplete drift is judged against the
 *   generator's own output rather than a re-derived key set.
 */
type ComputeResolvedSkillsResult =
  | { kind: 'no-config' }
  | {
      kind: 'invalid-config'
      message: string
      // `config-shape`: a shape-invalid config, found while reading it.
      // Doctor already reports these via validateUserSkills, so it skips them.
      // `skills-config`: a resolvable-shape config with a bad skills preference
      // such as an unresolvable `file:` pin, found while resolving skills. Only
      // compute/generate surfaces it, so doctor must emit it or it stays silent.
      reason: 'config-shape' | 'skills-config'
    }
  | {
      kind: 'computed'
      skills: SkillLockEntry[]
      shadowed: ShadowedSkill[]
      skillsProperty: Record<string, unknown>
      runtimeDiagnostics: Diagnostic[]
    }

function computeResolvedSkillsWorkspace({
  configPath,
}: {
  configPath: string
}): ComputeResolvedSkillsResult {
  // Read-only callers must not crash on user input, so a UserFacingError from
  // either step becomes `invalid-config`, and the step that threw decides the
  // reason. Anything else is a real bug and rethrows.
  let inputs: SurfaceInputs | null

  try {
    inputs = buildSurfaceInputs(path.resolve(configPath))
  } catch (error) {
    if (!(error instanceof UserFacingError)) throw error

    return {
      kind: 'invalid-config',
      message: error.message,
      reason: 'config-shape',
    }
  }

  if (!inputs) return { kind: 'no-config' }

  try {
    // ONE resolveSkills pass backs both the resolved inventory and the schema
    // fragment, so the two facts a doctor/list recompute exposes cannot
    // disagree if sources change mid-run. It throws for a skills preference
    // that cannot be resolved, such as a `file:` pin to a missing folder.
    return {
      kind: 'computed',
      ...computeResolvedSkillsAndSchema(inputs.skillOptions),
    }
  } catch (error) {
    if (!(error instanceof UserFacingError)) throw error

    return {
      kind: 'invalid-config',
      message: error.message,
      reason: 'skills-config',
    }
  }
}

export {
  generateWorkspace,
  generateSkillsWorkspace,
  computeResolvedSkillsWorkspace,
  type ComputeResolvedSkillsResult,
  buildSurfaceInputs,
  buildSkillOutputs,
  buildCustomAgentsResult,
  collectChanges,
  type GenerateChange,
  type GenerateReportData,
  type GenerateDryRunPlans,
  type GenerateWorkspaceResult,
  type SurfaceInputs,
}
