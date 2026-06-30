#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'

import { parseJsonc } from '../validation.ts'
import { normalizedRelativePath, siblingGeneratedPath } from '../paths.ts'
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
} from './skill-helpers.ts'
import type { SkillContext, SourceExposure } from './skill-helpers.ts'
import {
  concreteSkillSourcePattern,
  parseSkillReference,
  shortSkillReference,
  skillReferenceAliases,
} from './skill-references.ts'
import {
  skillPreferenceKeyPatternSource,
  userConfigAllowedKeys,
} from '../user-config-contract.ts'
import { parseOwnedArtifacts } from '../artifacts/ledger.ts'
import { error as diagError, warning as diagWarning } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import {
  reservedInstructionFileDiagnostics,
  reservedInstructionFilesInPackage,
} from './reserved-files.ts'

/** Options for validating a workspace root other than the default checkout. */
type ValidatorOptions = {
  configPath: string
  /** Pre-parsed config (agentplan.jsonc). When provided, skips reading from disk. */
  preloadedConfig?: Record<string, unknown> | null
  /** Pre-parsed schema (agentplan.schema.json). When provided, skips reading from disk. */
  preloadedSchema?: Record<string, unknown> | null
  /** Pre-parsed lock (agentplan.lock.json). When provided, skips reading from disk. */
  preloadedLock?: Record<string, unknown> | null
}

/** All file paths that participate in skill-management validation. */
type ValidatorPaths = {
  lock: string
  userSchema: string
  userSkills: string
}

type ValidatorContext = SkillContext & {
  paths: ValidatorPaths
}

/** Discovered source package as validation sees it before lock comparison. */
type SkillSource = {
  exposure: SourceExposure
  name: string
  namespace: string
  sourcePath: string
  resolvedSourcePath: string
  skillDir: string
  skillsets: string[]
  source: string
}

/** Parsed policy shape kept broad because validation reports type errors itself. */
type WorkspacePolicy = {
  sources?: { global?: unknown[]; scoped?: unknown[] }
  skills?: Record<string, unknown>
}

/** One entry from `agentplan.lock.json`, intentionally optional for validation. */
type LockSkill = {
  enabled?: boolean
  matchedBy?: string
  materialization?: string
  name?: string
  note?: string
  skillsets?: string[]
  source?: string
  sourcePath?: string
}

/**
 * Output from skill verification. Every check pushes into one shared
 * `diagnostics: Diagnostic[]`; severity, code, source, and fix live on the
 * item, so the CLI uses one renderer and one exit-code rule (`hasErrors`)
 * for every finding.
 */
type DoctorSkillsResult = {
  diagnostics: Diagnostic[]
}

/** Parsed lockfile shape before per-entry validation. */
type SkillLock = {
  schemaVersion?: unknown
  skills?: unknown
}

// The single owner of the exposure -> materialization mapping. The dashboard
// explains "linked"/"proxied" and global-vs-scoped in prose (ui SkillSources
// EXPOSURE_INFO, Badge); a third exposure mode here means revisiting that copy.
function runtimeMaterializationForExposure(
  exposure: SourceExposure,
): 'linked' | 'proxied' {
  return exposure === 'global' ? 'linked' : 'proxied'
}

/** Minimal generated JSON Schema shape needed to verify autocomplete coverage. */
type UserSkillSchema = {
  properties?: {
    skills?: unknown
  }
}

type SkillPreferencePropertiesSchema = {
  properties?: unknown
  propertyNames?: {
    pattern?: unknown
  }
}

const concreteSourcePattern = concreteSkillSourcePattern
const skillNamePattern = /^[a-z0-9][a-z0-9-]*$/
const defaultSkillPreferencePattern =
  /^(\*|\*:\*|skillset:[a-z0-9-]+|source:[^\s]+|[^\s:]+:[^\s:]+|[a-z0-9][a-z0-9-]*(\*)?)$/

const userSkillPreferencePattern = new RegExp(skillPreferenceKeyPatternSource)

function isUserPreferenceSchemaProperty(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false
  }

  if (Array.isArray(value.oneOf)) {
    const enumBranch = value.oneOf.find(
      (item: unknown) =>
        isPlainObject(item) &&
        Array.isArray(item.enum) &&
        item.enum.includes('enabled') &&
        item.enum.includes('disabled'),
    )

    const fileBranch = value.oneOf.find(
      (item: unknown) =>
        isPlainObject(item) &&
        item.type === 'string' &&
        item.pattern === '^file:',
    )

    return Boolean(enumBranch && fileBranch)
  }

  return false
}

function configLabel(ctx: ValidatorContext): string {
  return path.basename(ctx.paths.userSkills)
}

function lockLabel(ctx: ValidatorContext): string {
  return path.basename(ctx.paths.lock)
}

function schemaLabel(ctx: ValidatorContext): string {
  return path.basename(ctx.paths.userSchema)
}

function relativePath(ctx: ValidatorContext, filePath: string): string {
  return path.relative(ctx.rootDir, filePath) || '.'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readOptionalJsonc<T>({
  ctx,
  diagnostics,
  filePath,
  label,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  filePath: string
  label: string
}): T | null {
  if (!fs.existsSync(filePath)) {
    diagnostics.push(
      diagWarning(
        'skills-config-missing',
        `missing ${label}: ${relativePath(ctx, filePath)}`,
      ),
    )

    return null
  }

  try {
    return parseJsonc<T>(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)

    diagnostics.push(
      diagError(
        'skills-config-malformed-jsonc',
        `invalid JSONC in ${relativePath(ctx, filePath)}: ${message}`,
      ),
    )

    return null
  }
}

function readOptionalJson<T>({
  ctx,
  diagnostics,
  filePath,
  label,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  filePath: string
  label: string
}): T | null {
  if (!fs.existsSync(filePath)) {
    diagnostics.push(
      diagWarning(
        'skills-lock-or-schema-missing',
        `missing ${label}: ${relativePath(ctx, filePath)}`,
      ),
    )

    return null
  }

  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)

    diagnostics.push(
      diagError(
        'skills-config-malformed-json',
        `invalid JSON in ${relativePath(ctx, filePath)}: ${message}`,
      ),
    )

    return null
  }
}

