#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'

import { parseJsonc } from '../jsonc.ts'
import { normalizedRelativePath, siblingGeneratedPath } from '../paths.ts'
import {
  MANAGED_MARKER,
  type ManagedRuntimeMarker,
  managedPackageHash,
} from '../managed-packages.ts'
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
  type SkillContext,
  type SourceExposure,
} from './skill-helpers.ts'
import {
  concreteSkillSourcePattern,
  parseSkillReference,
  shortSkillReference,
  skillReferenceAliases,
} from './skill-references.ts'
import {
  generatedProxyPointer,
  generatedProxyShapeMatches,
  generatedProxySourcePathMatches,
} from './runtime-skill-state.ts'
import {
  skillPreferenceKeyPatternSource,
  userConfigAllowedKeys,
} from '../user-config-contract.ts'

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

/** Collected errors and warnings from skill verification. */
type VerifySkillsResult = {
  errors: string[]
  warnings: string[]
}

/** Parsed lockfile shape before per-entry validation. */
type SkillLock = {
  schemaVersion?: unknown
  skills?: unknown
}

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

function readManagedRuntimeMarker(
  markerPath: string,
): ManagedRuntimeMarker | null {
  if (!fs.existsSync(markerPath)) {
    return null
  }

  try {
    return JSON.parse(
      fs.readFileSync(markerPath, 'utf8'),
    ) as ManagedRuntimeMarker
  } catch {
    return null
  }
}

function runtimePathIsSymlink(runtimePath: string): boolean {
  try {
    return fs.lstatSync(runtimePath).isSymbolicLink()
  } catch {
    return false
  }
}

/** Verifies that linked runtime packages are symlinked package directories. */
function validateStandaloneRuntimeLink({
  ctx,
  errors,
  runtimePath,
  source,
}: {
  ctx: ValidatorContext
  errors: string[]
  runtimePath: string
  source: SkillSource
}): boolean {
  let linkTarget: string
  try {
    const stats = fs.lstatSync(runtimePath)
    if (!stats.isSymbolicLink()) {
      return false
    }
    linkTarget = fs.readlinkSync(runtimePath)
  } catch {
    errors.push(
      `${relativePath(ctx, runtimePath)} must symlink to ${relativePath(ctx, source.skillDir)}`,
    )
    return true
  }

  const resolvedTarget = path.resolve(path.dirname(runtimePath), linkTarget)
  if (resolvedTarget !== source.skillDir) {
    errors.push(
      `${relativePath(ctx, runtimePath)} must symlink to ${relativePath(ctx, source.skillDir)}`,
    )
  }
  return true
}

function validateGeneratedProxyPackage({
  ctx,
  errors,
  runtimePath,
}: {
  ctx: ValidatorContext
  errors: string[]
  runtimePath: string
}): void {
  for (const entry of fs.readdirSync(runtimePath)) {
    if (entry !== 'SKILL.md') {
      errors.push(
        `${relativePath(ctx, path.join(runtimePath, entry))} is not expected in a generated proxy skill package`,
      )
    }
  }
}

function hasGeneratedScopedProxyShape({
  content,
  parsed,
  skill,
  source,
}: {
  content: string
  parsed: ReturnType<typeof parseSkillFile>
  skill: LockSkill
  source: SkillSource
}): boolean {
  if (typeof skill.name !== 'string') {
    return false
  }

  return generatedProxyShapeMatches({
    content,
    expectedName: skill.name,
    expectedNamespace: source.namespace,
  })
}

