#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'

import { normalizedRelativePath, resolveUserPath } from '../paths.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { hasErrors, warning as diagWarning } from '../diagnostics.ts'
import { loadInheritedConfig } from '../declared-config.ts'
import type { Diagnostic } from '../diagnostics.ts'
import {
  emptySkillRuntimePlan,
  planSkillRuntimeArtifacts,
} from './runtime-artifacts.ts'
import type { SkillRuntimePlan } from './runtime-artifacts.ts'
import {
  bestPolicyMatch,
  classifyPreferenceKey,
  implicitSourcePathsFromFilePreferences,
  listSkillDirectories,
  mergeSkillPreferences,
  mergeSources,
  normalizeSources,
  parseSkillFile,
  pathGlobKeyUnder,
  preferenceValueToBoolean,
  publicNameForFolderScopedSkill,
  resolveSourcePath,
  runtimeDirectoryName,
  scopeOfScopedSource,
  skillFrontmatterProblems,
} from './skill-helpers.ts'
import type {
  SkillFrontmatterProblem,
  ResolvedSources,
  SkillContext,
  SkillFrontmatter,
  SkillIdentity,
  SkillSources,
  SourceExposure,
} from './skill-helpers.ts'
import {
  checkSkillPreferences,
  firstGenerationProblem,
  skillPreferenceProblemMessage,
} from './skill-preferences.ts'
import type {
  FilePreference,
  SkillPreferenceValue,
} from './skill-preferences.ts'
import userConfigJsonSchema from '../user-config.schema.json' with { type: 'json' }
import { isRecord } from '../validation.ts'
import { generatedProxySkillFile } from './runtime-skill-state.ts'
import {
  reservedInstructionFileDiagnostics,
  reservedInstructionFilesInPackage,
} from './reserved-files.ts'

/** Options for the skill generation pipeline. */
type GeneratorOptions = {
  /** Workspace root directory for resolving relative paths. */
  rootDir: string
  /** Skill source roots to discover from. */
  sources?: SkillSources
  /**
   * Skill enablement preferences, as declared. The config read guarantees an
   * object; each key and value is checked before use.
   */
  skills: unknown
  /** Base config paths to resolve (extends chain). */
  extends?: string | string[]
  /**
   * Previous ownership ledger entries from the lock's artifacts section. This
   * is the sole source of truth for discovering and reconciling stale runtime
   * artifacts: skill entries land here as `skill:`-prefixed ledger records.
   */
  previousArtifacts?: OwnedArtifact[]
  dryRun?: boolean
}

type ResolvedPolicy = {
  sources: ResolvedSources
  skills: Record<string, SkillPreferenceValue>
}

/**
 * Skill-management policy resolved from the root config and any extended bases.
 */
type WorkspacePolicy = {
  sources?: SkillSources
  skills?: Record<string, SkillState>
}

/**
 * Preference that pins a skill to one exact package path (implies enabled).
 * The value points to the directory containing the skill package (with SKILL.md).
 * Agentplan discovers the skill from that path automatically — no separate
 * `sources` entry is needed. The path must resolve to exactly one package.
 *
 * Example: `"file:shared/skills/project-reference/dist/project-reference"`
 */

type SkillState = SkillPreferenceValue

/** Raw discovered source package before SKILL.md frontmatter has been resolved. */
type DiscoveredSkill = {
  exposure: SourceExposure
  /** The skill folder from the project root, POSIX: the skill's identity. */
  skillPath: string
  sourceRootPath: string
  resolvedSourcePath: string
  /** The absolute skill folder. */
  sourcePath: string
  /** The folder a scoped skill applies to; null for a global skill. */
  scope: string | null
}

/** Discovered skill after public naming, description, and skillsets are known. */
type SkillEntry = DiscoveredSkill & {
  body: string
  description: string
  note: string | null
  publicName: string
  skillsets: string[]
  sourceSkillName: string
}

/** Final lock/materialization entry after config policy applies. */
type ResolvedSkillEntry = SkillEntry & {
  enabled: boolean
  matchedBy: string | null
}

/** Generation result returned to tests and the CLI wrapper. */
/** One resolved skill as `skills list` and the lock's skill records report it. */
type SkillLockEntry = {
  name: string
  /** The skill folder from the project root, POSIX: the skill's identity. */
  sourcePath: string
  enabled: boolean
  materialization: 'copied' | 'proxied'
  /** The folder a proxied skill applies to, which prefixes its name. */
  scope?: string
  matchedBy?: string
  skillsets?: string[]
  note?: string
}