function parseSourceKey(
  value: string,
): { namespace: string; relativePath: string } | null {
  const reference = parseSkillReference(value)

  if (!reference) {
    return null
  }

  return {
    namespace: reference.repoName,
    relativePath: reference.value,
  }
}

function preferenceKeyForSkill({
  namespace,
  skillName,
}: {
  namespace: string
  skillName: string
}): string {
  return shortSkillReference({ repoName: namespace, skillName })
}

function preferenceKeyForSource(source: SkillSource): string {
  const parsed = parseSkillFile(
    fs.readFileSync(path.join(source.skillDir, 'SKILL.md'), 'utf8'),
  )

  return preferenceKeyForSkill({
    namespace: source.namespace,
    skillName: parsed.name || path.basename(source.skillDir),
  })
}

function preferenceKeysForSource(source: SkillSource): string[] {
  const parsed = parseSkillFile(
    fs.readFileSync(path.join(source.skillDir, 'SKILL.md'), 'utf8'),
  )

  return skillReferenceAliases({
    relativePath: parseSourceKey(source.source)?.relativePath || source.source,
    repoName: source.namespace,
    skillName: parsed.name || path.basename(source.skillDir),
  })
}

function skillSource({
  exposure,
  namespace,
  sourcePath,
  resolvedSourcePath,
  skillDir,
  source,
}: {
  exposure: SourceExposure
  namespace: string
  sourcePath: string
  resolvedSourcePath: string
  skillDir: string
  source: string
}): SkillSource {
  const parsed = parseSkillFile(
    fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'),
  )

  return {
    exposure,
    name: parsed.name || path.basename(skillDir),
    namespace,
    sourcePath,
    resolvedSourcePath,
    skillDir,
    skillsets: parsed.skillsets,
    source,
  }
}

function sourceKeysForSource(source: SkillSource): string[] {
  return [source.sourcePath, source.resolvedSourcePath]
}

/**
 * Computes the lock decision a skill should have for the current config policy.
 * Uses a single bestPolicyMatch pass against the fully merged policy, matching
 * the generator's effectiveEntry logic. The policy already includes user
 * preferences merged by resolvePolicy, so a separate user-preference lookup
 * is unnecessary.
 */
/** Recomputes expected enablement and match provenance for one lock entry. */
function expectedLockDecision({
  policy,
  skillName,
  skillsets,
  preferenceKeys,
  sourceKeys,
}: {
  policy: WorkspacePolicy
  preferenceKeys: string[]
  sourceKeys: string[]
  skillName: string
  skillsets: string[]
  userSkills: Record<string, unknown> | null
}): { enabled: unknown; matchedBy: string | null } {
  const policyMatch = bestPolicyMatch(
    policy.skills,
    skillName,
    preferenceKeys,
    skillsets,
    sourceKeys,
  )

  return {
    enabled: policyMatch
      ? preferenceValueToBoolean(policyMatch.enabled)
      : false,
    matchedBy: policyMatch ? `manifest:${policyMatch.pattern}` : null,
  }
}

function validateNoExtraKeys({
  allowedKeys,
  diagnostics,
  label,
  value,
}: {
  allowedKeys: string[]
  diagnostics: Diagnostic[]
  label: string
  value: Record<string, unknown>
}): void {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      diagnostics.push(
        diagError(
          'skills-config-unknown-key',
          `${label} has unknown key: ${key}`,
        ),
      )
    }
  }
}

/**
 * Validates a skill policy config: shape and preference key/value rules.
 */
function validatePolicy({
  ctx,
  diagnostics,
  policy,
  label = configLabel(ctx),
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  policy: unknown
  label?: string
}): void {
  if (!isPlainObject(policy)) {
    diagnostics.push(
      diagError('skills-policy-shape-root', `${label} must contain an object`),
    )

    return
  }

  validateNoExtraKeys({
    allowedKeys: [...userConfigAllowedKeys],
    diagnostics,
    label,
    value: policy,
  })

  validateSourcesObject({
    diagnostics,
    label: `${label} sources`,
    value: policy.sources,
  })
  validateSkillPreferenceObject({
    diagnostics,
    allowedValues: ['state'],
    keyPattern: defaultSkillPreferencePattern,
    keyPatternDescription:
      'a skill name, skillset:name, namespace:skill-name key, or wildcard',
    label: `${label} skills`,
    required: true,
    value: policy.skills,
  })
}