function validateLegacyManagedMarker({
  ctx,
  errors,
  marker,
  runtimePath,
  source,
}: {
  ctx: ValidatorContext
  errors: string[]
  marker: ManagedRuntimeMarker
  runtimePath: string
  source: SkillSource
}): void {
  // TODO(agentplan): remove once marker-based runtime packages from the old
  // materialization model are no longer expected in user workspaces.
  const expectedPackageHash =
    source.exposure === 'global'
      ? managedPackageHash(source.skillDir)
      : managedPackageHash(runtimePath)
  if (
    marker.schemaVersion !== 1 ||
    marker.packageSha256 !== expectedPackageHash
  ) {
    errors.push(
      `${relativePath(ctx, runtimePath)} is stale compared with its managed skill marker`,
    )
  }
}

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
  errors,
  filePath,
  label,
  warnings,
}: {
  ctx: ValidatorContext
  errors: string[]
  filePath: string
  label: string
  warnings: string[]
}): T | null {
  if (!fs.existsSync(filePath)) {
    warnings.push(`missing ${label}: ${relativePath(ctx, filePath)}`)
    return null
  }

  try {
    return parseJsonc<T>(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    errors.push(`invalid JSONC in ${relativePath(ctx, filePath)}: ${message}`)
    return null
  }
}

function readOptionalJson<T>({
  ctx,
  errors,
  filePath,
  label,
  warnings,
}: {
  ctx: ValidatorContext
  errors: string[]
  filePath: string
  label: string
  warnings: string[]
}): T | null {
  if (!fs.existsSync(filePath)) {
    warnings.push(`missing ${label}: ${relativePath(ctx, filePath)}`)
    return null
  }

  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    errors.push(`invalid JSON in ${relativePath(ctx, filePath)}: ${message}`)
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
  errors,
  label,
  value,
}: {
  allowedKeys: string[]
  errors: string[]
  label: string
  value: Record<string, unknown>
}): void {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      errors.push(`${label} has unknown key: ${key}`)
    }
  }
}

/**
 * Validates a skill policy config: shape and preference key/value rules.
 */
function validatePolicy({
  ctx,
  errors,
  policy,
  label = configLabel(ctx),
}: {
  ctx: ValidatorContext
  errors: string[]
  policy: unknown
  label?: string
}): void {
  if (!isPlainObject(policy)) {
    errors.push(`${label} must contain an object`)
    return
  }

  validateNoExtraKeys({
    allowedKeys: [...userConfigAllowedKeys],
    errors,
    label,
    value: policy,
  })

  validateSourcesObject({
    errors,
    label: `${label} sources`,
    value: policy.sources,
  })
  validateSkillPreferenceObject({
    errors,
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
  errors,
  label,
  value,
}: {
  errors: string[]
  label: string
  value: unknown
}): void {
  if (value === undefined) {
    return
  }
  if (!isPlainObject(value)) {
    errors.push(`${label} must be an object`)
    return
  }

  if ('instructions' in value || 'skills' in value) {
    validateNoExtraKeys({
      allowedKeys: ['instructions', 'skills'],
      errors,
      label,
      value,
    })
    validateStringArray({
      errors,
      label: `${label}.instructions`,
      pattern: /^[^\s]+$/,
      patternDescription: 'source path string',
      value: value.instructions,
    })
    validateSourcesObject({
      errors,
      label: `${label}.skills`,
      value: value.skills,
    })
    return
  }

  validateNoExtraKeys({
    allowedKeys: ['global', 'scoped'],
    errors,
    label,
    value,
  })
  validateStringArray({
    errors,
    label: `${label}.global`,
    pattern: /^[^\s]+$/,
    patternDescription: 'source path string',
    value: value.global,
  })
  validateStringArray({
    errors,
    label: `${label}.scoped`,
    pattern: /^[^\s]+$/,
    patternDescription: 'source path string',
    value: value.scoped,
  })
}

/** Validates string arrays such as `sources.global` while preserving all errors. */
function validateStringArray({
  errors,
  label,
  pattern,
  patternDescription,
  value,
}: {
  errors: string[]
  label: string
  pattern: RegExp
  patternDescription: string
  value: unknown
}): void {
  if (value === undefined) {
    return
  }
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array`)
    return
  }

  const seen = new Set()
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || !pattern.test(item)) {
      errors.push(`${label}[${index}] must be a ${patternDescription}`)
      continue
    }
    if (seen.has(item)) {
      errors.push(`${label} contains duplicate entry: ${item}`)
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
  errors,
  keyPattern,
  keyPatternDescription,
  label,
  required,
  value,
}: {
  allowedValues?: Array<'boolean' | 'file' | 'state'>
  errors: string[]
  keyPattern: RegExp
  keyPatternDescription: string
  label: string
  required: boolean
  value: unknown
}): void {
  if (value === undefined) {
    if (required) {
      errors.push(`${label} must be an object`)
    }
    return
  }
  if (!isPlainObject(value)) {
    errors.push(`${label} must be an object`)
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
      errors.push(`${label}.${key} must be ${keyPatternDescription}`)
    }
    const isValid =
      (allowedValues.includes('boolean') && typeof enabled === 'boolean') ||
      (allowedValues.includes('state') &&
        (enabled === 'enabled' || enabled === 'disabled')) ||
      (allowedValues.includes('file') &&
        typeof enabled === 'string' &&
        enabled.startsWith('file:'))
    if (!isValid) {
      errors.push(`${label}.${key} must be ${valueDescription}`)
    }

    // Mirror generator-side restrictions for file: preferences.
    if (
      allowedValues.includes('file') &&
      typeof enabled === 'string' &&
      enabled.startsWith('file:')
    ) {
      const filePath = enabled.slice('file:'.length)
      if (!filePath.trim()) {
        errors.push(
          `${label}.${key}: file:<path> must include a non-empty path`,
        )
      } else if (filePath.startsWith('//')) {
        errors.push(
          `${label}.${key}: file:// URLs are not supported — use file:relative/path or file:/absolute/path`,
        )
      }
      if (key.includes(':') || key.includes('*')) {
        errors.push(
          `${label}.${key}: file:<path> can only be used with a plain skill name, not selectors or wildcards`,
        )
      }
    }
  }
}