/**
 * A skill copy skipped because an earlier or preferred copy has the same
 * public name. It is never materialized and has no runtime record.
 */
type ShadowedSkill = {
  name: string
  /** The skipped copy's folder from the project root. */
  sourcePath: string
  status: 'shadowed'
  /** The folder of the copy that is used instead. */
  shadowedBy: string
}

/**
 * JSON Schema properties for the `skills` key in the agentplan config schema.
 * Contains each skill's name and path and the wildcards for autocomplete.
 */
type SkillSchemaData = {
  /** Schema for the `skills` preferences object. */
  skillsProperty: Record<string, unknown>
}

type GeneratorContext = SkillContext & {
  runtimeSkillsRoot: string
}

/**
 * The skills runtime root every harness's skills bridge symlinks into:
 * `<rootDir>/.agents/skills`. This is the single definition; every context
 * builder below and the source↔output overlap guard (source-output-guard.ts)
 * resolve it through this function so the materialized location can never
 * drift between them.
 */
function runtimeSkillsRoot(rootDir: string): string {
  return path.join(path.resolve(rootDir), '.agents', 'skills')
}

/** Structured output from skill generation for the CLI to write and execute. */
type GenerateResult = {
  dryRun: boolean
  /**
   * Every signal this run produces, in one channel. Severity, code, summary,
   * source, and fix all live on the item. Warnings about invalid frontmatter
   * use the same shape; the CLI renders via `emitDiagnostics`.
   */
  diagnostics: Diagnostic[]
  /** Schema data for the orchestrator to merge into agentplan.schema.json. Empty on dry run. */
  schema: SkillSchemaData | null
  /** Runtime reconciliation plans for the CLI to execute. Empty on dry run. */
  runtime: SkillRuntimePlan
}

function isFilePreference(value: unknown): value is FilePreference {
  return typeof value === 'string' && value.startsWith('file:')
}

function pathFromFilePreference(value: FilePreference): string {
  return value.slice('file:'.length)
}

/**
 * Warns when an exact path key names a skill folder pinned by a `file:`
 * preference. The exact path outranks the pin's name key, so it decides
 * whether the skill is on: "disabled" turns the pinned skill off, and
 * "enabled" repeats what the pin already does.
 */
function appendFilePreferenceSelectorWarnings(
  skills: Record<string, SkillPreferenceValue>,
  diagnostics: Diagnostic[],
): void {
  const filePreferenceNames = new Set<string>()

  for (const [key, value] of Object.entries(skills)) {
    if (isFilePreference(value)) {
      filePreferenceNames.add(key)
    }
  }

  for (const [key, value] of Object.entries(skills)) {
    if (isFilePreference(value) || classifyPreferenceKey(key) !== 'path') {
      continue
    }

    const skillNamePart = key.split('/').filter(Boolean).pop() ?? key

    if (filePreferenceNames.has(skillNamePart)) {
      diagnostics.push(
        diagWarning(
          'skill-selector-overrides-file-pin',
          `Selector \`${key}\` overlaps a skill pinned by a \`file:\` preference`,
          {
            source: key,
            detail:
              value === 'disabled'
                ? `\`${key}\` is an exact path, which outranks the \`${skillNamePart}\` pin, so it disables the skill. Remove it to let the pin enable the skill.`
                : `The \`${skillNamePart}\` pin already enables the skill, so \`${key}\` is redundant.`,
            fix: {
              kind: 'edit',
              path: 'agentplan.jsonc',
              instruction: `remove \`${key}\` from skills`,
            },
          },
        ),
      )
    }
  }
}

/** Error type for invalid skill config, ambiguous file: pins, or preference conflicts. */
class UserFacingError extends Error {}

/** The facts preference keys match a skill entry by. */
function entryIdentity(entry: SkillEntry): SkillIdentity {
  return {
    name: entry.publicName,
    sourcePath: entry.skillPath,
    skillsets: entry.skillsets,
  }
}

function allSourcePaths(sources: ResolvedSources): string[] {
  return [...new Set([...sources.global, ...sources.scoped])]
}

function sourcePriority(entry: DiscoveredSkill): number {
  if (entry.exposure === 'global') {
    return 0
  }

  return 1
}

/**
 * Discovers skills from explicit source paths declared in the manifest and
 * root config.
 */