/** Validates both supported sources shapes: full agentplan { instructions, skills } and standalone { global, scoped }. */
function validateSourcesObject({
  diagnostics,
  label,
  value,
}: {
  diagnostics: Diagnostic[]
  label: string
  value: unknown
}): void {
  if (value === undefined) {
    return
  }

  if (!isPlainObject(value)) {
    diagnostics.push(
      diagError('skills-policy-sources-shape', `${label} must be an object`),
    )

    return
  }

  if ('instructions' in value || 'skills' in value || 'customAgents' in value) {
    // The full agentplan `sources` object. `customAgents` is owned by the
    // custom-agents surface, not the skills surface, but the skills doctor reads
    // the same top-level `sources` object, so it must accept the key rather than
    // flag it unknown. Its shape is validated by the custom-agents doctor.
    validateNoExtraKeys({
      allowedKeys: ['instructions', 'skills', 'customAgents'],
      diagnostics,
      label,
      value,
    })
    validateStringArray({
      diagnostics,
      label: `${label}.instructions`,
      pattern: /^[^\s]+$/,
      patternDescription: 'source path string',
      value: value.instructions,
    })
    validateSourcesObject({
      diagnostics,
      label: `${label}.skills`,
      value: value.skills,
    })

    return
  }

  validateNoExtraKeys({
    allowedKeys: ['global', 'scoped'],
    diagnostics,
    label,
    value,
  })
  validateStringArray({
    diagnostics,
    label: `${label}.global`,
    pattern: /^[^\s]+$/,
    patternDescription: 'source path string',
    value: value.global,
  })
  validateStringArray({
    diagnostics,
    label: `${label}.scoped`,
    pattern: /^[^\s]+$/,
    patternDescription: 'source path string',
    value: value.scoped,
  })
}

/** Validates string arrays such as `sources.global` while preserving all errors. */
function validateStringArray({
  diagnostics,
  label,
  pattern,
  patternDescription,
  value,
}: {
  diagnostics: Diagnostic[]
  label: string
  pattern: RegExp
  patternDescription: string
  value: unknown
}): void {
  if (value === undefined) {
    return
  }

  if (!Array.isArray(value)) {
    diagnostics.push(
      diagError(
        'skills-policy-string-array-shape',
        `${label} must be an array`,
      ),
    )

    return
  }

  const seen = new Set()

  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || !pattern.test(item)) {
      diagnostics.push(
        diagError(
          'skills-policy-string-array-item',
          `${label}[${index}] must be a ${patternDescription}`,
        ),
      )
      continue
    }

    if (seen.has(item)) {
      diagnostics.push(
        diagError(
          'skills-policy-string-array-duplicate',
          `${label} contains duplicate entry: ${item}`,
        ),
      )
    }

    seen.add(item)
  }
}

/** Extracts skill names that have a `file:` preference from the user config. */
function extractFilePreferences(
  userSkills: Record<string, unknown> | null,
): Set<string> {
  const result = new Set<string>()
  const skills =
    isPlainObject(userSkills) && isPlainObject(userSkills.skills)
      ? userSkills.skills
      : null

  if (skills) {
    for (const [key, value] of Object.entries(skills)) {
      if (typeof value === 'string' && value.startsWith('file:')) {
        result.add(key)
      }
    }
  }

  return result
}

/** Validates a preference map and explains both bad keys and bad state values. */
function validateSkillPreferenceObject({
  allowedValues = ['state'],
  diagnostics,
  keyPattern,
  keyPatternDescription,
  label,
  required,
  value,
}: {
  allowedValues?: Array<'boolean' | 'file' | 'state'>
  diagnostics: Diagnostic[]
  keyPattern: RegExp
  keyPatternDescription: string
  label: string
  required: boolean
  value: unknown
}): void {
  if (value === undefined) {
    if (required) {
      diagnostics.push(
        diagError(
          'skills-policy-preference-required',
          `${label} must be an object`,
        ),
      )
    }

    return
  }

  if (!isPlainObject(value)) {
    diagnostics.push(
      diagError('skills-policy-preference-shape', `${label} must be an object`),
    )

    return
  }

  const parts: string[] = []

  if (allowedValues.includes('boolean')) parts.push('boolean')
  if (allowedValues.includes('state')) parts.push('"enabled"', '"disabled"')
  if (allowedValues.includes('file')) parts.push('"file:<path>"')
  const valueDescription =
    parts.length <= 2
      ? parts.join(' or ')
      : `${parts.slice(0, -1).join(', ')}, or ${parts.at(-1)}`

  for (const [key, enabled] of Object.entries(value)) {
    if (!keyPattern.test(key)) {
      diagnostics.push(
        diagError(
          'skills-policy-preference-key',
          `${label}.${key} must be ${keyPatternDescription}`,
        ),
      )
    }

    const isValid =
      (allowedValues.includes('boolean') && typeof enabled === 'boolean') ||
      (allowedValues.includes('state') &&
        (enabled === 'enabled' || enabled === 'disabled')) ||
      (allowedValues.includes('file') &&
        typeof enabled === 'string' &&
        enabled.startsWith('file:'))

    if (!isValid) {
      diagnostics.push(
        diagError(
          'skills-policy-preference-value',
          `${label}.${key} must be ${valueDescription}`,
        ),
      )
    }

    // Mirror generator-side restrictions for file: preferences.
    if (
      allowedValues.includes('file') &&
      typeof enabled === 'string' &&
      enabled.startsWith('file:')
    ) {
      const filePath = enabled.slice('file:'.length)

      if (!filePath.trim()) {
        diagnostics.push(
          diagError(
            'skills-policy-file-empty-path',
            `${label}.${key}: file:<path> must include a non-empty path`,
          ),
        )
      } else if (filePath.startsWith('//')) {
        diagnostics.push(
          diagError(
            'skills-policy-file-url',
            `${label}.${key}: file:// URLs are not supported — use file:relative/path or file:/absolute/path`,
          ),
        )
      }

      if (key.includes(':') || key.includes('*')) {
        diagnostics.push(
          diagError(
            'skills-policy-file-selector',
            `${label}.${key}: file:<path> can only be used with a plain skill name, not selectors or wildcards`,
          ),
        )
      }
    }
  }
}

