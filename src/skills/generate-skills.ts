#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'

import { normalizedRelativePath, resolveUserPath } from '../paths.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import {
  hasErrors,
  warning as diagWarning,
  notice as diagNotice,
} from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import {
  emptySkillRuntimePlan,
  planSkillRuntimeArtifacts,
} from './runtime-artifacts.ts'
import type { SkillRuntimePlan } from './runtime-artifacts.ts'
import {
  bestPolicyMatch,
  implicitSourcePathsFromFilePreferences,
  listSkillDirectories,
  mergeSources,
  normalizeSources,
  parseSkillFile,
  preferenceValueToBoolean,
  publicNameForFolderScopedSkill,
  resolveSourcePath,
  runtimeDirectoryName,
  sourceKey,
  sourceOwner,
  wildcardMatches,
} from './skill-helpers.ts'
import type {
  ResolvedSources,
  ShadowSkip,
  SkillContext,
  SkillFrontmatter,
  SkillSources,
  SourceExposure,
} from './skill-helpers.ts'
import {
  shortSkillReference,
  skillReferenceAliases,
} from './skill-references.ts'
import {
  skillPreferenceKeyPatternSource,
  skillPreferenceValues,
} from '../user-config-contract.ts'
import { parseJsonc } from '../validation.ts'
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
  /** Skill enablement preferences. */
  skills: Record<string, UserSkillPreferenceValue>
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
  skills: Record<string, UserSkillPreferenceValue>
}

/**
 * Skill-management policy resolved from the root config and any extended bases.
 */
type WorkspacePolicy = {
  sources?: SkillSources
  skills?: Record<string, SkillState>
}

type FilePreference = `file:${string}`

/** User-authored preference state for one skill key. */
type UserSkillPreferenceValue = 'disabled' | 'enabled' | FilePreference

/**
 * Preference that pins a skill to one exact package path (implies enabled).
 * The value points to the directory containing the skill package (with SKILL.md).
 * Agentplan discovers the skill from that path automatically — no separate
 * `sources` entry is needed. The path must resolve to exactly one package.
 *
 * Example: `"file:knowledge/skills/project-knowledge/dist/project-knowledge"`
 */

type SkillState = UserSkillPreferenceValue

/** Raw discovered source package before SKILL.md frontmatter has been resolved. */
type DiscoveredSkill = {
  exposure: SourceExposure
  relativePath: string
  sourceRootPath: string
  resolvedSourcePath: string
  sourcePath: string
  namespace: string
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
/** One entry in the skill lock output. */
type SkillLockEntry = {
  name: string
  /** The authoritative sourceOwner-derived namespace, the same one `source` is minted from. */
  namespace: string
  source: string
  sourcePath: string
  enabled: boolean
  materialization: 'copied' | 'proxied'
  matchedBy?: string
  skillsets?: string[]
  note?: string
}

/**
 * JSON Schema properties for the `skills` key in the agentplan config schema.
 * Contains concrete `namespace:skill-name` keys and wildcards for autocomplete.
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
   * source, and fix all live on the item. Notices (worktree shadow skipped)
   * and warnings (invalid frontmatter, duplicate name) flow through the same
   * shape; the CLI renders via `emitDiagnostics`.
   */
  diagnostics: Diagnostic[]
  /** Schema data for the orchestrator to merge into agentplan.schema.json. Empty on dry run. */
  schema: SkillSchemaData | null
  /** Runtime reconciliation plans for the CLI to execute. Empty on dry run. */
  runtime: SkillRuntimePlan
}

const skillNamePattern = /^[a-z0-9][a-z0-9-]*$/
const emptySources: ResolvedSources = { global: [], scoped: [] }

function isFilePreference(
  value: UserSkillPreferenceValue,
): value is FilePreference {
  return typeof value === 'string' && value.startsWith('file:')
}

function isStringPreference(
  value: UserSkillPreferenceValue,
): value is 'enabled' | 'disabled' {
  return value === 'enabled' || value === 'disabled'
}