function discoverSourceSkills({
  ctx,
  policy,
}: {
  ctx: GeneratorContext
  policy: WorkspacePolicy
}): DiscoveredSkill[] {
  const discovered: DiscoveredSkill[] = []
  const discoveredSources = new Set<string>()
  const configuredSources = normalizeSources(policy.sources)
  const sourceGroups: Array<{
    exposure: SourceExposure
    sourcePaths: string[]
  }> = [
    { exposure: 'global', sourcePaths: configuredSources.global },
    { exposure: 'scoped', sourcePaths: configuredSources.scoped },
  ]

  for (const { exposure, sourcePaths } of sourceGroups) {
    for (const sourceRootPath of sourcePaths) {
      const resolvedDirs = resolveSourcePath(ctx, sourceRootPath)

      if (resolvedDirs.length === 0) {
        continue
      }

      for (const resolvedDir of resolvedDirs) {
        const scope =
          exposure === 'scoped' ? scopeOfScopedSource(ctx, resolvedDir) : null

        for (const sourcePath of listSkillDirectories(resolvedDir)) {
          const skillPath = normalizedRelativePath(
            path.relative(ctx.rootDir, sourcePath),
          )

          if (discoveredSources.has(skillPath)) {
            continue
          }

          discoveredSources.add(skillPath)
          discovered.push({
            exposure,
            skillPath,
            sourceRootPath,
            resolvedSourcePath: normalizedRelativePath(
              path.relative(ctx.rootDir, resolvedDir),
            ),
            sourcePath,
            scope,
          })
        }
      }
    }
  }

  return discovered.sort(
    (left, right) => sourcePriority(left) - sourcePriority(right),
  )
}

/** Discovers all skill packages from explicit source paths. */
function discoverSkills({
  ctx,
  policy,
}: {
  ctx: GeneratorContext
  policy: WorkspacePolicy
}): DiscoveredSkill[] {
  return discoverSourceSkills({ ctx, policy })
}

/**
 * Reads SKILL.md frontmatter and derives the public skill name used in user
 * preferences, generated schemas, lock entries, and proxy frontmatter.
 */
function resolveSkillEntries({
  ctx,
  discovered,
  diagnostics,
}: {
  ctx: GeneratorContext
  discovered: DiscoveredSkill[]
  diagnostics: Diagnostic[]
}): SkillEntry[] {
  return discovered.flatMap((entry) => {
    const reservedFiles = reservedInstructionFilesInPackage(entry.sourcePath)

    if (reservedFiles.length > 0) {
      diagnostics.push(
        ...reservedInstructionFileDiagnostics({
          code: 'skill-reserved-instruction-file',
          packagePath: normalizedRelativePath(
            path.relative(ctx.rootDir, entry.sourcePath),
          ),
          reservedFiles,
        }),
      )
    }

    const parsed = parseSkillFile(
      fs.readFileSync(path.join(entry.sourcePath, 'SKILL.md'), 'utf8'),
    )

    const source = entry.skillPath
    const issues = generationSkillIssues(parsed)

    if (issues.length > 0) {
      const skillMdPath = normalizedRelativePath(
        path.relative(ctx.rootDir, path.join(entry.sourcePath, 'SKILL.md')),
      )

      diagnostics.push(
        diagWarning(
          'skill-invalid-frontmatter',
          `Skipping invalid skill \`${source}\``,
          {
            source,
            detail: issues.join('; '),
            fix: {
              kind: 'edit',
              path: skillMdPath,
              instruction:
                'fix frontmatter then rerun agentplan skills generate',
            },
          },
        ),
      )

      return []
    }

    const sourceSkillName = parsed.name || path.basename(entry.sourcePath)
    const publicName =
      entry.scope === null
        ? sourceSkillName
        : publicNameForFolderScopedSkill(entry.scope, sourceSkillName)

    return [
      {
        ...entry,
        publicName,
        sourceSkillName,
        description: parsed.description || 'Skill package.',
        body: parsed.body,
        skillsets: parsed.skillsets,
        note: null,
      },
    ]
  })
}

/** The generation wording for each reason a SKILL.md cannot be generated. */
const generationSkillIssueText: Record<SkillFrontmatterProblem, string> = {
  'missing-name': 'missing frontmatter name',
  'invalid-name': 'frontmatter name is not a valid skill name',
  'missing-description': 'missing frontmatter description',
  'missing-body': 'missing body instructions',
}

/** Returns source SKILL.md issues that make a package unsafe to generate. */
function generationSkillIssues(parsed: SkillFrontmatter): string[] {
  return skillFrontmatterProblems(parsed).map(
    (problem) => generationSkillIssueText[problem],
  )
}

/**
 * Finds the `file:<path>` preference for a public skill name, if any.
 * Returns the path portion from the preference.
 */