/** Validates the root config against the shared contract. */
function validateUserSkills({
  ctx,
  diagnostics,
  label,
  value,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  label: string
  value: unknown
}): void {
  if (!isPlainObject(value)) {
    diagnostics.push(
      diagError('skills-policy-user-shape', `${label} must contain an object`),
    )

    return
  }

  validateNoExtraKeys({
    allowedKeys: [...userConfigAllowedKeys],
    diagnostics,
    label,
    value,
  })
  validateSourcesObject({
    diagnostics,
    label: `${label} sources`,
    value: value.sources,
  })

  // `skills` is only required when the config does not extend a base that may
  // supply it. With `extends`, the resolved policy inherits from the base, so
  // the user's own file may legitimately omit `skills`. This matches how
  // `generate` resolves the policy through `resolvePolicy`.
  const hasExtends =
    typeof value.extends === 'string' ||
    (Array.isArray(value.extends) && value.extends.length > 0)

  validateSkillPreferenceObject({
    allowedValues: ['state', 'file'],
    diagnostics,
    keyPattern: userSkillPreferencePattern,
    keyPatternDescription:
      'a skill name, namespace:skill-name key, namespace:path source key, skillset:name, or wildcard',
    label: `${label} skills`,
    required: !hasExtends,
    value: value.skills,
  })
}

/** Resolves `extends` exactly like generation so stale locks are caught. */
function resolvePolicy({
  ctx,
  diagnostics,
  userSkills,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  userSkills: Record<string, unknown> | null
}): WorkspacePolicy {
  const extendsValue = userSkills?.extends
  const extendsPaths =
    extendsValue === undefined
      ? []
      : Array.isArray(extendsValue)
        ? extendsValue
        : [extendsValue]

  const merged: WorkspacePolicy = {}

  for (const extendsPath of extendsPaths) {
    if (typeof extendsPath !== 'string') {
      continue
    }

    const absolutePath = path.resolve(ctx.rootDir, extendsPath)
    const base = readOptionalJson<WorkspacePolicy>({
      ctx,
      diagnostics,
      filePath: absolutePath,
      label: `workspace skill base config ${extendsPath}`,
    })

    if (!isPlainObject(base)) {
      continue
    }

    validatePolicy({ ctx, diagnostics, policy: base, label: extendsPath })

    merged.sources = mergeSources(
      normalizeSources(merged.sources),
      base.sources,
    )

    if (isPlainObject(base.skills)) {
      merged.skills = { ...merged.skills, ...base.skills }
    }
  }

  const userSkillsObj = isPlainObject(userSkills?.skills)
    ? userSkills.skills
    : {}

  const userDeclaresUniversalDefault = '*' in userSkillsObj

  const mergedSkills = userDeclaresUniversalDefault
    ? { ...userSkillsObj }
    : { ...merged.skills, ...userSkillsObj }

  // Merge base + user sources first.
  let mergedSources = mergeSources(
    normalizeSources(merged.sources),
    userSkills?.sources,
  )

  // Inject package paths from file: preferences as implicit global sources.
  const implicitPaths = implicitSourcePathsFromFilePreferences(mergedSkills)

  if (implicitPaths.length > 0) {
    mergedSources = mergeSources(mergedSources, { global: implicitPaths })
  }

  return {
    sources: mergedSources,
    skills: mergedSkills,
  }
}

function validateBasicSchema({
  diagnostics,
  label,
  value,
}: {
  diagnostics: Diagnostic[]
  label: string
  value: unknown
}): void {
  if (!isPlainObject(value)) {
    diagnostics.push(
      diagError('skills-schema-shape-root', `${label} must contain an object`),
    )

    return
  }

  if (value.$schema !== 'https://json-schema.org/draft/2020-12/schema') {
    diagnostics.push(
      diagError(
        'skills-schema-draft-version',
        `${label} must declare JSON Schema draft 2020-12`,
      ),
    )
  }

  if (value.type !== 'object') {
    diagnostics.push(
      diagError(
        'skills-schema-type-mismatch',
        `${label} must validate a JSON object`,
      ),
    )
  }
}

/**
 * Re-discovers the source skill set that should be represented in the lock.
 * This mirrors generation without writing files, so validation can catch stale
 * lock entries, missing discovered sources, and stale source references.
 */
function discoverSources({
  ctx,
  policy,
}: {
  ctx: ValidatorContext
  policy: WorkspacePolicy
}): Map<string, SkillSource> {
  const sources = new Map<string, SkillSource>()

  const configuredSources = normalizeSources(policy.sources)
  const sourceGroups: Array<{
    exposure: SourceExposure
    sourcePaths: string[]
  }> = [
    { exposure: 'global', sourcePaths: configuredSources.global },
    { exposure: 'scoped', sourcePaths: configuredSources.scoped },
  ]

  for (const { exposure, sourcePaths } of sourceGroups) {
    for (const sourcePath of sourcePaths) {
      const resolvedDirs = resolveSourcePath(ctx, sourcePath)

      for (const resolvedDir of resolvedDirs) {
        const owner = sourceOwner(ctx, resolvedDir, exposure)

        for (const skillDir of listSkillDirectories(resolvedDir)) {
          const relativeSkillPath = normalizedRelativePath(
            path.relative(owner.namespaceRoot, skillDir),
          )

          const key = sourceKey(owner.namespace, relativeSkillPath)

          if (sources.has(key)) {
            continue
          }

          sources.set(
            key,
            skillSource({
              exposure: owner.exposure,
              namespace: owner.namespace,
              sourcePath,
              resolvedSourcePath: normalizedRelativePath(
                path.relative(ctx.rootDir, resolvedDir),
              ),
              source: key,
              skillDir,
            }),
          )
        }
      }
    }
  }

  return sources
}

/**
 * Checks that the generated local autocomplete schema reflects this checkout's
 * resolved skill names and namespace wildcard groups.
 */