/** Validates the root config against the shared contract. */
function validateUserSkills({
  ctx,
  errors,
  label,
  value,
}: {
  ctx: ValidatorContext
  errors: string[]
  label: string
  value: unknown
}): void {
  if (!isPlainObject(value)) {
    errors.push(`${label} must contain an object`)
    return
  }

  validateNoExtraKeys({
    allowedKeys: [...userConfigAllowedKeys],
    errors,
    label,
    value,
  })
  validateSourcesObject({
    errors,
    label: `${label} sources`,
    value: value.sources,
  })
  validateSkillPreferenceObject({
    allowedValues: ['state', 'file'],
    errors,
    keyPattern: userSkillPreferencePattern,
    keyPatternDescription:
      'a skill name, namespace:skill-name key, namespace:path source key, skillset:name, or wildcard',
    label: `${label} skills`,
    required: true,
    value: value.skills,
  })
}

/** Resolves `extends` exactly like generation so stale locks are caught. */
function resolvePolicy({
  ctx,
  errors,
  userSkills,
}: {
  ctx: ValidatorContext
  errors: string[]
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
      errors,
      filePath: absolutePath,
      label: `workspace skill base config ${extendsPath}`,
      warnings: [],
    })

    if (!isPlainObject(base)) {
      continue
    }

    validatePolicy({ ctx, errors, policy: base, label: extendsPath })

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
  errors,
  label,
  value,
}: {
  errors: string[]
  label: string
  value: unknown
}): void {
  if (!isPlainObject(value)) {
    errors.push(`${label} must contain an object`)
    return
  }
  if (value.$schema !== 'https://json-schema.org/draft/2020-12/schema') {
    errors.push(`${label} must declare JSON Schema draft 2020-12`)
  }
  if (value.type !== 'object') {
    errors.push(`${label} must validate a JSON object`)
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
  errors,
  filePreferences,
  lock,
  sources,
  userSchema,
}: {
  ctx: ValidatorContext
  errors: string[]
  filePreferences: Set<string>
  lock: SkillLock
  sources: Map<string, SkillSource>
  userSchema: unknown
}): void {
  if (!isPlainObject(userSchema) || !Array.isArray(lock.skills)) {
    return
  }

  const schema = userSchema as UserSkillSchema
  const skillsSchema = schema.properties?.skills
  if (!isPlainObject(skillsSchema)) {
    errors.push(`${schemaLabel(ctx)} must define properties.skills`)
    return
  }

  const preferenceSchema = skillsSchema as SkillPreferencePropertiesSchema
  if (
    preferenceSchema.propertyNames?.pattern !== skillPreferenceKeyPatternSource
  ) {
    errors.push(`${schemaLabel(ctx)} must constrain skill preference keys`)
  }

  const properties = preferenceSchema.properties || {}
  if (!isPlainObject(properties)) {
    errors.push(
      `${schemaLabel(ctx)} properties.skills.properties must be an object`,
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
        errors.push(
          `${schemaLabel(ctx)} is missing preference autocomplete for ${skill.name}`,
        )
      }
      continue
    }
    const source =
      typeof skill.source === 'string' ? sources.get(skill.source) : undefined
    const preferenceKey = source ? preferenceKeyForSource(source) : null
    const property = preferenceKey ? properties[preferenceKey] : undefined
    if (!isUserPreferenceSchemaProperty(property)) {
      errors.push(
        `${schemaLabel(ctx)} is missing preference autocomplete for ${preferenceKey || skill.source}`,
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
      errors.push(
        `${schemaLabel(ctx)} is missing wildcard preference autocomplete for ${wildcard}`,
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
  errors,
  source,
}: {
  ctx: ValidatorContext
  errors: string[]
  source: SkillSource
}): SkillSource & { name: string } {
  const skillFile = path.join(source.skillDir, 'SKILL.md')
  const parsed = parseSkillFile(fs.readFileSync(skillFile, 'utf8'))
  const sourceSkillName = parsed.name || path.basename(source.skillDir)
  const publicName =
    source.exposure === 'global'
      ? sourceSkillName
      : publicNameForFolderScopedSkill(source.namespace, sourceSkillName)

  if (!parsed.name) {
    errors.push(`${relativePath(ctx, skillFile)} must declare frontmatter name`)
  } else if (!skillNamePattern.test(parsed.name)) {
    errors.push(
      `${relativePath(ctx, skillFile)} frontmatter name must be a skill name`,
    )
  }

  if (!parsed.description) {
    errors.push(
      `${relativePath(ctx, skillFile)} must declare frontmatter description`,
    )
  } else if (typeof parsed.description !== 'string') {
    errors.push(
      `${relativePath(ctx, skillFile)} frontmatter description must be a string`,
    )
  }

  if (!parsed.body.trim()) {
    errors.push(
      `${relativePath(ctx, skillFile)} must contain body instructions`,
    )
  }

  return { ...source, name: publicName }
}

/** Validates one lock entry and returns its source key when usable for coverage checks. */
function validateLockEntry({
  ctx,
  errors,
  index,
  policy,
  seen,
  skill,
  sources,
  userSkills,
}: {
  ctx: ValidatorContext
  errors: string[]
  index: number
  policy: WorkspacePolicy
  seen: { names: Set<string>; previousName: string; sources: Set<string> }
  skill: unknown
  sources: Map<string, SkillSource>
  userSkills: Record<string, unknown> | null
}): string | null {
  const label = `${lockLabel(ctx)} skills[${index}]`
  if (!isPlainObject(skill)) {
    errors.push(`${label} must be an object`)
    return null
  }

  validateNoExtraKeys({
    allowedKeys: [
      'name',
      'source',
      'sourcePath',
      'enabled',
      'materialization',
      'matchedBy',
      'skillsets',
      'note',
    ],
    errors,
    label,
    value: skill,
  })
  validateLockEntryName({ ctx, errors, label, seen, skill })
  validateLockEntrySource({ ctx, errors, label, seen, skill })
  validateLockEntryFields({ errors, label, skill })
  validateLockEntryDecision({
    errors,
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
  errors,
  label,
  seen,
  skill,
}: {
  ctx: ValidatorContext
  errors: string[]
  label: string
  seen: { names: Set<string>; previousName: string }
  skill: LockSkill
}): void {
  if (typeof skill.name !== 'string' || !skillNamePattern.test(skill.name)) {
    errors.push(`${label}.name must be a skill name`)
    return
  }

  if (seen.names.has(skill.name)) {
    errors.push(
      `${lockLabel(ctx)} contains duplicate skill name: ${skill.name}`,
    )
  }
  seen.names.add(skill.name)

  if (seen.previousName && skill.name.localeCompare(seen.previousName) < 0) {
    errors.push(`${lockLabel(ctx)} skills must be sorted by name`)
  }
  seen.previousName = skill.name
}

/** Checks that source identity is concrete and unique across the lock. */
function validateLockEntrySource({
  ctx,
  errors,
  label,
  seen,
  skill,
}: {
  ctx: ValidatorContext
  errors: string[]
  label: string
  seen: { sources: Set<string> }
  skill: LockSkill
}): void {
  if (
    typeof skill.source !== 'string' ||
    !concreteSourcePattern.test(skill.source)
  ) {
    errors.push(`${label}.source must be a concrete namespace:path string`)
    return
  }

  if (seen.sources.has(skill.source)) {
    errors.push(`${lockLabel(ctx)} contains duplicate source: ${skill.source}`)
  }
  seen.sources.add(skill.source)
}

/** Validates simple scalar fields that should not require discovery context. */
function validateLockEntryFields({
  errors,
  label,
  skill,
}: {
  errors: string[]
  label: string
  skill: LockSkill
}): void {
  if (typeof skill.enabled !== 'boolean') {
    errors.push(`${label}.enabled must be boolean`)
  }
  if (skill.matchedBy !== undefined && typeof skill.matchedBy !== 'string') {
    errors.push(`${label}.matchedBy must be a string`)
  }
  if (skill.sourcePath !== undefined && typeof skill.sourcePath !== 'string') {
    errors.push(`${label}.sourcePath must be a string`)
  }
  if (
    skill.materialization !== undefined &&
    skill.materialization !== 'linked' &&
    skill.materialization !== 'proxied'
  ) {
    errors.push(`${label}.materialization must be linked or proxied`)
  }
  if (skill.note !== undefined && typeof skill.note !== 'string') {
    errors.push(`${label}.note must be a string`)
  }
}

/** Ensures lock enablement and `matchedBy` still match current policy resolution. */
function validateLockEntryDecision({
  errors,
  label,
  policy,
  skill,
  sources,
  userSkills,
}: {
  errors: string[]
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
    errors.push(
      `${label}.materialization must be ${expectedMaterialization} for ${skill.source}`,
    )
  }

  const preferenceKeys = preferenceKeysForSource(source)
  const sourceKeys = sourceKeysForSource(source)
  const skillsets = source.skillsets
  const expectedDecision = expectedLockDecision({
    policy,
    preferenceKeys,
    sourceKeys,
    skillName: skill.name,
    skillsets,
    userSkills,
  })
  if (skill.enabled !== expectedDecision.enabled) {
    errors.push(`${label}.enabled must be ${expectedDecision.enabled}`)
  }
  if (
    source &&
    expectedDecision.matchedBy &&
    skill.matchedBy !== expectedDecision.matchedBy
  ) {
    errors.push(`${label}.matchedBy must be ${expectedDecision.matchedBy}`)
  }
  if (source && !expectedDecision.matchedBy && skill.matchedBy !== undefined) {
    errors.push(`${label}.matchedBy must be omitted`)
  }
}

/** Compares discovered sources against lock coverage and reports drift as warnings. */
function validateLockCoversSources({
  ctx,
  filePreferences,
  lockBySource,
  sources,
  warnings,
}: {
  ctx: ValidatorContext
  filePreferences: Set<string>
  lockBySource: Map<string, LockSkill>
  sources: Map<string, SkillSource>
  warnings: string[]
}): void {
  for (const [sourceKeyValue, source] of sources.entries()) {
    const expected = validateSourceSkill({ ctx, errors: warnings, source })
    const locked = lockBySource.get(sourceKeyValue)
    if (!locked) {
      // A file: preference intentionally replaces the discovered source in the
      // lock, so its absence is expected rather than a drift warning.
      if (filePreferences.has(expected.name)) continue
      warnings.push(
        `${lockLabel(ctx)} is missing discovered source: ${sourceKeyValue}`,
      )
      continue
    }
    if (locked.name !== expected.name) {
      warnings.push(
        `${lockLabel(ctx)} source ${sourceKeyValue} has name ${locked.name}, expected ${expected.name}`,
      )
    }
  }

  for (const [sourceKeyValue, locked] of lockBySource.entries()) {
    if (!sources.has(sourceKeyValue)) {
      // Lock entries from file: preferences won't appear in discovered sources.
      if (typeof locked.name === 'string' && filePreferences.has(locked.name))
        continue
      warnings.push(
        `${lockLabel(ctx)} contains unknown source: ${sourceKeyValue}`,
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
  errors,
  filePreferences,
  lock,
  policy,
  sources,
  userSkills,
  warnings,
}: {
  ctx: ValidatorContext
  errors: string[]
  filePreferences: Set<string>
  lock: unknown
  policy: WorkspacePolicy
  sources: Map<string, SkillSource>
  userSkills: Record<string, unknown> | null
  warnings: string[]
}): Map<string, LockSkill> {
  if (!isPlainObject(lock)) {
    errors.push(`${lockLabel(ctx)} must contain an object`)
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
    'skills',
  ]
  for (const key of Object.keys(lock)) {
    if (!lockAllowedKeys.includes(key)) {
      warnings.push(
        `${lockLabel(ctx)} has unknown key: ${key}; it was likely written by a different agentplan version, rerun agentplan generate`,
      )
    }
  }

  if (lock.schemaVersion !== 1) {
    warnings.push(
      `${lockLabel(ctx)} schemaVersion is not 1; it was likely written by a different agentplan version, rerun agentplan generate`,
    )
    return new Map()
  }
  if (!Array.isArray(lock.skills)) {
    errors.push(`${lockLabel(ctx)} skills must be an array`)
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
      errors,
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
    filePreferences,
    lockBySource,
    sources,
    warnings,
  })

  return lockBySource
}

/**
 * Checks that enabled lock entries have the expected managed runtime entries
 * under `.agents/skills` without requiring any hidden linked/proxied surfaces.
 */
function validateManagedRuntimeSkills({
  ctx,
  errors,
  lock,
  sources,
  warnings,
}: {
  ctx: ValidatorContext
  errors: string[]
  lock: Record<string, unknown>
  sources: Map<string, SkillSource>
  warnings: string[]
}): void {
  if (!Array.isArray(lock.skills)) {
    return
  }

  const runtimeRoot = path.join(ctx.rootDir, '.agents/skills')

  for (const skill of lock.skills || []) {
    if (!skill.enabled) {
      continue
    }

    const source = sources.get(skill.source)
    if (!source) {
      continue
    }
    const runtimeName = runtimeDirectoryName(skill.name)
    const runtimePath = path.join(runtimeRoot, runtimeName)

    const proxyFile = path.join(runtimePath, 'SKILL.md')
    if (!fs.existsSync(runtimePath)) {
      errors.push(
        `${relativePath(ctx, runtimePath)} is missing managed runtime skill`,
      )
      continue
    }

    const legacyMarker = runtimePathIsSymlink(runtimePath)
      ? null
      : readManagedRuntimeMarker(path.join(runtimePath, MANAGED_MARKER))
    if (legacyMarker) {
      validateLegacyManagedMarker({
        ctx,
        errors,
        marker: legacyMarker,
        runtimePath,
        source,
      })
    }

    if (runtimeMaterializationForExposure(source.exposure) === 'linked') {
      if (
        !legacyMarker &&
        !validateStandaloneRuntimeLink({ ctx, errors, runtimePath, source })
      ) {
        warnings.push(
          `${relativePath(ctx, runtimePath)} is not managed by agentplan; preserving existing runtime skill`,
        )
      }
      continue
    }

    if (!fs.existsSync(proxyFile)) {
      errors.push(
        `missing managed runtime skill file for ${skill.name}: ${relativePath(ctx, proxyFile)}`,
      )
      continue
    }

    const proxyContent = fs.readFileSync(proxyFile, 'utf8')
    const parsed = parseSkillFile(proxyContent)
    const expectedSourcePath = normalizedRelativePath(
      path.relative(ctx.rootDir, source.skillDir),
    )
    const expectedPointer = generatedProxyPointer(expectedSourcePath)
    if (
      !legacyMarker &&
      !hasGeneratedScopedProxyShape({
        content: proxyContent,
        parsed,
        skill,
        source,
      })
    ) {
      warnings.push(
        `${relativePath(ctx, runtimePath)} is not managed by agentplan; preserving existing runtime skill`,
      )
      continue
    }

    if (parsed.name !== skill.name) {
      errors.push(
        `${relativePath(ctx, proxyFile)} frontmatter name must be ${skill.name}`,
      )
    }
    validateGeneratedProxyPackage({ ctx, errors, runtimePath })
    if (
      !parsed.description ||
      !parsed.description.startsWith(
        `Applicable when working in \`${source.namespace}\`.`,
      )
    ) {
      errors.push(
        `${relativePath(ctx, proxyFile)} description must include namespace applicability`,
      )
    }
    if (
      !generatedProxySourcePathMatches({
        content: proxyContent,
        expectedSourcePath,
      })
    ) {
      errors.push(
        `${relativePath(ctx, proxyFile)} must point to ${expectedPointer}`,
      )
    }
  }
}

/**
 * Runs all skill-surface validation checks for one workspace root.
 * Returns collected validation data so callers can decide how to report it.
 */
function verifySkills(options: ValidatorOptions): VerifySkillsResult {
  const configPath = path.resolve(options.configPath)
  const ctx: ValidatorContext = {
    rootDir: path.dirname(configPath),
    paths: {
      userSkills: configPath,
      userSchema: siblingGeneratedPath(configPath, 'schema.json'),
      lock: siblingGeneratedPath(configPath, 'lock.json'),
    },
  }

  const errors: string[] = []
  const warnings: string[] = []
  const userSkills =
    options.preloadedConfig !== undefined
      ? options.preloadedConfig
      : readOptionalJsonc<Record<string, unknown>>({
          ctx,
          errors,
          filePath: ctx.paths.userSkills,
          label: `root ${configLabel(ctx)}`,
          warnings,
        })
  const userSchema =
    options.preloadedSchema !== undefined
      ? options.preloadedSchema
      : readOptionalJson<Record<string, unknown>>({
          ctx,
          errors,
          filePath: ctx.paths.userSchema,
          label: `generated root ${schemaLabel(ctx)}`,
          warnings,
        })
  const lock =
    options.preloadedLock !== undefined
      ? options.preloadedLock
      : readOptionalJson<Record<string, unknown>>({
          ctx,
          errors,
          filePath: ctx.paths.lock,
          label: lockLabel(ctx),
          warnings,
        })

  if (userSchema) {
    validateBasicSchema({
      errors,
      label: schemaLabel(ctx),
      value: userSchema,
    })
  }
  if (userSkills) {
    validateUserSkills({
      ctx,
      errors,
      label: configLabel(ctx),
      value: userSkills,
    })
  }

  const policy = userSkills ? resolvePolicy({ ctx, errors, userSkills }) : null
  const sources = policy
    ? discoverSources({ ctx, policy })
    : new Map<string, SkillSource>()

  // Collect skill names pinned by file: preferences so downstream checks can
  // skip expected mismatches between discovered and lock sources.
  const filePreferences = extractFilePreferences(userSkills)

  if (policy && lock) {
    validateLock({
      ctx,
      errors,
      filePreferences,
      lock,
      policy,
      sources,
      userSkills,
      warnings,
    })
    validateManagedRuntimeSkills({ ctx, errors, lock, sources, warnings })
  }

  if (userSchema && lock) {
    validateUserSchemaAgainstLock({
      ctx,
      errors: warnings,
      filePreferences,
      lock,
      sources,
      userSchema,
    })
  }

  return { errors, warnings }
}

export { verifySkills }
