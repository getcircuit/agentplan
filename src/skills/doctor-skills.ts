import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { parseJsonc } from '../validation.ts'
import { readLock } from '../lock.ts'
import { normalizedRelativePath, siblingGeneratedPath } from '../paths.ts'
import { computeResolvedSkillsWorkspace } from '../generate-workspace.ts'
import type { ComputeResolvedSkillsResult } from '../generate-workspace.ts'
import {
  missingLedgerRuntimeSkillNames,
  staleLedgerRuntimeSkillNames,
} from './runtime-drift.ts'
import { mergedSkillPolicy } from './generate-skills.ts'
import { loadInheritedConfig } from '../declared-config.ts'
import {
  checkSkillPreferences,
  firstGenerationProblem,
  skillPreferenceProblemMessage,
  unknownPrefixKeyMessage,
} from './skill-preferences.ts'
import {
  classifyPreferenceKey,
  listSkillDirectories,
  parseSkillFile,
  skillFrontmatterProblems,
  runtimeDirectoryName,
  withoutLeadingDotSlash,
} from './skill-helpers.ts'
import { resolveSourcePath } from '../source-glob.ts'
import type {
  ResolvedSources,
  SkillContext,
  SkillFrontmatterProblem,
} from './skill-helpers.ts'
import { error as diagError, warning as diagWarning } from '../diagnostics.ts'
import type { Diagnostic, DiagnosticCode } from '../diagnostics.ts'
import {
  reservedInstructionFileDiagnostics,
  reservedInstructionFilesInPackage,
} from './reserved-files.ts'

