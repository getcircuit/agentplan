import fs from 'node:fs'
import path from 'node:path'

import * as v from '../vendor/valibot.mjs'

import type { SourceBucket } from '../declared-config.ts'
import { normalizedRelativePath, resolveUserPath } from '../paths.ts'
import { compilePathMatcher } from '../source-glob.ts'
import { escapeRegExp } from '../validation.ts'

// Types

/**
 * How a source package should be exposed to the harness runtime. Global
 * exposure links directly; scoped exposure creates a contextual wrapper.
 */
type SourceExposure = 'global' | 'scoped'

/** Minimal SKILL.md frontmatter/body needed for discovery and generated proxies. */
type SkillFrontmatter = {
  body: string
  description: string | null
  name: string | null
  skillsets: string[]
}

/** A skill name: lowercase letters, digits, and dashes, starting with a letter or digit. */
const skillNamePattern = /^[a-z0-9][a-z0-9-]*$/

/**
 * The SKILL.md frontmatter a package needs to be generated: a valid skill
 * name, a description, and non-blank body instructions. It checks the result
 * of {@link parseSkillFile}.
 */
const skillFrontmatterSchema = v.object({
  name: v.pipe(v.string(), v.minLength(1), v.regex(skillNamePattern)),
  description: v.pipe(v.string(), v.minLength(1)),
  body: v.pipe(
    v.string(),
    v.check((body) => body.trim() !== ''),
  ),
})

/** One reason a SKILL.md cannot be generated, in report order. */
type SkillFrontmatterProblem =
  | 'missing-name'
  | 'invalid-name'
  | 'missing-description'
  | 'missing-body'

/** Lists the reasons a parsed SKILL.md cannot be generated, in report order. */
function skillFrontmatterProblems(
  parsed: SkillFrontmatter,
): SkillFrontmatterProblem[] {
  // Each field reports its first failing rule only.
  const result = v.safeParse(skillFrontmatterSchema, parsed, {
    abortPipeEarly: true,
  })

  return (result.issues ?? []).map((issue): SkillFrontmatterProblem => {
    const field = issue.path?.[0]?.key

    if (field === 'name') {
      return issue.type === 'regex' ? 'invalid-name' : 'missing-name'
    }

    return field === 'description' ? 'missing-description' : 'missing-body'
  })
}

/** The user-declared skill sources: both buckets, optional (the user may omit either). */
type SkillSources = Partial<SourceBucket>

/** The normalized skill sources: both buckets always present. Same shape as the shared bucket. */
type ResolvedSources = SourceBucket

/** Minimum context needed by shared helpers — both generator and validator provide this. */
type SkillContext = {
  rootDir: string
}

// String utilities

function stripQuotes(value: string): string {
  return value.replace(/^['"]|['"]$/g, '').trim()
}

// SKILL.md parsing

/**
 * Reads the portable parts of SKILL.md frontmatter that affect routing and
 * generated proxy wrappers. Intentionally small — only name, description,
 * skillsets, and body are needed.
 */
function parseSkillFile(content: string): SkillFrontmatter {
  const match = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)

  if (!match) {
    return { name: null, description: null, skillsets: [], body: content }
  }

  const frontmatterLines = match[1].split('\n')
  const body = match[2]
  let name: string | null = null
  let description: string | null = null
  const skillsets: string[] = []

  for (let i = 0; i < frontmatterLines.length; i += 1) {
    const line = frontmatterLines[i]
    const nameMatch = line.match(/^name:\s*(.+)$/)

    if (nameMatch) {
      name = stripQuotes(nameMatch[1])
      continue
    }

    const skillsetsInlineMatch = line.match(/^skillsets:\s*\[([^\]]*)\]$/)

    if (skillsetsInlineMatch) {
      for (const item of skillsetsInlineMatch[1].split(',')) {
        const trimmed = stripQuotes(item.trim())

        if (trimmed) skillsets.push(trimmed)
      }

      continue
    }

    if (/^skillsets:\s*$/.test(line)) {
      for (i += 1; i < frontmatterLines.length; i += 1) {
        const listLine = frontmatterLines[i]
        const itemMatch = listLine.match(/^\s*-\s*(.+)$/)

        if (!itemMatch) {
          i -= 1
          break
        }

        const trimmed = stripQuotes(itemMatch[1].trim())

        if (trimmed) skillsets.push(trimmed)
      }

      continue
    }

    const descriptionMatch = line.match(/^description:\s*(.*)$/)

    if (!descriptionMatch) {
      continue
    }

    if (descriptionMatch[1].trim()) {
      description = stripQuotes(descriptionMatch[1])
      continue
    }

    const descriptionLines: string[] = []

    for (i += 1; i < frontmatterLines.length; i += 1) {
      const nestedLine = frontmatterLines[i]

      if (!nestedLine.trim()) {
        continue
      }

      if (!/^\s+/.test(nestedLine)) {
        i -= 1
        break
      }

      descriptionLines.push(nestedLine.trim())
    }

    description = descriptionLines.join(' ').replace(/\s+/g, ' ').trim()
  }

  return { name, description, skillsets, body }
}