function validateUserSchemaAgainstLock({
  ctx,
  diagnostics,
  filePreferences,
  lock,
  sources,
  userSchema,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  filePreferences: Set<string>
  lock: SkillLock
  sources: Map<string, SkillSource>
  userSchema: unknown
}): void {
  if (!isPlainObject(userSchema) || !Array.isArray(lock.skills)) {
    return
  }

  // A drifted or partial generated schema is a regeneration prompt, not a
  // verification failure: the lock can still be regenerated, so these are
  // warnings (exit 0). Pre-refactor this was encoded by aliasing the
  // function's `errors` accumulator onto the warnings array at the call site;
  // the unified pipeline makes the severity explicit here instead.
  const schemaFix = {
    kind: 'run' as const,
    command: 'agentplan skills generate',
  }

  const schema = userSchema as UserSkillSchema
  const skillsSchema = schema.properties?.skills

  if (!isPlainObject(skillsSchema)) {
    diagnostics.push(
      diagWarning(
        'skills-schema-missing-skills-property',
        `${schemaLabel(ctx)} must define properties.skills`,
        { fix: schemaFix },
      ),
    )

    return
  }

  const preferenceSchema = skillsSchema as SkillPreferencePropertiesSchema

  if (
    preferenceSchema.propertyNames?.pattern !== skillPreferenceKeyPatternSource
  ) {
    diagnostics.push(
      diagWarning(
        'skills-schema-missing-constraints',
        `${schemaLabel(ctx)} must constrain skill preference keys`,
        { fix: schemaFix },
      ),
    )
  }

  const properties = preferenceSchema.properties || {}

  if (!isPlainObject(properties)) {
    diagnostics.push(
      diagWarning(
        'skills-schema-properties-shape',
        `${schemaLabel(ctx)} properties.skills.properties must be an object`,
        { fix: schemaFix },
      ),
    )

    return
  }

  for (const skill of lock.skills) {
    if (!isPlainObject(skill) || typeof skill.name !== 'string') {
      continue
    }

    // Skills pinned by file: preferences use the skill name itself as the
    // preference key and their source won't appear in discovered sources.
    if (filePreferences.has(skill.name)) {
      const property = properties[skill.name]

      if (!isUserPreferenceSchemaProperty(property)) {
        diagnostics.push(
          diagWarning(
            'skills-schema-missing-skill-autocomplete',
            `${schemaLabel(ctx)} is missing preference autocomplete for ${skill.name}`,
            { source: skill.name, fix: schemaFix },
          ),
        )
      }

      continue
    }

    const sourceKeyText =
      typeof skill.source === 'string' ? skill.source : undefined

    const source = sourceKeyText ? sources.get(sourceKeyText) : undefined
    const preferenceKey = source ? preferenceKeyForSource(source) : null
    const property = preferenceKey ? properties[preferenceKey] : undefined

    if (!isUserPreferenceSchemaProperty(property)) {
      const label = preferenceKey || sourceKeyText

      diagnostics.push(
        diagWarning(
          'skills-schema-missing-preference-autocomplete',
          `${schemaLabel(ctx)} is missing preference autocomplete for ${label}`,
          { source: label, fix: schemaFix },
        ),
      )
    }
  }

  const expectedWildcards = new Set(['*'])

  for (const skill of lock.skills) {
    if (!isPlainObject(skill) || typeof skill.source !== 'string') {
      continue
    }

    const parsed = parseSourceKey(skill.source)

    if (parsed?.namespace) {
      expectedWildcards.add(`${parsed.namespace}:*`)
    }
  }

  for (const wildcard of expectedWildcards) {
    const property = properties[wildcard]

    if (!isUserPreferenceSchemaProperty(property)) {
      diagnostics.push(
        diagWarning(
          'skills-schema-missing-wildcard-autocomplete',
          `${schemaLabel(ctx)} is missing wildcard preference autocomplete for ${wildcard}`,
          { source: wildcard, fix: schemaFix },
        ),
      )
    }
  }
}

/**
 * Validates a source `SKILL.md` and returns the public name/scope expected in
 * the lock after applying any source-specific policy override.
 */
function validateSourceSkill({
  ctx,
  diagnostics,
  source,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  source: SkillSource
}): SkillSource & { name: string } {
  const reservedFiles = reservedInstructionFilesInPackage(source.skillDir)

  if (reservedFiles.length > 0) {
    diagnostics.push(
      ...reservedInstructionFileDiagnostics({
        code: 'skills-reserved-instruction-file',
        packagePath: normalizedRelativePath(
          path.relative(ctx.rootDir, source.skillDir),
        ),
        reservedFiles,
      }),
    )
  }

  const skillFile = path.join(source.skillDir, 'SKILL.md')
  const parsed = parseSkillFile(fs.readFileSync(skillFile, 'utf8'))
  const sourceSkillName = parsed.name || path.basename(source.skillDir)
  const publicName =
    source.exposure === 'global'
      ? sourceSkillName
      : publicNameForFolderScopedSkill(source.namespace, sourceSkillName)

  // Frontmatter problems read here are *drift warnings*: the lock was valid
  // when written, the on-disk SKILL.md has changed since. They never block
  // verification (the lock can still be regenerated), and reads from
  // validateLockCoversSources rely on this severity to keep status 0 when
  // the only finding is drifted frontmatter.
  const fixHint = {
    kind: 'edit' as const,
    path: relativePath(ctx, skillFile),
    instruction:
      'fix the SKILL.md frontmatter then rerun agentplan skills generate',
  }

  if (!parsed.name) {
    diagnostics.push(
      diagWarning(
        'skills-frontmatter-missing-name',
        `${relativePath(ctx, skillFile)} must declare frontmatter name`,
        { source: relativePath(ctx, skillFile), fix: fixHint },
      ),
    )
  } else if (!skillNamePattern.test(parsed.name)) {
    diagnostics.push(
      diagWarning(
        'skills-frontmatter-invalid-name',
        `${relativePath(ctx, skillFile)} frontmatter name must be a skill name`,
        { source: relativePath(ctx, skillFile), fix: fixHint },
      ),
    )
  }

  if (!parsed.description) {
    diagnostics.push(
      diagWarning(
        'skills-frontmatter-missing-description',
        `${relativePath(ctx, skillFile)} must declare frontmatter description`,
        { source: relativePath(ctx, skillFile), fix: fixHint },
      ),
    )
  } else if (typeof parsed.description !== 'string') {
    diagnostics.push(
      diagWarning(
        'skills-frontmatter-invalid-description',
        `${relativePath(ctx, skillFile)} frontmatter description must be a string`,
        { source: relativePath(ctx, skillFile), fix: fixHint },
      ),
    )
  }

  if (!parsed.body.trim()) {
    diagnostics.push(
      diagWarning(
        'skills-frontmatter-missing-body',
        `${relativePath(ctx, skillFile)} must contain body instructions`,
        { source: relativePath(ctx, skillFile), fix: fixHint },
      ),
    )
  }

  return { ...source, name: publicName }
}