/** Options for validating a workspace root other than the default checkout. */
type ValidatorOptions = {
  configPath: string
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

/** Discovered source package as validation sees it: its absolute folder. */
type SkillSource = {
  skillDir: string
}

/** The skill sources and preferences in effect after `extends`. */
type WorkspacePolicy = {
  sources: ResolvedSources
  skills: Record<string, unknown>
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

function schemaLabel(ctx: ValidatorContext): string {
  return path.basename(ctx.paths.userSchema)
}

function relativePath(ctx: ValidatorContext, filePath: string): string {
  return path.relative(ctx.rootDir, filePath) || '.'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Reads agentplan.jsonc, or null when it is missing or does not parse. doctor's
 * config check reports both.
 */
function readConfig(configPath: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = parseJsonc(fs.readFileSync(configPath, 'utf8'))

    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * Reads a generated JSON file and returns `{ value }` holding whatever JSON
 * value it holds, or null after reporting a missing or unparsable file.
 */
function readOptionalJson({
  ctx,
  diagnostics,
  filePath,
  label,
}: {
  ctx: ValidatorContext
  diagnostics: Diagnostic[]
  filePath: string
  label: string
}): { value: unknown } | null {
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
    return { value: JSON.parse(fs.readFileSync(filePath, 'utf8')) }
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

/**
 * The skill sources and preferences in effect for a parsed config, merged the
 * way generate merges them. The config itself is validated by doctor's config
 * check, so a malformed section contributes nothing here.
 */
function resolvePolicy(
  ctx: ValidatorContext,
  config: Record<string, unknown>,
): WorkspacePolicy {
  return mergedSkillPolicy(loadInheritedConfig(ctx.rootDir, config.extends), {
    sources: isPlainObject(config.sources) ? config.sources.skills : undefined,
    skills: isPlainObject(config.skills) ? config.skills : {},
  })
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
 * Re-discovers the source skill folders generation reads, without writing
 * files, so validation can check each discovered SKILL.md.
 */
function discoverSources({
  ctx,
  policy,
}: {
  ctx: ValidatorContext
  policy: WorkspacePolicy
}): SkillSource[] {
  const skillDirs = new Set<string>()

  for (const sourcePath of [
    ...policy.sources.global,
    ...policy.sources.scoped,
  ]) {
    for (const resolvedDir of resolveSourcePath(ctx.rootDir, sourcePath)) {
      for (const skillDir of listSkillDirectories(resolvedDir)) {
        skillDirs.add(skillDir)
      }
    }
  }

  return [...skillDirs].map((skillDir) => ({ skillDir }))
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

  const skillPath = relativePath(ctx, skillFile)
  const warnings: Record<
    SkillFrontmatterProblem,
    { code: DiagnosticCode; summary: string }
  > = {
    'missing-name': {
      code: 'skills-frontmatter-missing-name',
      summary: `${skillPath} must declare frontmatter name`,
    },
    'invalid-name': {
      code: 'skills-frontmatter-invalid-name',
      summary: `${skillPath} frontmatter name must be a skill name`,
    },
    'missing-description': {
      code: 'skills-frontmatter-missing-description',
      summary: `${skillPath} must declare frontmatter description`,
    },
    'missing-body': {
      code: 'skills-frontmatter-missing-body',
      summary: `${skillPath} must contain body instructions`,
    },
  }

  for (const problem of skillFrontmatterProblems(parsed)) {
    const { code, summary } = warnings[problem]

    diagnostics.push(
      diagWarning(code, summary, { source: skillPath, fix: fixHint }),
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

  // Only a lock this version wrote has a ledger to compare against. doctor
  // reports a missing, unreadable, older or newer lock on its own.
  const lock = readLock(siblingGeneratedPath(configPath, 'lock.json'))

  if (lock.status !== 'current') return

  for (const runtimeName of staleLedgerRuntimeSkillNames({
    expectedRuntimeNames,
    artifacts: lock.artifacts,
    rootDir: ctx.rootDir,
  })) {
    diagnostics.push(
      diagError(
        'skills-runtime-orphaned',
        `orphaned managed runtime skill: .agents/skills/${runtimeName}`,
        {
          source: `.agents/skills/${runtimeName}`,
          fix: { kind: 'run', command: 'agentplan skills generate' },
        },
      ),
    )
  }

  for (const runtimeName of missingLedgerRuntimeSkillNames({
    expectedRuntimeNames,
    artifacts: lock.artifacts,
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
 *   - wildcards: `*`, a source root's path glob, and `skillset:<name>`.
 *   - a skill's path from the project root contains `/` and no `*`.
 *   - a public skill name has neither.
 */
type MissingAutocompleteCode = Extract<
  Diagnostic['code'],
  | 'skills-schema-missing-wildcard-autocomplete'
  | 'skills-schema-missing-preference-autocomplete'
  | 'skills-schema-missing-skill-autocomplete'
>

function missingAutocompleteCode(key: string): MissingAutocompleteCode {
  if (key.includes('*') || key.startsWith('skillset:')) {
    return 'skills-schema-missing-wildcard-autocomplete'
  }

  if (key.includes('/')) {
    return 'skills-schema-missing-preference-autocomplete'
  }

  return 'skills-schema-missing-skill-autocomplete'
}

function missingAutocompleteKind(code: MissingAutocompleteCode): string {
  if (code === 'skills-schema-missing-wildcard-autocomplete') {
    return 'wildcard preference autocomplete'
  }

  if (code === 'skills-schema-missing-preference-autocomplete') {
    return 'skill path autocomplete'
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
 * Warns when one path appears both with and without its optional leading
 * `./`, such as `./skills/x` and `skills/x`. Both keys are one rule, so the
 * first declared wins and the other only looks like it has an effect.
 */
function validateDuplicatePathKeys({
  diagnostics,
  skills,
}: {
  diagnostics: Diagnostic[]
  skills: Record<string, unknown>
}): void {
  const keysByPath = new Map<string, string[]>()

  for (const key of Object.keys(skills)) {
    const kind = classifyPreferenceKey(key)

    if (kind !== 'path' && kind !== 'path-glob') continue

    const pathKey = withoutLeadingDotSlash(key)

    keysByPath.set(pathKey, [...(keysByPath.get(pathKey) ?? []), key])
  }

  for (const keys of keysByPath.values()) {
    if (keys.length < 2) continue

    const [winner, ...others] = keys

    diagnostics.push(
      diagWarning(
        'skill-preference-duplicate-path',
        `skills keys ${keys.map((key) => `"${key}"`).join(' and ')} name the same path`,
        {
          source: others.join(', '),
          detail: `A leading ./ is optional, so they are one rule and "${winner}", declared first, wins.`,
          fix: {
            kind: 'edit',
            path: 'agentplan.jsonc',
            instruction: `keep one of ${keys.map((key) => `"${key}"`).join(', ')}`,
          },
        },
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
  const schemaFile =
    options.preloadedSchema === undefined
      ? readOptionalJson({
          ctx,
          diagnostics,
          filePath: ctx.paths.userSchema,
          label: `generated root ${schemaLabel(ctx)}`,
        })
      : options.preloadedSchema && { value: options.preloadedSchema }

  if (schemaFile) {
    validateBasicSchema({
      diagnostics,
      label: schemaLabel(ctx),
      value: schemaFile.value,
    })
  }

  const userSchema = isPlainObject(schemaFile?.value) ? schemaFile.value : null

  const config = readConfig(configPath)
  const policy = config ? resolvePolicy(ctx, config) : null

  // generate rejects a bad preference value, reported below from the
  // recompute, but does not judge keys other than namespace keys, so doctor
  // reports a key no selector form matches. A namespace key also fails the
  // recompute; doctor reports every one here, so the recompute's failure is
  // skipped below when it stopped at one of them.
  const preferenceFindings = checkSkillPreferences(
    policy?.skills ?? {},
  ).findings
  const recomputeStopsAtUnknownPrefix =
    firstGenerationProblem(preferenceFindings)?.problem === 'unknown-prefix'

  for (const { key, problem } of preferenceFindings) {
    if (problem === 'unknown-prefix') {
      diagnostics.push(
        diagError(
          'skill-preference-unknown-prefix',
          unknownPrefixKeyMessage(key),
          { source: key },
        ),
      )
      continue
    }

    if (problem !== 'key') continue

    diagnostics.push(
      diagError(
        'skills-policy-preference-key',
        skillPreferenceProblemMessage({ key, problem }),
        { source: key },
      ),
    )
  }

  validateDuplicatePathKeys({ diagnostics, skills: policy?.skills ?? {} })

  // Recompute the skill set from config + on-disk sources and validate each
  // discovered SKILL.md. This is the doctor's source of truth: it reruns the
  // same discovery generate uses, so it catches frontmatter drift and reserved
  // instruction files without reading any lock snapshot. Lock-shape and
  // artifact ownership are judged once for all surfaces by the instructions
  // doctor against the unified `artifacts` ledger.
  if (policy) {
    for (const source of discoverSources({ ctx, policy })) {
      validateSourceSkill({ ctx, diagnostics, source })
    }
  }

  // Recompute the resolved inventory + expected schema ONCE and thread it to
  // every check that needs it, so runtime drift, proxy-package drift, and
  // schema autocomplete all judge against the same recompute.
  //
  // A config problem leaves the inventory unresolved, so all three checks skip;
  // doctor's config check reports shape errors. `computeResolvedSkillsWorkspace` returns
  // `invalid-config` for BOTH a shape-invalid config and a bad
  // preference/`file:` pin, so neither throws here — the `kind` guard below is the
  // only branch needed. A genuine bug still propagates.
  const computed = computeResolvedSkillsWorkspace({ configPath })

  if (computed.kind === 'computed') {
    validateRuntimeDrift({ ctx, diagnostics, computed })
    validateManagedRuntimeSkills({ ctx, diagnostics, computed })
    validateGeneratedSchema({ ctx, diagnostics, computed, userSchema })
  } else if (
    computed.kind === 'invalid-config' &&
    computed.reason === 'skills-config' &&
    !recomputeStopsAtUnknownPrefix
  ) {
    // A bad skills preference — e.g. an unresolvable `file:` pin — passes the
    // shape/value checks above (a `file:<path>` string is a valid value) but
    // fails when compute resolves it. Only compute sees it, so surface the
    // message here or doctor stays silent while generate errors. `config-shape`
    // failures are reported by doctor's config check, so they skip.
    diagnostics.push(diagError('skills-config-unresolved', computed.message))
  }

  return { diagnostics }
}

export { doctorSkills }
