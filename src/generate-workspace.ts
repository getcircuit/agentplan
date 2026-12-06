import { UserFacingError } from './user-facing-error.ts'
import fs from 'node:fs'
import path from 'node:path'

import { generate, resolvedConfigDiagnostics } from './generate.ts'
import type { GenerateResult, UserConfigSnapshot } from './generate.ts'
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
import type {
  ApplyResult,
  HarnessFilesOutputs,
  SettingsOutputs,
  SkillOutputs,
} from './apply.ts'
import { guardMaterializableSources } from './guard-materializable-sources.ts'
import { buildHarnessFilesOutputs } from './harness-files-outputs.ts'
import { buildSettingsOutputs } from './settings/settings-outputs.ts'
import { parseJsonc } from './validation.ts'
import {
  hasErrors,
  ownedEntryLocationConflictDiagnostic,
  warning,
} from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import type { ArtifactOperations } from './artifacts/materialize.ts'
import type { OwnedEntryOperation } from './artifacts/owned-entry.ts'
import {
  settingsArrayMergeDatetimeDiagnostic,
  settingsArrayMergeDeclinedDiagnostic,
} from './settings/settings-merge.ts'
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

/** Renders custom-agent error diagnostics into one UserFacingError message. */
function formatCustomAgentErrors(diagnostics: Diagnostic[]): string {
  const lines = diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => (d.detail ? `${d.summary}\n  ${d.detail}` : d.summary))

  return ['custom-agent generation failed', ...lines].join('\n')
}

/** Renders harness-file error diagnostics into one UserFacingError message. */
function formatHarnessFileErrors(diagnostics: Diagnostic[]): string {
  const lines = diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => (d.detail ? `${d.summary}\n  ${d.detail}` : d.summary))

  return ['harness-file generation failed', ...lines].join('\n')
}