function findPathPreference(
  publicName: string,
  policy: WorkspacePolicy,
): string | null {
  const preferences = policy.skills

  if (!preferences) return null

  const directValue = preferences[publicName]

  if (isFilePreference(directValue)) {
    return pathFromFilePreference(directValue)
  }

  return null
}

function normalizedEntrySourcePathForRoot(
  ctx: GeneratorContext,
  entry: SkillEntry,
): string {
  return normalizedRelativePath(path.relative(ctx.rootDir, entry.sourcePath))
}

function normalizedPreferencePath(
  ctx: GeneratorContext,
  preferencePath: string,
): string {
  return normalizedRelativePath(
    path.relative(ctx.rootDir, resolveUserPath(ctx.rootDir, preferencePath)),
  )
}

function nestedSourceMatches(
  ctx: GeneratorContext,
  entry: SkillEntry,
  preferencePath: string,
): boolean {
  const entryPath = normalizedEntrySourcePathForRoot(ctx, entry)
  const normalizedPath = normalizedPreferencePath(ctx, preferencePath)

  return entryPath.startsWith(`${normalizedPath}/`)
}

/** Builds actionable error messages for ambiguous or missing file: preference targets. */
function pathPreferenceError({
  ctx,
  publicName,
  preferencePath,
  exactMatches,
  nestedMatches,
  sameNameCandidates,
}: {
  ctx: GeneratorContext
  publicName: string
  preferencePath: string
  exactMatches: SkillEntry[]
  nestedMatches: SkillEntry[]
  sameNameCandidates: SkillEntry[]
}): UserFacingError | null {
  if (exactMatches.length === 1) {
    return null
  }

  const candidateEntries =
    exactMatches.length > 1
      ? exactMatches
      : nestedMatches.length > 0
        ? nestedMatches
        : sameNameCandidates

  const candidateList = candidateEntries
    .map((entry) => `- file:${normalizedEntrySourcePathForRoot(ctx, entry)}`)
    .join('\n')

  if (exactMatches.length > 1 || nestedMatches.length > 0) {
    return new UserFacingError(
      `Ambiguous file preference for \`${publicName}\`` +
        `\nConfigured path: \`${preferencePath}\`` +
        `\n\`file:<path>\` must point to one exact skill package directory containing SKILL.md.` +
        `\nMatched multiple candidates:` +
        `\n${candidateList}` +
        `\nNext: replace the value for \`${publicName}\` in your agentplan config with one exact \`file:\` path from the list above.`,
    )
  }

  const candidatesBlock = candidateList
    ? `\nAvailable paths for \`${publicName}\`:` + `\n${candidateList}`
    : ''

  return new UserFacingError(
    `No source found for \`${publicName}\`` +
      `\nConfigured path: \`${preferencePath}\`` +
      `\n\`file:<path>\` must point to one exact skill package directory containing SKILL.md.` +
      `${candidatesBlock}` +
      `\nNext: set \`${publicName}\` in your agentplan config to one exact \`file:\` package path.`,
  )
}

/** Validates that each file: preference resolves to exactly one discovered skill package. */
function validatePathPreferences(
  ctx: GeneratorContext,
  entries: SkillEntry[],
  policy: WorkspacePolicy,
): void {
  for (const [publicName, value] of Object.entries(policy.skills || {})) {
    if (!isFilePreference(value)) continue

    const preferredPath = pathFromFilePreference(value)
    const sameNameCandidates = entries.filter(
      (candidate) => candidate.publicName === publicName,
    )

    const exactMatches = sameNameCandidates.filter((candidate) =>
      entryMatchesSourcePath(ctx, candidate, preferredPath),
    )

    const nestedMatches = sameNameCandidates.filter(
      (candidate) =>
        !entryMatchesSourcePath(ctx, candidate, preferredPath) &&
        nestedSourceMatches(ctx, candidate, preferredPath),
    )

    const error = pathPreferenceError({
      ctx,
      publicName,
      preferencePath: preferredPath,
      exactMatches,
      nestedMatches,
      sameNameCandidates,
    })

    if (error) {
      throw error
    }
  }
}

/**
 * Splits entries that share a public name into the one copy that is
 * materialized and the copies it shadows. The first copy in source order
 * wins, except that an enabled copy replaces a disabled one (a disabled skill
 * never blocks its enabled counterpart) and a `file:<path>` pin picks its
 * copy regardless of order.
 */