// Directory discovery

/** Recursively discovers skill directories by walking until a SKILL.md package root is found. */
function listSkillDirectories(parentDir: string): string[] {
  if (!fs.existsSync(parentDir) || !fs.statSync(parentDir).isDirectory()) {
    return []
  }

  const skillDirs: string[] = []

  function visit(directory: string): void {
    if (fs.existsSync(path.join(directory, 'SKILL.md'))) {
      skillDirs.push(directory)

      return
    }

    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isDirectory() || entry.name === '.git') {
        continue
      }

      visit(path.join(directory, entry.name))
    }
  }

  visit(parentDir)

  return skillDirs.sort((left, right) => left.localeCompare(right))
}

// Source resolution

/**
 * Resolves one source path, including a single glob segment, into existing
 * directories. Missing sources are ignored so optional folders do not break sync.
 */
function resolveSourcePath(ctx: SkillContext, sourcePath: string): string[] {
  // A leading `~` is the home directory, so a personal skills folder can be
  // declared as `~/Projects/skills` rather than a brittle `../../` chain.
  const absolutePath = resolveUserPath(ctx.rootDir, sourcePath)

  if (!sourcePath.includes('*')) {
    if (
      fs.existsSync(absolutePath) &&
      fs.statSync(absolutePath).isDirectory() &&
      !fs.lstatSync(absolutePath).isSymbolicLink()
    ) {
      return [absolutePath]
    }

    return []
  }

  const segments = sourcePath.split('/')
  const globIndex = segments.findIndex((segment) => segment.includes('*'))

  if (globIndex === -1) {
    return []
  }

  const parentPath = resolveUserPath(
    ctx.rootDir,
    segments.slice(0, globIndex).join('/') || '.',
  )

  const globPattern = segments[globIndex]
  const remainingSegments = segments.slice(globIndex + 1)

  if (!fs.existsSync(parentPath) || !fs.statSync(parentPath).isDirectory()) {
    return []
  }

  const globRegex = new RegExp(
    `^${globPattern.split('*').map(escapeRegExp).join('.*')}$`,
  )

  const matches: string[] = []

  const entries = fs.readdirSync(parentPath, { withFileTypes: true })

  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue
    }

    if (!entry.isDirectory() || !globRegex.test(entry.name)) {
      continue
    }

    const candidatePath = path.join(
      parentPath,
      entry.name,
      ...remainingSegments,
    )

    if (
      fs.existsSync(candidatePath) &&
      fs.statSync(candidatePath).isDirectory() &&
      !fs.lstatSync(candidatePath).isSymbolicLink()
    ) {
      matches.push(candidatePath)
    }
  }

  return matches.sort()
}

// Naming

/** Prefixes scoped public names so same-named source skills can coexist. */
function publicNameForFolderScopedSkill(
  scope: string,
  sourceSkillName: string,
): string {
  if (sourceSkillName === scope) {
    return sourceSkillName
  }

  return `${scope}-${sourceSkillName}`
}

/**
 * The scope of a scoped skill source: the first folder of its path from the
 * project root, which prefixes the skill's public name and names the folder
 * its proxy applies to. A source directly under the root, or under a dot
 * folder, has the scope `root`.
 */
function scopeOfScopedSource(ctx: SkillContext, resolvedDir: string): string {
  const relative = normalizedRelativePath(
    path.relative(ctx.rootDir, resolvedDir),
  )
  const [firstSegment, secondSegment] = relative.split('/')

  if (firstSegment && secondSegment && !firstSegment.startsWith('.')) {
    return firstSegment
  }

  return 'root'
}

// Source normalization and merging

/** Normalizes a raw `sources.skills` value (`{ global, scoped }`) into a typed ResolvedSources. */
function normalizeSources(value: unknown): ResolvedSources {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { global: [], scoped: [] }
  }

  const sources = value as SkillSources

  return {
    global: Array.isArray(sources.global)
      ? sources.global.filter(
          (source): source is string => typeof source === 'string',
        )
      : [],
    scoped: Array.isArray(sources.scoped)
      ? sources.scoped.filter(
          (source): source is string => typeof source === 'string',
        )
      : [],
  }
}

/** Merges two source configs, deduplicating entries per category. */
function mergeSources(left: ResolvedSources, right: unknown): ResolvedSources {
  const normalized = normalizeSources(right)

  return {
    global: [...new Set([...left.global, ...normalized.global])],
    scoped: [...new Set([...left.scoped, ...normalized.scoped])],
  }
}