/** Renders settings error diagnostics into one UserFacingError message. */
function formatSettingsErrors(diagnostics: Diagnostic[]): string {
  const lines = diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => (d.detail ? `${d.summary}\n  ${d.detail}` : d.summary))

  return ['settings generation failed', ...lines].join('\n')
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
  const resolved = path.resolve(configPath)

  // Read + validate agentplan.jsonc ONCE for the whole run, then thread that
  // single snapshot through generate and every surface builder, so all surfaces
  // are assembled from the same bytes (no read-then-edit-then-read TOCTOU).
  // Every surface also plans against the prior ownership generate read from the
  // lock, so they agree on what an older lock hands over.
  let userConfig: UserConfig | null

  try {
    userConfig = readUserConfigForSurfaces(resolved)
  } catch (error) {
    if (error instanceof UserFacingError) {
      return { ok: false, error: error.message, diagnostics: [] }
    }

    throw error
  }

  // Safety gate (runs before any scan, plan, or materialize step, for every
  // surface): a configured SOURCE must never overlap a MATERIALIZED OUTPUT
  // path, or agentplan would read AND write the same location. Reads the same
  // merged config (user + one-level extends) the surface generators do, so it
  // can reject a dangerous config before generate(), the skill generator, or
  // the custom-agents generator ever scan a source or plan a write.
  const inherited = userConfig
    ? readInheritedConfig(path.dirname(resolved), userConfig.extends)
    : null

  if (userConfig && inherited) {
    const overlapDiagnostics = validateGenerationInputs(
      resolved,
      userConfig,
      inherited,
    )

    if (hasErrors(overlapDiagnostics)) {
      return {
        ok: false,
        error: overlapDiagnostics.map((d) => d.summary).join('\n'),
        diagnostics: overlapDiagnostics,
      }
    }
  }

  const snapshot: UserConfigSnapshot =
    userConfig && inherited
      ? { exists: true, config: userConfig, inherited }
      : { exists: false }

  let result: GenerateResult

  try {
    result = generate({
      configPath: resolved,
      dryRun,
      userConfigSnapshot: snapshot,
    })
  } catch (error) {
    if (error instanceof UserFacingError) {
      return { ok: false, error: error.message, diagnostics: [] }
    }

    throw error
  }

  const { previousArtifacts } = result
  const surfaceInputs = userConfig
    ? buildSurfaceInputs(resolved, {
        dryRun,
        config: userConfig,
        inherited: inherited ?? undefined,
        previousArtifacts,
      })
    : null
  let skillResult: SkillGenerateResult | null

  try {
    skillResult = buildSkillOutputs(surfaceInputs ?? resolved, {
      dryRun,
      previousArtifacts,
    })
  } catch (error) {
    // A skill UserFacingError aborts before any diagnostic is emitted and
    // before any write, exactly as the CLI did when it caught this inline: the
    // run finishes nonzero with only the error block, nothing on disk.
    if (error instanceof UserFacingError) {
      return { ok: false, error: error.message, diagnostics: [] }
    }

    throw error
  }

  const customAgentsResult = surfaceInputs
    ? buildCustomAgentsResult(surfaceInputs, result)
    : null

  // The harness-files surface: the fold-resolved `extends` chain
  // planned into whole-file writes/removals plus the prior lock's native records.
  // Built here beside custom agents, using the same shared surface inputs, so its
  // errors abort before any write exactly as a custom-agent error does. Gated on
  // the SAME resolved harness set every other surface uses (result.enabledHarnesses):
  // a `to` under a disabled harness's root is not materialized and any prior one
  // is cleaned up, like every whole-file surface.
  const harnessFilesSurface =
    surfaceInputs && userConfig
      ? buildHarnessFilesOutputs({
          rootDir: surfaceInputs.rootDir,
          userConfig,
          inherited: surfaceInputs.inherited.layer,
          previousArtifacts: surfaceInputs.previousArtifacts,
          enabledHarnesses: result.enabledHarnesses,
        })
      : null

  // The settings surface: the `(to, key)` fold planned into per-key
  // owned-entry operations. Gated on the SAME resolved harness set generate
  // computed (result.enabledHarnesses), and reading the same prior lock artifacts,
  // so its errors abort before any write exactly as a harness-file error does.
  const settingsSurface =
    surfaceInputs && userConfig
      ? buildSettingsOutputs({
          rootDir: surfaceInputs.rootDir,
          userConfig,
          inherited: surfaceInputs.inherited.layer,
          enabledHarnesses: result.enabledHarnesses,
          previousArtifacts: surfaceInputs.previousArtifacts,
        })
      : null

  const diagnostics = [
    ...result.diagnostics,
    ...(skillResult?.diagnostics ?? []),
    ...(customAgentsResult?.diagnostics ?? []),
    ...(harnessFilesSurface?.diagnostics ?? []),
    ...(settingsSurface?.diagnostics ?? []),
  ]

  // A custom-agent error aborts after every diagnostic is gathered (so the
  // caller emits the cause) but before any write, leaving nothing on disk.
  if (customAgentsResult && hasErrors(customAgentsResult.diagnostics)) {
    return {
      ok: false,
      error: formatCustomAgentErrors(customAgentsResult.diagnostics),
      diagnostics,
    }
  }

  // A harness-file config error (a reserved/unattributed `to`, a missing literal
  // source, a binary source, an expansion collision, a bad entry shape) aborts
  // before any write, mirroring the source↔output guard and the custom-agent
  // abort: nothing lands on disk on a rejected native config.
  if (harnessFilesSurface && hasErrors(harnessFilesSurface.diagnostics)) {
    return {
      ok: false,
      error: formatHarnessFileErrors(harnessFilesSurface.diagnostics),
      diagnostics,
    }
  }

  // A settings config error (a reserved/unattributed `to`, a missing/unreadable
  // fragment, a missing key, a non-scalar value, a same-layer duplicate, or a
  // two-spelling target collision) aborts before any write, exactly like the
  // harness-file abort: nothing lands on disk on a rejected settings config.
  if (settingsSurface && hasErrors(settingsSurface.diagnostics)) {
    return {
      ok: false,
      error: formatSettingsErrors(settingsSurface.diagnostics),
      diagnostics,
    }
  }

  const notices = customAgentsResult
    ? customAgentsResult.diagnostics
        .filter((d) => d.severity !== 'error')
        .map(formatCustomAgentNotice)
    : []

  if (result.dryRun) {
    const report: GenerateReportData = {
      result,
      diagnostics,
      applied: null,
      dryRunPlans: {
        skillOperations:
          skillResult?.runtime.operations ?? emptyArtifactOperations,
        customAgentOperations:
          customAgentsResult?.operations ?? emptyArtifactOperations,
        harnessFileOperations:
          harnessFilesSurface?.operations ?? emptyArtifactOperations,
        settingsOperations: settingsSurface?.operations ?? [],
        settingsMergeOperations: settingsSurface?.mergeOperations ?? [],
      },
      changes: [],
      notices,
      blockedUpdates: blockedUpdates(diagnostics, result, null),
    }

    return { ok: true, report, changes: [], notices }
  }

  const skillOutputs: SkillOutputs | null = skillResult
  const harnessFilesOutputs: HarnessFilesOutputs | null = harnessFilesSurface
    ? {
        operations: harnessFilesSurface.operations,
        desired: harnessFilesSurface.desired,
        prior: harnessFilesSurface.prior,
      }
    : null
  const settingsOutputs: SettingsOutputs | null = settingsSurface
    ? {
        operations: settingsSurface.operations,
        mergeOperations: settingsSurface.mergeOperations,
        datetimeRetentions: settingsSurface.datetimeRetentions,
      }
    : null
  const applied = applyGenerateOutputs({
    configPath: resolved,
    result,
    skillOutputs,
    customAgentsOutputs: customAgentsResult
      ? {
          operations: customAgentsResult.operations,
          ledger: customAgentsResult.ledger,
        }
      : null,
    harnessFilesOutputs,
    settingsOutputs,
  })

  // The settings owned-entry executor runs inside apply, so its diagnostics are
  // known only afterward. Merge them into the same diagnostics list every other
  // surface fed, so the CLI emits them through the one diagnostic channel.
  const appliedDiagnostics = [
    ...diagnostics,
    ...applied.ownedEntryOutcomes
      .filter(
        (outcome) =>
          outcome.surfaceId === 'mcp' && outcome.fileResult === 'declined',
      )
      .map(({ rootRelativePath }) =>
        warning(
          'mcp-owned-entry-write-declined',
          `Could not safely update MCP entries in ${rootRelativePath}`,
          {
            source: rootRelativePath,
            detail:
              'agentplan kept the file and any existing ownership proofs. Check that the file is readable and its MCP server container is an object, then run generate again.',
          },
        ),
      ),
    ...applied.ownedEntryOutcomes.flatMap((outcome) =>
      outcome.entries
        .filter((entry) => entry.reason === 'location-conflict')
        .map((entry) =>
          ownedEntryLocationConflictDiagnostic(
            outcome.rootRelativePath,
            entry.name,
          ),
        ),
    ),
    ...applied.settingsDeclinedDiagnostics,
    // One non-fatal warning per array element left to the user.
    ...applied.settingsArrayMergeDeclined.map((declined) =>
      settingsArrayMergeDeclinedDiagnostic(declined.rootRelativePath, declined),
    ),
    // One non-fatal warning per owned key left untouched because
    // rewriting it would re-serialize a TOML datetime (fail-closed).
    ...applied.settingsArrayMergeDatetimeDeclined.map((declined) =>
      settingsArrayMergeDatetimeDiagnostic(
        declined.rootRelativePath,
        declined.key,
      ),
    ),
  ]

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