/** Validates one lock entry and returns its source key when usable for coverage checks. */
function validateLockEntry({
  ctx,
  diagnostics,
  index,
  policy,
  seen,
  skill,
  sources,
  userSkills,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  index: number
  policy: WorkspacePolicy
  seen: { names: Set<string>; previousName: string; sources: Set<string> }
  skill: unknown
  sources: Map<string, SkillSource>
  userSkills: Record<string, unknown> | null
}): string | null {
  const label = `${lockLabel(ctx)} skills[${index}]`

  if (!isPlainObject(skill)) {
    diagnostics.push(
      diagError('skills-lock-entry-shape', `${label} must be an object`),
    )

    return null
  }

  validateNoExtraKeys({
    allowedKeys: [
      'name',
      'namespace',
      'source',
      'sourcePath',
      'enabled',
      'materialization',
      'matchedBy',
      'skillsets',
      'note',
    ],
    diagnostics,
    label,
    value: skill,
  })
  validateLockEntryName({ ctx, diagnostics, label, seen, skill })
  validateLockEntrySource({ ctx, diagnostics, label, seen, skill })
  validateLockEntryFields({ diagnostics, label, skill })
  validateLockEntryDecision({
    diagnostics,
    label,
    policy,
    skill,
    sources,
    userSkills,
  })

  return typeof skill.source === 'string' &&
    concreteSourcePattern.test(skill.source)
    ? skill.source
    : null
}

/** Checks public name syntax, uniqueness, and lock sorting guarantees. */
function validateLockEntryName({
  ctx,
  diagnostics,
  label,
  seen,
  skill,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  label: string
  seen: { names: Set<string>; previousName: string }
  skill: LockSkill
}): void {
  if (typeof skill.name !== 'string' || !skillNamePattern.test(skill.name)) {
    diagnostics.push(
      diagError(
        'skills-lock-invalid-name',
        `${label}.name must be a skill name`,
      ),
    )

    return
  }

  if (seen.names.has(skill.name)) {
    diagnostics.push(
      diagError(
        'skills-lock-duplicate-name',
        `${lockLabel(ctx)} contains duplicate skill name: ${skill.name}`,
      ),
    )
  }

  seen.names.add(skill.name)

  if (seen.previousName && skill.name.localeCompare(seen.previousName) < 0) {
    diagnostics.push(
      diagError(
        'skills-lock-sort-order',
        `${lockLabel(ctx)} skills must be sorted by name`,
      ),
    )
  }

  seen.previousName = skill.name
}

/** Checks that source identity is concrete and unique across the lock. */
function validateLockEntrySource({
  ctx,
  diagnostics,
  label,
  seen,
  skill,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  label: string
  seen: { sources: Set<string> }
  skill: LockSkill
}): void {
  if (
    typeof skill.source !== 'string' ||
    !concreteSourcePattern.test(skill.source)
  ) {
    diagnostics.push(
      diagError(
        'skills-lock-source-shape',
        `${label}.source must be a concrete namespace:path string`,
      ),
    )

    return
  }

  if (seen.sources.has(skill.source)) {
    diagnostics.push(
      diagError(
        'skills-lock-duplicate-source',
        `${lockLabel(ctx)} contains duplicate source: ${skill.source}`,
      ),
    )
  }

  seen.sources.add(skill.source)
}

/** Validates simple scalar fields that should not require discovery context. */
function validateLockEntryFields({
  diagnostics,
  label,
  skill,
}: {
  diagnostics: Diagnostic[]
  label: string
  skill: LockSkill
}): void {
  if (typeof skill.enabled !== 'boolean') {
    diagnostics.push(
      diagError(
        'skills-lock-enabled-shape',
        `${label}.enabled must be boolean`,
      ),
    )
  }

  if (skill.matchedBy !== undefined && typeof skill.matchedBy !== 'string') {
    diagnostics.push(
      diagError(
        'skills-lock-matched-by-shape',
        `${label}.matchedBy must be a string`,
      ),
    )
  }

  if (skill.sourcePath !== undefined && typeof skill.sourcePath !== 'string') {
    diagnostics.push(
      diagError(
        'skills-lock-source-path-shape',
        `${label}.sourcePath must be a string`,
      ),
    )
  }

  if (
    skill.materialization !== undefined &&
    skill.materialization !== 'linked' &&
    skill.materialization !== 'proxied'
  ) {
    diagnostics.push(
      diagError(
        'skills-lock-materialization-shape',
        `${label}.materialization must be linked or proxied`,
      ),
    )
  }

  if (skill.note !== undefined && typeof skill.note !== 'string') {
    diagnostics.push(
      diagError('skills-lock-note-shape', `${label}.note must be a string`),
    )
  }
}