// Preference matching

/**
 * The facts a preference key is matched against: the skill's public name, its
 * folder relative to the project root (POSIX, with `../` segments for a source
 * outside the root), and the skillsets its SKILL.md declares.
 */
type SkillIdentity = {
  name: string
  sourcePath: string
  skillsets: string[]
}

/**
 * The cascade layer a preference key belongs to. Higher tiers override lower
 * ones via RULE_KIND_TIER; within a tier, {@link isMoreSpecific} ranks keys.
 * This is the single taxonomy the precedence ordering and every UI
 * explanation share.
 *   default    `*`                               every skill
 *   path-glob  `**`, or a path with `/` and `*`   skill folders matching the glob
 *   name       a name without `/` or `**`         the public name; `*` globs within it
 *   skillset   `skillset:<name>`                 skills declaring that skillset
 *   path       a path with `/` and no `*`        one skill folder
 */
type RuleKind = 'default' | 'path-glob' | 'name' | 'skillset' | 'path'

const RULE_KIND_TIER: Record<RuleKind, number> = {
  default: 0,
  'path-glob': 1,
  name: 2,
  skillset: 3,
  path: 4,
}

/** Names the cascade layer of a preference key from its text alone. */
function classifyPreferenceKey(key: string): RuleKind {
  if (key === '*') return 'default'
  if (key.startsWith('skillset:')) return 'skillset'
  // `**` crosses folders, so a key with it is a path glob even without `/`.
  if (!key.includes('/') && !key.includes('**')) return 'name'
  return key.includes('*') ? 'path-glob' : 'path'
}

/**
 * The salient human token in a key: the skillset name, the skill name, the
 * last folder of an exact path, or the whole glob. Empty for the default.
 */
function ruleKeyLabel(key: string): string {
  const kind = classifyPreferenceKey(key)

  if (kind === 'default') return ''
  if (kind === 'skillset') return key.slice('skillset:'.length)
  if (kind === 'path') return key.split('/').filter(Boolean).pop() ?? key
  return key
}

function preferenceKeySpecificity(key: string): number {
  return RULE_KIND_TIER[classifyPreferenceKey(key)]
}

/**
 * A preference key without the optional leading `./` of a path key, so
 * `./skills/x` and `skills/x` are one rule in matching and ranking.
 */
function withoutLeadingDotSlash(key: string): string {
  return key.startsWith('./') ? key.slice(2) : key
}

/** The number of `*` characters in a key, so `**` counts as two. */
function wildcardCount(key: string): number {
  return key.split('*').length - 1
}

/** The number of non-`*` characters in a key, ignoring a leading `./`. */
function literalCount(key: string): number {
  return withoutLeadingDotSlash(key).length - wildcardCount(key)
}

/**
 * Returns true if candidate is a better (more specific) match than current.
 * Compares the cascade layer first. Within a layer, the key with more non-`*`
 * characters wins, then the key with fewer `*` characters, so `review` beats
 * `review*` and `shared/*` beats `shared/**`. Equal keys return false, which
 * leaves the first declared key in place.
 */
function isMoreSpecific(candidate: string, current: string | null): boolean {
  if (!current) return true
  const candidateTier = preferenceKeySpecificity(candidate)
  const currentTier = preferenceKeySpecificity(current)

  if (candidateTier !== currentTier) return candidateTier > currentTier

  const candidateLiterals = literalCount(candidate)
  const currentLiterals = literalCount(current)

  if (candidateLiterals !== currentLiterals) {
    return candidateLiterals > currentLiterals
  }

  return wildcardCount(candidate) < wildcardCount(current)
}

/**
 * Whether a path key, without its leading `./`, selects a skill folder. It
 * uses the instruction-source globs (`*` within a segment, `**` across
 * segments), except that a trailing `/**` also selects the folder it starts
 * from: a skill is a folder, so `shared/**` selects a skill at `shared` as well
 * as `shared/review`, and `**` selects a skill at the project root.
 */
function pathKeyMatches(pathKey: string, sourcePath: string): boolean {
  if (compilePathMatcher(pathKey)(sourcePath)) return true
  if (pathKey === '**') return sourcePath === ''
  if (!pathKey.endsWith('/**')) return false
  return compilePathMatcher(pathKey.slice(0, -'/**'.length))(sourcePath)
}

/**
 * Whether a preference key selects a skill. Path keys match the skill's
 * folder from the project root (see {@link pathKeyMatches}), ignoring a
 * leading `./`. Name keys match the public name, where `*` globs within the
 * name.
 */
function preferenceKeyMatches(key: string, skill: SkillIdentity): boolean {
  const kind = classifyPreferenceKey(key)

  if (kind === 'default') return true
  if (kind === 'skillset') {
    return skill.skillsets.includes(key.slice('skillset:'.length))
  }

  if (kind === 'name') return compilePathMatcher(key)(skill.name)

  return pathKeyMatches(withoutLeadingDotSlash(key), skill.sourcePath)
}