function pathFromFilePreference(value: FilePreference): string {
  return value.slice('file:'.length)
}

/** Warns when broader selectors overlap a skill name pinned by an exact file: preference. */
function appendFilePreferenceSelectorWarnings(
  skills: Record<string, UserSkillPreferenceValue> | undefined,
  diagnostics: Diagnostic[],
): void {
  if (!skills) return

  const filePreferenceNames = new Set<string>()

  for (const [key, value] of Object.entries(skills)) {
    if (isFilePreference(value)) {
      filePreferenceNames.add(key)
    }
  }

  for (const [key, value] of Object.entries(skills)) {
    if (isFilePreference(value)) {
      continue
    }

    const colonIndex = key.indexOf(':')

    if (colonIndex === -1) {
      continue
    }

    const skillNamePart = key.slice(colonIndex + 1)

    if (filePreferenceNames.has(skillNamePart)) {
      diagnostics.push(
        diagWarning(
          'skill-selector-overrides-file-pin',
          `Selector \`${key}\` overlaps a skill pinned by a \`file:\` preference`,
          {
            source: key,
            detail: `\`${skillNamePart}\`'s \`file:\` value wins; \`${key}\` is redundant.`,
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

function readJsonc<T>(filePath: string, fallback: T | null = null): T | null {
  if (!fs.existsSync(filePath)) {
    return fallback
  }

  return parseJsonc<T>(fs.readFileSync(filePath, 'utf8'))
}

function entrySourceKey(entry: {
  relativePath: string
  namespace: string
}): string {
  return sourceKey(entry.namespace, entry.relativePath)
}

function entryPreferenceKey(entry: {
  namespace: string
  sourceSkillName: string
}): string {
  return shortSkillReference({
    repoName: entry.namespace,
    skillName: entry.sourceSkillName,
  })
}

function entryPreferenceKeys(entry: SkillEntry): string[] {
  return skillReferenceAliases({
    relativePath: entry.relativePath,
    repoName: entry.namespace,
    skillName: entry.sourceSkillName,
  })
}

/** Converts an on-disk skill directory into the source identity used by the lock. */
function discoveredSkill({
  exposure,
  namespace,
  namespaceRoot,
  sourceRootPath,
  resolvedSourcePath,
  sourcePath,
}: {
  exposure: SourceExposure
  namespace: string
  namespaceRoot: string
  sourceRootPath: string
  resolvedSourcePath: string
  sourcePath: string
}): DiscoveredSkill {
  return {
    exposure,
    namespace,
    relativePath: normalizedRelativePath(
      path.relative(namespaceRoot, sourcePath),
    ),
    sourceRootPath,
    resolvedSourcePath,
    sourcePath,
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
  diagnostics,
}: {
  ctx: GeneratorContext
  policy: WorkspacePolicy
  diagnostics: Diagnostic[]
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

  // resolveSourcePath drops worktree shadows of canonical siblings; collect
  // them per-call and dedupe across glob expansions so the report shows each
  // shadow once.
  const shadowSink: ShadowSkip[] = []
  const seenShadowPaths = new Set<string>()

  for (const { exposure, sourcePaths } of sourceGroups) {
    for (const sourceRootPath of sourcePaths) {
      shadowSink.length = 0
      const resolvedDirs = resolveSourcePath(ctx, sourceRootPath, shadowSink)

      for (const shadow of shadowSink) {
        if (seenShadowPaths.has(shadow.path)) continue
        seenShadowPaths.add(shadow.path)
        diagnostics.push(
          diagNotice(
            'worktree-shadow-skipped',
            `Skipped worktree shadow (canonical ${shadow.canonical})`,
            { source: shadow.path },
          ),
        )
      }

      if (resolvedDirs.length === 0) {
        continue
      }

      for (const resolvedDir of resolvedDirs) {
        const owner = sourceOwner(ctx, resolvedDir, exposure)

        for (const sourcePath of listSkillDirectories(resolvedDir)) {
          const skill = discoveredSkill({
            exposure: owner.exposure,
            namespace: owner.namespace,
            namespaceRoot: owner.namespaceRoot,
            sourceRootPath,
            resolvedSourcePath: normalizedRelativePath(
              path.relative(ctx.rootDir, resolvedDir),
            ),
            sourcePath,
          })

          const source = sourceKey(skill.namespace, skill.relativePath)

          if (discoveredSources.has(source)) {
            continue
          }

          discoveredSources.add(source)
          discovered.push(skill)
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
  diagnostics,
}: {
  ctx: GeneratorContext
  policy: WorkspacePolicy
  diagnostics: Diagnostic[]
}): DiscoveredSkill[] {
  return discoverSourceSkills({ ctx, policy, diagnostics })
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

    const source = sourceKey(entry.namespace, entry.relativePath)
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
      entry.exposure === 'global'
        ? sourceSkillName
        : publicNameForFolderScopedSkill(entry.namespace, sourceSkillName)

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

/** Returns source SKILL.md issues that make a package unsafe to generate. */
function generationSkillIssues(parsed: SkillFrontmatter): string[] {
  const issues = []

  if (!parsed.name) {
    issues.push('missing frontmatter name')
  } else if (!skillNamePattern.test(parsed.name)) {
    issues.push('frontmatter name is not a valid skill name')
  }

  if (!parsed.description) {
    issues.push('missing frontmatter description')
  }

  if (!parsed.body.trim()) {
    issues.push('missing body instructions')
  }

  return issues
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

/** Keeps the first source for duplicate public names so source order decides precedence.
 *  When the earlier source is disabled and the later one is enabled, the enabled
 *  entry wins — a disabled skill should not block its enabled counterpart.
 *  When a `file:<path>` preference exists, the entry discovered from
 *  that path wins regardless of source order. */
function filterUniqueSkillNames({
  ctx,
  entries,
  policy,
  diagnostics,
}: {
  ctx: GeneratorContext
  entries: SkillEntry[]
  policy: WorkspacePolicy
  diagnostics: Diagnostic[]
}): SkillEntry[] {
  const sourceByName = new Map<string, string>()
  const entryByName = new Map<string, SkillEntry>()
  const uniqueEntries: SkillEntry[] = []

  for (const entry of entries) {
    const currentSource = sourceKey(entry.namespace, entry.relativePath)
    const existingSource = sourceByName.get(entry.publicName)
    const preferredSourcePath = findPathPreference(entry.publicName, policy)

    if (existingSource) {
      const existingEntry = entryByName.get(entry.publicName)!

      // If a path preference exists, it overrides source order.
      if (preferredSourcePath) {
        const existingMatchesSource = entryMatchesSourcePath(
          ctx,
          existingEntry,
          preferredSourcePath,
        )

        const currentMatchesSource = entryMatchesSourcePath(
          ctx,
          entry,
          preferredSourcePath,
        )

        if (!existingMatchesSource && currentMatchesSource) {
          const idx = uniqueEntries.indexOf(existingEntry)

          uniqueEntries[idx] = entry
          sourceByName.set(entry.publicName, currentSource)
          entryByName.set(entry.publicName, entry)
          continue
        }
      }

      const existingEnabled = isEntryEnabled(existingEntry, policy)
      const currentEnabled = isEntryEnabled(entry, policy)

      // If the existing entry is disabled and the new one is enabled, replace it.
      if (!existingEnabled && currentEnabled) {
        const idx = uniqueEntries.indexOf(existingEntry)

        uniqueEntries[idx] = entry
        sourceByName.set(entry.publicName, currentSource)
        entryByName.set(entry.publicName, entry)
        continue
      }

      // Otherwise keep first-seen: skip the later duplicate silently when
      // it's disabled, or warn when both are enabled.
      if (currentEnabled && existingEnabled) {
        diagnostics.push(
          diagWarning(
            'skill-duplicate-name',
            `Skipping duplicate public skill name \`${entry.publicName}\``,
            {
              source: currentSource,
              detail: `Using: ${existingSource}; Skipped: ${currentSource}`,
              fix: {
                kind: 'note',
                text: 'Reorder sources or rename one of the skills if this was not intended.',
              },
            },
          ),
        )
      }

      continue
    }

    sourceByName.set(entry.publicName, currentSource)
    entryByName.set(entry.publicName, entry)
    uniqueEntries.push(entry)
  }

  return uniqueEntries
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
  const policyMatch = bestPolicyMatch(
    policy.skills,
    entry.publicName,
    entryPreferenceKeys(entry),
    entry.skillsets,
    entrySourceKeys(entry),
  )

  return policyMatch ? preferenceValueToBoolean(policyMatch.enabled) : false
}

function entrySourceKeys(entry: {
  sourceRootPath: string
  resolvedSourcePath: string
}): string[] {
  return [entry.sourceRootPath, entry.resolvedSourcePath]
}

/** Applies the resolved skill policy to produce one lock entry. */
function effectiveEntry({
  entry,
  policy,
}: {
  entry: SkillEntry
  policy: WorkspacePolicy
}): ResolvedSkillEntry {
  const policyMatch = bestPolicyMatch(
    policy.skills,
    entry.publicName,
    entryPreferenceKeys(entry),
    entry.skillsets,
    entrySourceKeys(entry),
  )

  return {
    ...entry,
    enabled: policyMatch
      ? preferenceValueToBoolean(policyMatch.enabled)
      : false,
    matchedBy: policyMatch ? `manifest:${policyMatch.pattern}` : null,
  }
}

/**
 * Validates skill preferences from the caller-provided options. Throws
 * UserFacingError for invalid preference values.
 */
function validateSkillPreferences(
  skills: Record<string, UserSkillPreferenceValue>,
): void {
  for (const [key, value] of Object.entries(skills)) {
    if (isStringPreference(value)) {
      continue
    }

    if (isFilePreference(value)) {
      const preferredPath = pathFromFilePreference(value)

      if (!preferredPath.trim()) {
        throw new UserFacingError(
          `Invalid file preference for ${key}: \`file:<path>\` must include a non-empty path`,
        )
      }

      if (preferredPath.startsWith('//')) {
        throw new UserFacingError(
          `Invalid file preference for ${key}: \`file://\` URLs are not supported here` +
            `\nNext: use \`file:relative/path\` for workspace-relative paths or \`file:/absolute/path\` for absolute paths.`,
        )
      }

      if (key.includes(':') || key.includes('*')) {
        throw new UserFacingError(
          `Invalid file preference for ${key}: \`file:<path>\` can only be used with a plain skill name, not selectors or wildcards`,
        )
      }

      continue
    }

    throw new UserFacingError(
      `Invalid skill preference value for ${key}: expected "enabled", "disabled", or "file:<path>"\nNext: use a plain string value like \`"file:./knowledge/skills/example"\` when pinning one exact skill package.`,
    )
  }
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
      proxyNamespace: string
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

  if (entry.exposure === 'global') {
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
    proxyNamespace: entry.namespace,
    proxySourcePath,
    runtimeDir,
    skillFile: generatedProxySkillFile({
      description: entry.description,
      name: entry.publicName,
      namespace: entry.namespace,
      sourcePath: proxySourcePath,
    }),
  }
}

/**
 * Rebuilds lock-owned entries directly under `.agents/skills`. User-owned
 * directories or symlinks with the same name are preserved rather than taken over.
 */

/** Builds useful autocomplete wildcard keys from the current discovered skill set. */
function wildcardSuggestions(entries: SkillEntry[]): string[] {
  const suggestions = new Set(['*'])
  const namespacesBySkillName = new Map<string, Set<string>>()
  const skillsetNames = new Set<string>()

  for (const entry of entries) {
    suggestions.add(`${entry.namespace}:*`)
    const namespaces =
      namespacesBySkillName.get(entry.sourceSkillName) || new Set<string>()

    namespaces.add(entry.namespace)
    namespacesBySkillName.set(entry.sourceSkillName, namespaces)

    for (const skillset of entry.skillsets) {
      skillsetNames.add(skillset)
    }
  }

  for (const [skillName, namespaces] of namespacesBySkillName.entries()) {
    if (namespaces.size > 1) {
      suggestions.add(`*:${skillName}`)
    }
  }

  for (const skillset of skillsetNames) {
    suggestions.add(`skillset:${skillset}`)
  }

  return Array.from(suggestions).sort()
}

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
      'Local enablement preferences by skill name, namespace:skill-name key, namespace:path source key, skillset:name, or glob wildcard.',
    properties: {
      ...wildcardProperties,
      ...concreteProperties,
    },
    additionalProperties: {
      oneOf: [
        { enum: [...skillPreferenceValues] },
        {
          type: 'string',
          pattern: '^file:',
          description:
            'Exact file: path to one skill package directory containing SKILL.md. Implies enabled and auto-discovers the skill.',
        },
      ],
    },
    propertyNames: {
      pattern: skillPreferenceKeyPatternSource,
    },
  }
}

type UserPreferenceSchemaProperty = {
  description: string
  oneOf: Array<Record<string, unknown>>
}

/** Creates one generated JSON Schema property for a skill preference key. */
function userPreferenceSchemaProperty(
  description: string,
): UserPreferenceSchemaProperty {
  return {
    description,
    oneOf: [
      { enum: [...skillPreferenceValues] },
      {
        type: 'string',
        pattern: '^file:',
        description:
          'Exact file: path to one skill package directory containing SKILL.md. Implies enabled and auto-discovers the skill.',
      },
    ],
  }
}

/** Enumerates concrete `namespace:skill-name` completions for discovered skills. */
function userSchemaSkillProperties(
  entries: SkillEntry[],
): Record<string, UserPreferenceSchemaProperty> {
  const properties: Record<string, UserPreferenceSchemaProperty> = {}

  for (const entry of entries) {
    properties[entry.publicName] = userPreferenceSchemaProperty(
      `${entry.description} Public skill name. Source: ${entrySourceKey(entry)}.`,
    )

    const preferenceKey = entryPreferenceKey(entry)

    properties[preferenceKey] = userPreferenceSchemaProperty(
      `${entry.description} Source: ${entrySourceKey(entry)}. Public name: ${entry.publicName}.`,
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
 * Extracts skill sources from a base config object read from disk. Supports
 * both the standalone shape (`{ sources: { global, scoped } }`) and the merged
 * agentplan shape (`{ sources: { skills: { global, scoped } } }`).
 */
function extractBaseSkillSources(
  base: WorkspacePolicy,
): SkillSources | undefined {
  if (!base.sources) return undefined

  // Merged shape: sources.skills.{ global, scoped }
  const sourcesAsRecord = base.sources as Record<string, unknown>

  if (
    'skills' in sourcesAsRecord &&
    sourcesAsRecord.skills &&
    typeof sourcesAsRecord.skills === 'object'
  ) {
    return sourcesAsRecord.skills as SkillSources
  }

  // Standalone shape: sources.{ global, scoped }
  return base.sources
}

/**
 * Resolves the workspace policy by merging base configs declared in `extends`.
 * Supports a single path or an array of paths (like tsconfig). Each base is
 * merged left-to-right: later bases override earlier ones for `skills` keys,
 * and `sources` arrays are concatenated.
 *
 * Skill preferences using `file:<path>` are injected as implicit
 * global sources so the pointed-to skill gets discovered automatically.
 */
function resolvePolicy(
  ctx: GeneratorContext,
  options: GeneratorOptions,
): ResolvedPolicy {
  const extendsPaths = options.extends
    ? Array.isArray(options.extends)
      ? options.extends
      : [options.extends]
    : []

  const merged: WorkspacePolicy = {}
  let mergedSources: ResolvedSources = { ...emptySources }

  for (const extendsPath of extendsPaths) {
    const absolutePath = resolveUserPath(ctx.rootDir, extendsPath)
    const base = readJsonc<WorkspacePolicy>(absolutePath, null)

    if (!base) continue

    mergedSources = mergeSources(mergedSources, extractBaseSkillSources(base))

    // Defaults: later wins per key
    if (base.skills) {
      merged.skills = { ...merged.skills, ...base.skills }
    }
  }

  mergedSources = mergeSources(mergedSources, options.sources)

  // When the user declares a universal wildcard (`*`), they are resetting the
  // default enablement policy. Base skill preferences should not leak through
  // and override the user's intent with higher-specificity patterns.
  const userDeclaresUniversalDefault = options.skills && '*' in options.skills
  const mergedSkills = userDeclaresUniversalDefault
    ? { ...options.skills }
    : { ...merged.skills, ...options.skills }

  // Inject package paths from file preferences as implicit
  // global sources so the skill is discovered without a separate sources entry.
  const implicitPaths = implicitSourcePathsFromFilePreferences(mergedSkills)

  if (implicitPaths.length > 0) {
    mergedSources = mergeSources(mergedSources, { global: implicitPaths })
  }

  return {
    sources: mergedSources,
    skills: mergedSkills,
  }
}

/** Returns the resolved source directory paths after merging base and user config. */
function resolvedSourcesFromConfig(options: GeneratorOptions): string[] {
  const ctx: GeneratorContext = {
    rootDir: path.resolve(options.rootDir),
    runtimeSkillsRoot: runtimeSkillsRoot(options.rootDir),
  }

  return allSourcePaths(resolvePolicy(ctx, options).sources)
}

/** Maps one resolved entry to its lock/inventory shape. Pure. */
function skillLockEntry(
  ctx: GeneratorContext,
  entry: ResolvedSkillEntry,
): SkillLockEntry {
  return {
    name: entry.publicName,
    namespace: entry.namespace,
    source: sourceKey(entry.namespace, entry.relativePath),
    sourcePath: normalizedRelativePath(
      path.relative(ctx.rootDir, entry.sourcePath),
    ),
    enabled: entry.enabled,
    materialization:
      entry.exposure === 'global' ? ('copied' as const) : ('proxied' as const),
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

  validateSkillPreferences(options.skills)
  appendFilePreferenceSelectorWarnings(options.skills, diagnostics)
  const policy = resolvePolicy(ctx, options)

  const discovered = discoverSkills({ ctx, policy, diagnostics })
  const sourceEntries = resolveSkillEntries({ ctx, discovered, diagnostics })

  validatePathPreferences(ctx, sourceEntries, policy)
  const entries = filterUniqueSkillNames({
    ctx,
    entries: sourceEntries,
    policy,
    diagnostics,
  }).sort((left, right) => left.publicName.localeCompare(right.publicName))

  const resolvedEntries = effectiveEntries({ entries, policy })

  return { ctx, diagnostics, entries, resolvedEntries }
}

/**
 * Recomputes the resolved skill inventory (the per-skill entry shape) purely
 * from config + on-disk sources, performing NO filesystem writes and NO runtime
 * materialization. The lock persists no skills snapshot, so this is the sole
 * source of truth `list` and `doctor` read: it runs the same discovery+policy
 * pipeline `generate` uses to decide enablement and materialization.
 */
function computeResolvedSkills(options: GeneratorOptions): SkillLockEntry[] {
  const { ctx, resolvedEntries } = resolveSkills(options)

  return resolvedEntries.map((entry) => skillLockEntry(ctx, entry))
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
  const { ctx, entries, resolvedEntries } = resolveSkills(options)

  return {
    skills: resolvedEntries.map((entry) => skillLockEntry(ctx, entry)),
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
  type SkillLockEntry,
  type ResolvedSkillsAndSchema,
  UserFacingError,
  computeResolvedSkills,
  computeResolvedSkillsAndSchema,
  generateSkills,
  resolvedSourcesFromConfig,
  runtimeSkillsRoot,
}
