#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { parseJsonc } from '../validation.ts'
import {
  normalizedRelativePath,
  resolveUserPath,
  siblingGeneratedPath,
} from '../paths.ts'
import { computeResolvedSkillsWorkspace } from '../generate-workspace.ts'
import type { ComputeResolvedSkillsResult } from '../generate-workspace.ts'
import {
  missingLedgerRuntimeSkillNames,
  readLockForDrift,
  staleLedgerRuntimeSkillNames,
} from './runtime-drift.ts'
import {
  implicitSourcePathsFromFilePreferences,
  listSkillDirectories,
  mergeSources,
  normalizeSources,
  parseSkillFile,
  resolveSourcePath,
  runtimeDirectoryName,
  sourceKey,
  sourceOwner,
} from './skill-helpers.ts'
import type { SkillContext, SourceExposure } from './skill-helpers.ts'
import {
  skillPreferenceKeyPatternSource,
  userConfigAllowedKeys,
} from '../user-config-contract.ts'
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
}

/** All file paths that participate in skill-management validation. */
type ValidatorPaths = {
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

/**
 * Output from skill verification. Every check pushes into one shared
 * `diagnostics: Diagnostic[]`; severity, code, source, and fix live on the
 * item, so the CLI uses one renderer and one exit-code rule (`hasErrors`)
 * for every finding.
 */
type DoctorSkillsResult = {
  diagnostics: Diagnostic[]
}

const skillNamePattern = /^[a-z0-9][a-z0-9-]*$/
const defaultSkillPreferencePattern =
  /^(\*|\*:\*|skillset:[a-z0-9-]+|source:[^\s]+|[^\s:]+:[^\s:]+|[a-z0-9][a-z0-9-]*(\*)?)$/

const userSkillPreferencePattern = new RegExp(skillPreferenceKeyPatternSource)

function configLabel(ctx: ValidatorContext): string {
  return path.basename(ctx.paths.userSkills)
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
    // Base/extends policy may pin a skill with a `file:` preference, and
    // generate honors it (it merges base skills and injects the file: paths).
    // Doctor must accept the same values it does — matching the user-skills
    // validation below — or it flags a base file: pin that generate uses fine.
    allowedValues: ['state', 'file'],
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

  if (
    'instructions' in value ||
    'skills' in value ||
    'customAgents' in value ||
    'files' in value ||
    'settings' in value
  ) {
    // The full agentplan `sources` object. Only `skills` belongs to this doctor;
    // the other source families are validated by their owning surfaces. Accept
    // their keys without redeclaring their shapes here, or this validator will
    // reject new instruction/custom-agent/file/settings forms that generation
    // already understands.
    validateNoExtraKeys({
      allowedKeys: [
        'instructions',
        'skills',
        'customAgents',
        'files',
        'settings',
      ],
      diagnostics,
      label,
      value,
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

    const absolutePath = resolveUserPath(ctx.rootDir, extendsPath)
    const base = readOptionalJsonc<WorkspacePolicy>({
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
 * Validates a discovered source `SKILL.md`: reserved instruction files and
 * frontmatter drift. Pushes drift as warnings; verification stays regenerable.
 */
function validateSourceSkill({
  ctx,
  diagnostics,
  source,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  source: SkillSource
}): void {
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

  // Frontmatter problems read here are *drift warnings*: the SKILL.md was valid
  // when generated, the on-disk file has changed since. They never block
  // verification (the runtime can still be regenerated), so a checkout whose
  // only finding is drifted frontmatter stays status 0.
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
}

/** The recompute outcome once narrowed to a resolvable inventory. */
type ComputedSkills = Extract<ComputeResolvedSkillsResult, { kind: 'computed' }>

/**
 * Reports skill runtime artifacts the ledger still owns but the current
 * recompute no longer wants — a skill materialized, then made undesired (its
 * source deleted/renamed or dropped from config) WITHOUT a regenerate. This is
 * the doctor half of the drift check `list`'s `syncProblems` runs; both call
 * the same {@link staleLedgerRuntimeSkillNames} helper so their verdicts cannot
 * diverge. It covers linked (dangling managed symlink) and proxied (orphaned
 * proxy file) uniformly, restoring the invariant that a clean doctor implies
 * generate is a no-op. Reads only the `artifacts` ledger + recompute; never the
 * removed `lock.skills` snapshot.
 */
function validateRuntimeDrift({
  ctx,
  diagnostics,
  computed,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  computed: ComputedSkills
}): void {
  diagnostics.push(
    ...computed.runtimeDiagnostics.map((diagnostic) => ({
      ...diagnostic,
      severity: 'error' as const,
    })),
  )
  const configPath = ctx.paths.userSkills

  const expectedRuntimeNames = new Set(
    computed.skills
      .filter((skill) => skill.enabled)
      .map((skill) => runtimeDirectoryName(String(skill.name))),
  )

  const lockPath = siblingGeneratedPath(configPath, 'lock.json')

  if (!fs.existsSync(lockPath)) return

  for (const runtimeName of staleLedgerRuntimeSkillNames({
    expectedRuntimeNames,
    lock: readLockForDrift(lockPath),
    rootDir: ctx.rootDir,
  })) {
    diagnostics.push(
      diagError(
        'skills-runtime-stale',
        `stale managed runtime skill: .agents/skills/${runtimeName}`,
        {
          source: `.agents/skills/${runtimeName}`,
          fix: { kind: 'run', command: 'agentplan skills generate' },
        },
      ),
    )
  }

  for (const runtimeName of missingLedgerRuntimeSkillNames({
    expectedRuntimeNames,
    lock: readLockForDrift(lockPath),
    rootDir: ctx.rootDir,
  })) {
    diagnostics.push(
      diagError(
        'skills-runtime-missing-ledger',
        `managed runtime skill is missing its ledger entry: .agents/skills/${runtimeName}`,
        {
          source: `.agents/skills/${runtimeName}`,
          fix: { kind: 'run', command: 'agentplan skills generate' },
        },
      ),
    )
  }
}

/**
 * Reports files that drifted into a generated PROXY skill package. A proxied
 * skill's runtime directory (`.agents/skills/<name>/`) is a package Agentplan
 * writes, and the ledger proves only the generated `SKILL.md` inside it.
 * Anything else there arrived from outside Agentplan: it is invisible to the
 * artifact verifier, and it makes `classifyRuntimeDir` treat the directory as
 * unmanaged, so the next generate silently stops owning the package. Flagging
 * every non-`SKILL.md` entry keeps the runtime a faithful projection of the
 * recompute.
 *
 * Only proxied skills are checked. A linked skill's runtime directory is a
 * managed symlink into its source; reading it would list the source's sibling
 * files (references, scripts, assets), which legitimately live beside a source
 * `SKILL.md` and are not package drift. Proxied vs linked comes straight from
 * the recomputed `materialization`, never a re-derived source exposure.
 */
function validateManagedRuntimeSkills({
  ctx,
  diagnostics,
  computed,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  computed: ComputedSkills
}): void {
  for (const skill of computed.skills) {
    if (!skill.enabled || skill.materialization !== 'proxied') {
      continue
    }

    const runtimeName = runtimeDirectoryName(skill.name)
    const runtimeDir = path.join(ctx.rootDir, '.agents/skills', runtimeName)
    const runtimeDiagnostic = computed.runtimeDiagnostics.find(
      (diagnostic) => diagnostic.source === `.agents/skills/${runtimeName}`,
    )

    let entries: string[]

    try {
      entries = fs.readdirSync(runtimeDir)
    } catch {
      // A missing runtime directory is reconciled by runtime-drift / the
      // owned-artifact ledger, not here.
      continue
    }

    for (const entry of entries) {
      if (entry === 'SKILL.md') {
        continue
      }

      diagnostics.push(
        diagError(
          'skills-runtime-proxy-unexpected-entry',
          `${relativePath(ctx, path.join(runtimeDir, entry))} is not expected in a generated proxy skill package`,
          {
            source: relativePath(ctx, path.join(runtimeDir, entry)),
            fix: runtimeDiagnostic?.fix ?? {
              kind: 'run',
              command: 'agentplan skills generate',
            },
          },
        ),
      )
    }
  }
}

/**
 * Picks the granular "missing autocomplete" code from an expected preference
 * key's shape, mirroring what the generator emits for each kind:
 *   - wildcards (`*`, `namespace:*`, `*:name`, `skillset:*`) contain `*`.
 *   - concrete `namespace:skill-name` source keys contain `:` but no `*`.
 *   - a bare public skill name (used for name and file:-pinned autocomplete)
 *     has neither.
 */
type MissingAutocompleteCode = Extract<
  Diagnostic['code'],
  | 'skills-schema-missing-wildcard-autocomplete'
  | 'skills-schema-missing-preference-autocomplete'
  | 'skills-schema-missing-skill-autocomplete'
>

function missingAutocompleteCode(key: string): MissingAutocompleteCode {
  if (key.includes('*')) {
    return 'skills-schema-missing-wildcard-autocomplete'
  }

  if (key.includes(':')) {
    return 'skills-schema-missing-preference-autocomplete'
  }

  return 'skills-schema-missing-skill-autocomplete'
}

function missingAutocompleteKind(code: MissingAutocompleteCode): string {
  if (code === 'skills-schema-missing-wildcard-autocomplete') {
    return 'wildcard preference autocomplete'
  }

  if (code === 'skills-schema-missing-preference-autocomplete') {
    return 'scoped preference autocomplete'
  }

  return 'skill preference autocomplete'
}

/**
 * Validates that the generated `agentplan.schema.json` still offers preference
 * autocomplete for every recomputed skill. The expected `properties.skills`
 * comes verbatim from the generator (via recompute), so a stripped or stale
 * schema is caught by comparing the on-disk schema against that canonical
 * object — the doctor never re-derives preference keys and so cannot drift from
 * the generator's naming rules. Reads no `lock.skills` snapshot.
 *
 * A drifted or partial generated schema is a regeneration prompt, not a
 * verification failure: the schema can always be regenerated, so these findings
 * are warnings (exit 0), matching how the generator treats them.
 */
function validateGeneratedSchema({
  ctx,
  diagnostics,
  computed,
  userSchema,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  computed: ComputedSkills
  userSchema: Record<string, unknown> | null
}): void {
  if (!isPlainObject(userSchema)) {
    return
  }

  const schemaFix = {
    kind: 'run' as const,
    command: 'agentplan skills generate',
  }

  const properties = isPlainObject(userSchema.properties)
    ? userSchema.properties
    : {}

  const onDiskSkills = properties.skills

  if (!isPlainObject(onDiskSkills)) {
    diagnostics.push(
      diagWarning(
        'skills-schema-missing-skills-property',
        `${schemaLabel(ctx)} must define properties.skills`,
        { fix: schemaFix },
      ),
    )

    return
  }

  const expected = computed.skillsProperty
  const expectedPropertyNames = isPlainObject(expected.propertyNames)
    ? expected.propertyNames
    : undefined

  const onDiskPropertyNames = isPlainObject(onDiskSkills.propertyNames)
    ? onDiskSkills.propertyNames
    : undefined

  if (
    expectedPropertyNames?.pattern !== undefined &&
    onDiskPropertyNames?.pattern !== expectedPropertyNames.pattern
  ) {
    diagnostics.push(
      diagWarning(
        'skills-schema-missing-constraints',
        `${schemaLabel(ctx)} must constrain skill preference keys`,
        { fix: schemaFix },
      ),
    )
  }

  if (!isPlainObject(onDiskSkills.properties)) {
    diagnostics.push(
      diagWarning(
        'skills-schema-properties-shape',
        `${schemaLabel(ctx)} properties.skills.properties must be an object`,
        { fix: schemaFix },
      ),
    )

    return
  }

  const onDiskKeys = onDiskSkills.properties
  const expectedKeys = isPlainObject(expected.properties)
    ? expected.properties
    : {}

  // The expected property is the generator's own output (via recompute), so a
  // correctly generated schema deep-equals it exactly. Comparing structurally
  // (object key order ignored, array order significant — both sides come from
  // the same generator) is strictly stronger than the old "is it an object with
  // a oneOf array" shape check: it also catches a present-but-corrupted key
  // (empty oneOf, a oneOf missing the enabled/disabled enum or the file: branch)
  // that the shape check waved through.
  for (const key of Object.keys(expectedKeys)) {
    if (isDeepStrictEqual(onDiskKeys[key], expectedKeys[key])) {
      continue
    }

    const code = missingAutocompleteCode(key)

    diagnostics.push(
      diagWarning(
        code,
        `${schemaLabel(ctx)} is missing ${missingAutocompleteKind(code)}`,
        { source: key, fix: schemaFix },
      ),
    )
  }

  // Reverse-check: an on-disk key the recompute no longer expects is a stale
  // autocomplete entry (e.g. left behind for a removed skill). Because generate
  // wholesale-replaces properties.skills with the recomputed object, keeping it
  // is exactly a "generate would change this" drift the clean-doctor invariant
  // must catch, so flag it as regenerable state.
  for (const key of Object.keys(onDiskKeys)) {
    if (key in expectedKeys) {
      continue
    }

    diagnostics.push(
      diagWarning(
        'skills-schema-stale-autocomplete',
        `${schemaLabel(ctx)} has stale preference autocomplete for ${key}`,
        { source: key, fix: schemaFix },
      ),
    )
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

  if (userSchema) {
    validateBasicSchema({
      diagnostics,
      label: schemaLabel(ctx),
      value: userSchema,
    })
  }

  if (userSkills) {
    validateUserSkills({
      diagnostics,
      label: configLabel(ctx),
      value: userSkills,
    })
  }

  const policy = userSkills
    ? resolvePolicy({ ctx, diagnostics, userSkills })
    : null

  // Recompute the skill set from config + on-disk sources and validate each
  // discovered SKILL.md. This is the doctor's source of truth: it reruns the
  // same discovery generate uses, so it catches frontmatter drift and reserved
  // instruction files without reading any lock snapshot. Lock-shape and
  // artifact ownership are judged once for all surfaces by the instructions
  // doctor against the unified `artifacts` ledger.
  if (policy) {
    for (const source of discoverSources({ ctx, policy }).values()) {
      validateSourceSkill({ ctx, diagnostics, source })
    }
  }

  // Recompute the resolved inventory + expected schema ONCE and thread it to
  // every check that needs it, so runtime drift, proxy-package drift, and
  // schema autocomplete all judge against the same recompute.
  //
  // A config problem leaves the inventory unresolved, so all three checks skip;
  // the shape/preference errors are already reported by validateUserSkills /
  // resolvePolicy above. `computeResolvedSkillsWorkspace` returns
  // `invalid-config` for BOTH a shape-invalid config (the workspace
  // UserFacingError) and a bad preference/`file:` pin (the skills
  // UserFacingError), so neither throws here — the `kind` guard below is the
  // only branch needed. A genuine bug still propagates.
  const computed = computeResolvedSkillsWorkspace({ configPath })

  if (computed.kind === 'computed') {
    validateRuntimeDrift({ ctx, diagnostics, computed })
    validateManagedRuntimeSkills({ ctx, diagnostics, computed })
    validateGeneratedSchema({ ctx, diagnostics, computed, userSchema })
  } else if (
    computed.kind === 'invalid-config' &&
    computed.reason === 'skills-config'
  ) {
    // A bad skills preference — e.g. an unresolvable `file:` pin — passes the
    // shape/value checks above (a `file:<path>` string is a valid value) but
    // fails when compute resolves it. Only compute sees it, so surface the
    // message here or doctor stays silent while generate errors. `config-shape`
    // failures are already reported by validateUserSkills, so they skip.
    diagnostics.push(diagError('skills-config-unresolved', computed.message))
  }

  return { diagnostics }
}

export { doctorSkills }