/** Returns the public runtime directory name used under `.agents/skills`. */
function runtimeDirectoryName(skillName: string): string {
  return skillName
}

// Shared policy decision functions
//
// These are the canonical implementations used by both generation and
// verification. Keep policy-decision logic here so the two pipelines
// cannot drift apart.

/** Converts a preference value to a boolean enablement decision. */
function preferenceValueToBoolean(value: unknown): boolean {
  if (value === 'disabled') return false
  if (value === 'enabled') return true
  if (typeof value === 'string' && value.startsWith('file:')) return true
  return Boolean(value)
}

/**
 * The path glob key that selects every skill under a folder from the project
 * root, such as `skills/skills/**`. The project root itself is `./**`.
 */
function pathGlobKeyUnder(relativeDir: string): string {
  return relativeDir === '' || relativeDir === '.'
    ? './**'
    : `${relativeDir}/**`
}

/** Finds the most specific preference key that selects a skill, with its value. */
function bestPolicyMatch(
  preferences: Record<string, unknown> | undefined,
  skill: SkillIdentity,
): { enabled: unknown; pattern: string } | null {
  let best: { enabled: unknown; pattern: string } | null = null

  for (const [pattern, enabled] of Object.entries(preferences || {})) {
    if (!preferenceKeyMatches(pattern, skill)) {
      continue
    }

    if (isMoreSpecific(pattern, best?.pattern ?? null)) {
      best = { pattern, enabled }
    }
  }

  return best
}

/**
 * The spelling-independent form of a preference key: path keys always carry a
 * leading `./`, so `shared/**` and `./shared/**` share one identity. Every other
 * key is its own identity; none of them can start with `./`.
 */
function preferenceKeyIdentity(key: string): string {
  const kind = classifyPreferenceKey(key)

  if (kind !== 'path' && kind !== 'path-glob') return key
  return `./${withoutLeadingDotSlash(key)}`
}

/**
 * Lays one layer of skill preferences over another: the later layer wins per
 * key, where `./x` and `x` are one key in either layer and either spelling.
 * Used between bases and for the user layer on top of them.
 */
function overlaySkillPreferences(
  earlier: Record<string, unknown>,
  later: Record<string, unknown>,
): Record<string, unknown> {
  const laterIdentities = new Set(Object.keys(later).map(preferenceKeyIdentity))
  const kept = Object.entries(earlier).filter(
    ([key]) => !laterIdentities.has(preferenceKeyIdentity(key)),
  )

  return { ...Object.fromEntries(kept), ...later }
}

/**
 * Merges base and user skill preferences: the one merge generate, doctor and
 * the dashboard all apply. The user wins per key (see
 * {@link overlaySkillPreferences}), and when the user declares `"*"`, base
 * preferences are dropped entirely so higher-specificity base patterns do not
 * leak through.
 */
function mergeSkillPreferences(
  baseSkills: Record<string, unknown>,
  userSkills: Record<string, unknown>,
): Record<string, unknown> {
  if ('*' in userSkills) return { ...userSkills }
  return overlaySkillPreferences(baseSkills, userSkills)
}

/**
 * Collects package directory paths from `file:<path>` preference values.
 * Used by both generation and verification to inject implicit global sources.
 */
function implicitSourcePathsFromFilePreferences(
  skills: Record<string, unknown> | undefined,
): string[] {
  if (!skills) return []
  const paths: string[] = []

  for (const value of Object.values(skills)) {
    if (typeof value === 'string' && value.startsWith('file:')) {
      paths.push(value.slice('file:'.length))
    }
  }

  return paths
}

export {
  bestPolicyMatch,
  classifyPreferenceKey,
  implicitSourcePathsFromFilePreferences,
  isMoreSpecific,
  listSkillDirectories,
  mergeSkillPreferences,
  mergeSources,
  normalizeSources,
  overlaySkillPreferences,
  parseSkillFile,
  pathGlobKeyUnder,
  pathKeyMatches,
  preferenceKeyIdentity,
  preferenceKeyMatches,
  preferenceKeySpecificity,
  preferenceValueToBoolean,
  publicNameForFolderScopedSkill,
  resolveSourcePath,
  ruleKeyLabel,
  runtimeDirectoryName,
  skillFrontmatterProblems,
  scopeOfScopedSource,
  skillNamePattern,
  withoutLeadingDotSlash,
  type ResolvedSources,
  type RuleKind,
  type SkillContext,
  type SkillFrontmatter,
  type SkillFrontmatterProblem,
  type SkillIdentity,
  type SkillSources,
  type SourceExposure,
}