function filterUniqueSkillNames({
  ctx,
  entries,
  policy,
}: {
  ctx: GeneratorContext
  entries: SkillEntry[]
  policy: WorkspacePolicy
}): { unique: SkillEntry[]; shadowed: SkillEntry[] } {
  const entryByName = new Map<string, SkillEntry>()
  const shadowed: SkillEntry[] = []

  for (const entry of entries) {
    const existingEntry = entryByName.get(entry.publicName)

    if (!existingEntry) {
      entryByName.set(entry.publicName, entry)
      continue
    }

    const preferredSourcePath = findPathPreference(entry.publicName, policy)
    const pinnedReplacesExisting =
      preferredSourcePath !== null &&
      !entryMatchesSourcePath(ctx, existingEntry, preferredSourcePath) &&
      entryMatchesSourcePath(ctx, entry, preferredSourcePath)
    const pinKeepsExisting =
      preferredSourcePath !== null &&
      entryMatchesSourcePath(ctx, existingEntry, preferredSourcePath)
    const enabledReplacesDisabled =
      !pinKeepsExisting &&
      !isEntryEnabled(existingEntry, policy) &&
      isEntryEnabled(entry, policy)

    if (pinnedReplacesExisting || enabledReplacesDisabled) {
      entryByName.set(entry.publicName, entry)
      shadowed.push(existingEntry)
    } else {
      shadowed.push(entry)
    }
  }

  return { unique: [...entryByName.values()], shadowed }
}

/**
 * Checks whether a skill entry was discovered from the given source path.
 * Matches against the resolved source path (the directory that was walked)
 * and the full skill source path (the directory containing SKILL.md).
 */
function entryMatchesSourcePath(
  ctx: GeneratorContext,
  entry: SkillEntry,
  sourcePath: string,
): boolean {
  const normalizedSourcePath = normalizedPreferencePath(ctx, sourcePath)

  return normalizedEntrySourcePathForRoot(ctx, entry) === normalizedSourcePath
}

/** Checks whether an entry would be enabled under the current policy. */
function isEntryEnabled(entry: SkillEntry, policy: WorkspacePolicy): boolean {
  const policyMatch = bestPolicyMatch(policy.skills, entryIdentity(entry))

  return policyMatch ? preferenceValueToBoolean(policyMatch.enabled) : false
}

/** Applies the resolved skill policy to produce one lock entry. */
function effectiveEntry({
  entry,
  policy,
}: {
  entry: SkillEntry
  policy: WorkspacePolicy
}): ResolvedSkillEntry {
  const policyMatch = bestPolicyMatch(policy.skills, entryIdentity(entry))

  return {
    ...entry,
    enabled: policyMatch
      ? preferenceValueToBoolean(policyMatch.enabled)
      : false,
    matchedBy: policyMatch ? policyMatch.pattern : null,
  }
}

/**
 * Checks skill preferences and returns them typed. Throws a UserFacingError
 * for the first invalid value in key order. Generation does not judge
 * preference keys; doctor reports a key no selector form matches.
 */
function validateSkillPreferences(
  skills: unknown,
): Record<string, SkillPreferenceValue> {
  const { preferences, findings } = checkSkillPreferences(skills)
  const firstProblem = firstGenerationProblem(findings)

  if (firstProblem) {
    throw new UserFacingError(skillPreferenceProblemMessage(firstProblem))
  }

  // The config read rejects a non-object `skills` with the other config shape
  // errors, so only a caller that skipped that read gets here.
  if (preferences === null) {
    throw new Error('skill preferences must be an object')
  }

  return preferences
}

/**
 * Combines resolved preferences into the final enablement state written to the
 * lock and materialized on disk.
 */
function effectiveEntries({
  entries,
  policy,
}: {
  entries: SkillEntry[]
  policy: WorkspacePolicy
}): ResolvedSkillEntry[] {
  return entries.map((entry) => effectiveEntry({ entry, policy }))
}

type DesiredRuntimeEntry =
  | {
      materialization: 'copied'
      runtimeName: string
      runtimeDir: string
      sourceDir: string
    }
  | {
      materialization: 'proxied'
      runtimeName: string
      proxyName: string
      proxyScope: string
      proxySourcePath: string
      runtimeDir: string
      skillFile: string
    }