/** Ensures lock enablement and `matchedBy` still match current policy resolution. */
function validateLockEntryDecision({
  diagnostics,
  label,
  policy,
  skill,
  sources,
  userSkills,
}: {
  diagnostics: Diagnostic[]
  label: string
  policy: WorkspacePolicy
  skill: LockSkill
  sources: Map<string, SkillSource>
  userSkills: Record<string, unknown> | null
}): void {
  if (typeof skill.name !== 'string' || !skillNamePattern.test(skill.name)) {
    return
  }

  if (typeof skill.source !== 'string') {
    return
  }

  const source = sources.get(skill.source)

  if (!source) {
    return
  }

  const expectedMaterialization = runtimeMaterializationForExposure(
    source.exposure,
  )

  if (skill.materialization !== expectedMaterialization) {
    diagnostics.push(
      diagError(
        'skills-lock-materialization-mismatch',
        `${label}.materialization must be ${expectedMaterialization} for ${skill.source}`,
      ),
    )
  }

  const preferenceKeys = preferenceKeysForSource(source)
  const sourceKeys = sourceKeysForSource(source)
  const { skillsets } = source
  const expectedDecision = expectedLockDecision({
    policy,
    preferenceKeys,
    sourceKeys,
    skillName: skill.name,
    skillsets,
    userSkills,
  })

  if (skill.enabled !== expectedDecision.enabled) {
    diagnostics.push(
      diagError(
        'skills-lock-decision-enabled',
        `${label}.enabled must be ${expectedDecision.enabled}`,
      ),
    )
  }

  if (
    source &&
    expectedDecision.matchedBy &&
    skill.matchedBy !== expectedDecision.matchedBy
  ) {
    diagnostics.push(
      diagError(
        'skills-lock-decision-matched-by',
        `${label}.matchedBy must be ${expectedDecision.matchedBy}`,
      ),
    )
  }

  if (source && !expectedDecision.matchedBy && skill.matchedBy !== undefined) {
    diagnostics.push(
      diagError(
        'skills-lock-decision-matched-by-omitted',
        `${label}.matchedBy must be omitted`,
      ),
    )
  }
}

/** Compares discovered sources against lock coverage and reports drift as warnings. */
function validateLockCoversSources({
  ctx,
  diagnostics,
  filePreferences,
  lockBySource,
  sources,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  filePreferences: Set<string>
  lockBySource: Map<string, LockSkill>
  sources: Map<string, SkillSource>
}): void {
  for (const [sourceKeyValue, source] of sources.entries()) {
    const expected = validateSourceSkill({ ctx, diagnostics, source })
    const locked = lockBySource.get(sourceKeyValue)

    if (!locked) {
      // A file: preference intentionally replaces the discovered source in the
      // lock, so its absence is expected rather than a drift warning.
      if (filePreferences.has(expected.name)) continue
      diagnostics.push(
        diagWarning(
          'skills-lock-source-missing',
          `${lockLabel(ctx)} is missing discovered source: ${sourceKeyValue}`,
        ),
      )
      continue
    }

    if (locked.name !== expected.name) {
      diagnostics.push(
        diagWarning(
          'skills-lock-source-name-mismatch',
          `${lockLabel(ctx)} source ${sourceKeyValue} has name ${locked.name}, expected ${expected.name}`,
        ),
      )
    }
  }

  for (const [sourceKeyValue, locked] of lockBySource.entries()) {
    if (!sources.has(sourceKeyValue)) {
      // Lock entries from file: preferences won't appear in discovered sources.
      if (typeof locked.name === 'string' && filePreferences.has(locked.name)) {
        continue
      }

      diagnostics.push(
        diagWarning(
          'skills-lock-source-unknown',
          `${lockLabel(ctx)} contains unknown source: ${sourceKeyValue}`,
        ),
      )
    }
  }
}

/**
 * Validates `agentplan.lock.json` as both a schema and a consistency artifact. It
 * must describe exactly the discovered sources, sorted by public name, with
 * enablement decisions matching current policy and user preferences.
 */
function validateLock({
  ctx,
  diagnostics,
  filePreferences,
  lock,
  policy,
  sources,
  userSkills,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  filePreferences: Set<string>
  lock: unknown
  policy: WorkspacePolicy
  sources: Map<string, SkillSource>
  userSkills: Record<string, unknown> | null
}): Map<string, LockSkill> {
  if (!isPlainObject(lock)) {
    diagnostics.push(
      diagError(
        'skills-lock-root-shape',
        `${lockLabel(ctx)} must contain an object`,
      ),
    )

    return new Map()
  }

  // The lock is derived, per-checkout state. Unknown top-level keys or a
  // different schema version mean it was written by a different agentplan
  // version (e.g. after a branch switch). That is stale state with a known
  // remedy, so report it as a warning instead of hard-failing verify.
  const lockAllowedKeys = [
    'schemaVersion',
    'instructions',
    'harnesses',
    'artifacts',
    'mcp',
    'skills',
  ]

  for (const key of Object.keys(lock)) {
    if (!lockAllowedKeys.includes(key)) {
      diagnostics.push(
        diagWarning(
          'skills-lock-unknown-key',
          `${lockLabel(ctx)} has unknown key: ${key}; it was likely written by a different agentplan version, rerun agentplan generate`,
        ),
      )
    }
  }

  if (lock.schemaVersion !== 1) {
    diagnostics.push(
      diagWarning(
        'skills-lock-schema-version',
        `${lockLabel(ctx)} schemaVersion is not 1; it was likely written by a different agentplan version, rerun agentplan generate`,
      ),
    )

    return new Map()
  }

  if (!Array.isArray(lock.skills)) {
    diagnostics.push(
      diagError(
        'skills-lock-skills-shape',
        `${lockLabel(ctx)} skills must be an array`,
      ),
    )

    return new Map()
  }

  const lockBySource = new Map<string, LockSkill>()
  const seen = {
    names: new Set<string>(),
    sources: new Set<string>(),
    previousName: '',
  }

  for (const [index, skill] of lock.skills.entries()) {
    const source = validateLockEntry({
      ctx,
      diagnostics,
      index,
      policy,
      seen,
      skill,
      sources,
      userSkills,
    })

    if (!source) {
      continue
    }

    lockBySource.set(source, skill)
  }

  validateLockCoversSources({
    ctx,
    diagnostics,
    filePreferences,
    lockBySource,
    sources,
  })

  return lockBySource
}