function desiredRuntimeEntry(
  ctx: GeneratorContext,
  entry: ResolvedSkillEntry,
): DesiredRuntimeEntry {
  const runtimeName = runtimeDirectoryName(entry.publicName)
  const runtimeDir = path.join(ctx.runtimeSkillsRoot, runtimeName)

  if (entry.scope === null) {
    return {
      materialization: 'copied',
      runtimeName,
      runtimeDir,
      sourceDir: entry.sourcePath,
    }
  }

  const proxySourcePath = normalizedRelativePath(
    path.relative(ctx.rootDir, entry.sourcePath),
  )

  return {
    materialization: 'proxied',
    runtimeName,
    proxyName: entry.publicName,
    proxyScope: entry.scope,
    proxySourcePath,
    runtimeDir,
    skillFile: generatedProxySkillFile({
      description: entry.description,
      name: entry.publicName,
      scope: entry.scope,
      sourcePath: proxySourcePath,
    }),
  }
}

/** Builds useful autocomplete wildcard keys from the current discovered skill set. */
function wildcardSuggestions(entries: SkillEntry[]): string[] {
  const suggestions = new Set(['*'])

  for (const entry of entries) {
    suggestions.add(pathGlobKeyUnder(entry.resolvedSourcePath))

    for (const skillset of entry.skillsets) {
      suggestions.add(`skillset:${skillset}`)
    }
  }

  return Array.from(suggestions).sort()
}

/**
 * The static `skills` schema `yarn gen:config-schema` renders from the
 * preference schema. Generation keeps its value and key rules and adds the
 * discovered completions.
 */
const staticSkillsSchema = userConfigJsonSchema.properties.skills

/**
 * Builds the JSON Schema property definition for the `skills` preferences
 * object. Used by the orchestrator to merge into the unified agentplan schema.
 */
function buildSkillsSchemaProperty(
  wildcardProperties: Record<string, unknown>,
  concreteProperties: Record<string, unknown>,
): Record<string, unknown> {
  return {
    type: 'object',
    description:
      'Local enablement preferences by skill name, skill path from the project root, path glob, skillset:name, or `*`.',
    properties: {
      ...wildcardProperties,
      ...concreteProperties,
    },
    additionalProperties: structuredClone(
      staticSkillsSchema.additionalProperties,
    ),
    propertyNames: structuredClone(staticSkillsSchema.propertyNames),
  }
}

type UserPreferenceSchemaProperty = {
  description: string
} & typeof staticSkillsSchema.additionalProperties

/** Creates one generated JSON Schema property for a skill preference key. */
function userPreferenceSchemaProperty(
  description: string,
): UserPreferenceSchemaProperty {
  return {
    description,
    ...structuredClone(staticSkillsSchema.additionalProperties),
  }
}

/** Enumerates each discovered skill's name and path as completions. */
function userSchemaSkillProperties(
  entries: SkillEntry[],
): Record<string, UserPreferenceSchemaProperty> {
  const properties: Record<string, UserPreferenceSchemaProperty> = {}

  for (const entry of entries) {
    properties[entry.publicName] = userPreferenceSchemaProperty(
      `${entry.description} Public skill name. Path: ${entry.skillPath}.`,
    )

    properties[entry.skillPath] = userPreferenceSchemaProperty(
      `${entry.description} Skill path. Public name: ${entry.publicName}.`,
    )
  }

  return properties
}

/** Adds wildcard completions that do not collide with concrete preference keys. */
function userSchemaWildcardProperties(
  entries: SkillEntry[],
  concreteProperties: Record<string, UserPreferenceSchemaProperty>,
): Record<string, UserPreferenceSchemaProperty> {
  const properties: Record<string, UserPreferenceSchemaProperty> = {}

  for (const wildcard of wildcardSuggestions(entries)) {
    if (!concreteProperties[wildcard]) {
      properties[wildcard] = userPreferenceSchemaProperty(
        `Enable or disable skills matching ${wildcard}.`,
      )
    }
  }

  return properties
}

/**
 * The skill sources and preferences in effect after `extends`: the bases' skill
 * roots followed by the user's, and the preferences merged by
 * {@link mergeSkillPreferences}. Package paths named by `file:<path>`
 * preferences are added as global sources so the pointed-to skill is
 * discovered without a separate sources entry. Preferences are not validated
 * here. A missing or malformed base is reported into `diagnostics` when given.
 */
function mergedSkillPolicy(
  rootDir: string,
  user: {
    sources?: unknown
    skills: Record<string, unknown>
    extends?: unknown
  },
  diagnostics?: Diagnostic[],
): { sources: ResolvedSources; skills: Record<string, unknown> } {
  const inherited = loadInheritedConfig(rootDir, user.extends, diagnostics)
  const skills = mergeSkillPreferences(inherited.skills, user.skills)
  const sources = mergeSources(
    mergeSources(normalizeSources(inherited.skillSources), user.sources),
    { global: implicitSourcePathsFromFilePreferences(skills) },
  )

  return { sources, skills }
}

/**
 * Resolves the workspace policy from {@link mergedSkillPolicy} and validates
 * the merged preferences. A missing or malformed base is an error diagnostic:
 * generation stops on it, and read-only inventory callers show the skills that
 * remain.
 */
function resolvePolicy(
  ctx: GeneratorContext,
  options: GeneratorOptions,
  userSkills: Record<string, unknown>,
  diagnostics: Diagnostic[],
): ResolvedPolicy {
  const merged = mergedSkillPolicy(
    ctx.rootDir,
    { sources: options.sources, skills: userSkills, extends: options.extends },
    diagnostics,
  )

  return {
    sources: merged.sources,
    skills: validateSkillPreferences(merged.skills),
  }
}

/** Returns the resolved source directory paths after merging base and user config. */
function resolvedSourcesFromConfig(options: GeneratorOptions): string[] {
  const ctx: GeneratorContext = {
    rootDir: path.resolve(options.rootDir),
    runtimeSkillsRoot: runtimeSkillsRoot(options.rootDir),
  }

  // The config read guarantees an object, and the merged preferences are
  // checked inside resolvePolicy, which is the check this read needs.
  const userSkills = isRecord(options.skills) ? options.skills : {}

  return allSourcePaths(resolvePolicy(ctx, options, userSkills, []).sources)
}

/** Maps one resolved entry to its lock/inventory shape. Pure. */
function skillLockEntry(entry: ResolvedSkillEntry): SkillLockEntry {
  return {
    name: entry.publicName,
    sourcePath: entry.skillPath,
    enabled: entry.enabled,
    materialization: entry.scope === null ? 'copied' : 'proxied',
    scope: entry.scope ?? undefined,
    matchedBy: entry.matchedBy || undefined,
    skillsets: entry.skillsets.length > 0 ? entry.skillsets : undefined,
    note: entry.note || undefined,
  }
}

/** The resolved skill set plus the entries and diagnostics the pipeline produced. */
type ResolvedSkills = {
  ctx: GeneratorContext
  diagnostics: Diagnostic[]
  entries: SkillEntry[]
  resolvedEntries: ResolvedSkillEntry[]
  shadowed: ShadowedSkill[]
}

/**
 * The shared discovery+policy pipeline: `resolvePolicy → discoverSkills →
 * resolveSkillEntries → filterUniqueSkillNames → effectiveEntries`, run as a
 * pure function of config + on-disk sources. It only reads the filesystem
 * (source SKILL.md files) and writes nothing. Both `generate` (which then
 * plans runtime artifacts and writes the lock) and the read-only
 * `list`/`doctor` surfaces resolve skills through this one seam, so their
 * per-skill facts and counts cannot diverge.
 */
function resolveSkills(options: GeneratorOptions): ResolvedSkills {
  const ctx: GeneratorContext = {
    rootDir: path.resolve(options.rootDir),
    runtimeSkillsRoot: runtimeSkillsRoot(options.rootDir),
  }

  const diagnostics: Diagnostic[] = []

  const userSkills = validateSkillPreferences(options.skills)
  appendFilePreferenceSelectorWarnings(userSkills, diagnostics)
  const policy = resolvePolicy(ctx, options, userSkills, diagnostics)

  const discovered = discoverSkills({ ctx, policy })
  const sourceEntries = resolveSkillEntries({ ctx, discovered, diagnostics })

  validatePathPreferences(ctx, sourceEntries, policy)
  const { unique, shadowed } = filterUniqueSkillNames({
    ctx,
    entries: sourceEntries,
    policy,
  })
  const entries = unique.sort((left, right) =>
    left.publicName.localeCompare(right.publicName),
  )

  const resolvedEntries = effectiveEntries({ entries, policy })
  const winnerPathByName = new Map(
    entries.map((entry) => [entry.publicName, entry.skillPath]),
  )

  return {
    ctx,
    diagnostics,
    entries,
    resolvedEntries,
    shadowed: shadowed.map((entry) => ({
      name: entry.publicName,
      sourcePath: entry.skillPath,
      status: 'shadowed',
      shadowedBy: winnerPathByName.get(entry.publicName) ?? '',
    })),
  }
}

/**
 * Recomputes the resolved skill inventory (the per-skill entry shape) purely
 * from config + on-disk sources, performing NO filesystem writes and NO runtime
 * materialization. The lock persists no skills snapshot, so this is the sole
 * source of truth `list` and `doctor` read: it runs the same discovery+policy
 * pipeline `generate` uses to decide enablement and materialization.
 */