/**
 * Cross-checks skill bookkeeping against the unified ownership ledger: every
 * enabled skill with a discovered source must have a `skill:` entry in the
 * lock's artifacts section. Disk state for those entries (missing, diverged,
 * retargeted) is judged once for all surfaces by the instructions verifier;
 * this validator no longer inspects the runtime directories itself.
 */
function validateManagedRuntimeSkills({
  ctx,
  diagnostics,
  lock,
  sources,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  lock: Record<string, unknown>
  sources: Map<string, SkillSource>
}): void {
  if (!Array.isArray(lock.skills)) {
    return
  }

  const ownedIds = new Set(
    parseOwnedArtifacts(lock.artifacts).map((entry) => entry.id),
  )

  for (const skill of lock.skills as LockSkill[]) {
    if (!skill.enabled || typeof skill.name !== 'string') continue
    const source =
      typeof skill.source === 'string' ? sources.get(skill.source) : undefined

    if (!source) {
      continue
    }

    const runtimeName = runtimeDirectoryName(skill.name)

    if (!ownedIds.has(`skill:${runtimeName}`)) {
      // Pre-ledger runtimes (or a lock rewritten by an older version) lack
      // ownership records; the next generate adopts and records them.
      diagnostics.push(
        diagWarning(
          'skills-runtime-missing-ownership',
          `${lockLabel(ctx)} has no ownership record for skill ${skill.name}; rerun agentplan generate`,
        ),
      )
      continue
    }

    // The ledger proves only the generated SKILL.md. Anything else inside a
    // proxied package directory drifted in from outside Agentplan and would
    // be invisible to the artifact verifier, so it is flagged here.
    if (source.exposure !== 'global') {
      const runtimeDir = path.join(ctx.rootDir, '.agents/skills', runtimeName)
      let entries: string[]

      try {
        entries = fs.readdirSync(runtimeDir)
      } catch {
        continue
      }

      for (const entry of entries) {
        if (entry !== 'SKILL.md') {
          diagnostics.push(
            diagError(
              'skills-runtime-proxy-unexpected-entry',
              `${relativePath(ctx, path.join(runtimeDir, entry))} is not expected in a generated proxy skill package`,
            ),
          )
        }
      }
    }
  }
}

/**
 * Runs all skill-surface validation checks for one workspace root.
 * Returns collected validation data so callers can decide how to report it.
 */
function doctorSkills(options: ValidatorOptions): DoctorSkillsResult {
  const configPath = path.resolve(options.configPath)
  const ctx: ValidatorContext = {
    rootDir: path.dirname(configPath),
    paths: {
      userSkills: configPath,
      userSchema: siblingGeneratedPath(configPath, 'schema.json'),
      lock: siblingGeneratedPath(configPath, 'lock.json'),
    },
  }

  const diagnostics: Diagnostic[] = []
  const userSkills =
    options.preloadedConfig !== undefined
      ? options.preloadedConfig
      : readOptionalJsonc<Record<string, unknown>>({
          ctx,
          diagnostics,
          filePath: ctx.paths.userSkills,
          label: `root ${configLabel(ctx)}`,
        })

  const userSchema =
    options.preloadedSchema !== undefined
      ? options.preloadedSchema
      : readOptionalJson<Record<string, unknown>>({
          ctx,
          diagnostics,
          filePath: ctx.paths.userSchema,
          label: `generated root ${schemaLabel(ctx)}`,
        })

  const lock =
    options.preloadedLock !== undefined
      ? options.preloadedLock
      : readOptionalJson<Record<string, unknown>>({
          ctx,
          diagnostics,
          filePath: ctx.paths.lock,
          label: lockLabel(ctx),
        })

  if (userSchema) {
    validateBasicSchema({
      diagnostics,
      label: schemaLabel(ctx),
      value: userSchema,
    })
  }

  if (userSkills) {
    validateUserSkills({
      ctx,
      diagnostics,
      label: configLabel(ctx),
      value: userSkills,
    })
  }

  const policy = userSkills
    ? resolvePolicy({ ctx, diagnostics, userSkills })
    : null

  const sources = policy
    ? discoverSources({ ctx, policy })
    : new Map<string, SkillSource>()

  // Collect skill names pinned by file: preferences so downstream checks can
  // skip expected mismatches between discovered and lock sources.
  const filePreferences = extractFilePreferences(userSkills)

  if (policy && lock) {
    validateLock({
      ctx,
      diagnostics,
      filePreferences,
      lock,
      policy,
      sources,
      userSkills,
    })
    validateManagedRuntimeSkills({ ctx, diagnostics, lock, sources })
  }

  if (userSchema && lock) {
    validateUserSchemaAgainstLock({
      ctx,
      diagnostics,
      filePreferences,
      lock,
      sources,
      userSchema,
    })
  }

  return { diagnostics }
}

export { doctorSkills }