function computeResolvedSkills(options: GeneratorOptions): SkillLockEntry[] {
  return resolveSkills(options).resolvedEntries.map(skillLockEntry)
}

/** Derives the canonical `properties.skills` schema fragment from resolved entries. */
function skillsSchemaPropertyFromEntries(
  entries: SkillEntry[],
): Record<string, unknown> {
  const concreteProperties = userSchemaSkillProperties(entries)
  const wildcardProperties = userSchemaWildcardProperties(
    entries,
    concreteProperties,
  )

  return buildSkillsSchemaProperty(wildcardProperties, concreteProperties)
}

/** The read-only recompute both `list` and `doctor` consume: the resolved
 * inventory plus the canonical schema fragment. */
type ResolvedSkillsAndSchema = {
  runtimeDiagnostics: Diagnostic[]
  skills: SkillLockEntry[]
  shadowed: ShadowedSkill[]
  skillsProperty: Record<string, unknown>
}

/**
 * Recomputes BOTH the resolved skill inventory (`skills`) and the canonical
 * `properties.skills` schema fragment (`skillsProperty`) from ONE `resolveSkills`
 * pass over config + on-disk sources — no filesystem writes, no runtime
 * materialization, no lock snapshot. The workspace read path (`list`/`doctor`)
 * routes through here so a single discovery+policy run backs both facts; two
 * separate passes could disagree if sources changed mid-run. The `skillsProperty`
 * is the exact object `generate` merges into `agentplan.schema.json`, so the
 * schema doctor compares the on-disk schema against the generator's own output
 * rather than re-deriving preference keys.
 */
function computeResolvedSkillsAndSchema(
  options: GeneratorOptions,
): ResolvedSkillsAndSchema {
  const { ctx, entries, resolvedEntries, shadowed } = resolveSkills(options)

  return {
    skills: resolvedEntries.map(skillLockEntry),
    shadowed,
    skillsProperty: skillsSchemaPropertyFromEntries(entries),
    runtimeDiagnostics: planResolvedRuntime(options, ctx, resolvedEntries)
      .diagnostics,
  }
}

/**
 * Runs the skill resolution pipeline for one workspace root.
 *
 * Returns structured lock/schema data and a list of runtime plans for the
 * CLI to execute. The CLI is responsible for materializing the
 * `.agents/skills/` runtime surface.
 */
function generateSkills(options: GeneratorOptions): GenerateResult {
  const { ctx, diagnostics, entries, resolvedEntries } = resolveSkills(options)

  const runtime = planResolvedRuntime(options, ctx, resolvedEntries)
  diagnostics.push(...runtime.diagnostics)
  if (hasErrors(diagnostics)) {
    throw new UserFacingError(
      diagnostics
        .filter((diagnostic) => diagnostic.severity === 'error')
        .map(
          (diagnostic) =>
            `${diagnostic.summary}${diagnostic.fix?.kind === 'note' ? `\n${diagnostic.fix.text}` : ''}`,
        )
        .join('\n'),
    )
  }

  if (options.dryRun) {
    return {
      dryRun: true,
      diagnostics,
      schema: null,
      runtime: emptySkillRuntimePlan(),
    }
  }

  const schema: SkillSchemaData = {
    skillsProperty: skillsSchemaPropertyFromEntries(entries),
  }

  return {
    dryRun: false,
    diagnostics,
    schema,
    runtime,
  }
}

/** Plans runtime ownership once for generation and read-only diagnostics. */
function planResolvedRuntime(
  options: GeneratorOptions,
  ctx: GeneratorContext,
  resolvedEntries: ResolvedSkillEntry[],
): SkillRuntimePlan {
  return planSkillRuntimeArtifacts({
    rootDir: ctx.rootDir,
    runtimeSkillsRoot: ctx.runtimeSkillsRoot,
    desired: resolvedEntries
      .filter((candidate) => candidate.enabled)
      .map((candidate) => desiredRuntimeEntry(ctx, candidate)),
    previousArtifacts: options.previousArtifacts ?? [],
  })
}

export {
  type GeneratorOptions as SkillGeneratorOptions,
  type GenerateResult,
  type ShadowedSkill,
  type SkillLockEntry,
  type ResolvedSkillsAndSchema,
  UserFacingError,
  computeResolvedSkills,
  computeResolvedSkillsAndSchema,
  generateSkills,
  mergedSkillPolicy,
  resolvedSourcesFromConfig,
  runtimeSkillsRoot,
}
