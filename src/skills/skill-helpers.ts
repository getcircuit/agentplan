import fs from 'node:fs'
import path from 'node:path'

import type { SourceBucket } from '../declared-config.ts'
import { expandHome, normalizedRelativePath } from '../paths.ts'
import { escapeRegExp } from '../validation.ts'
import {
  skillReference,
  skillReferenceMatchesPattern,
  skillReferencePatternSpecificity,
} from './skill-references.ts'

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
 * Records one dropped worktree-shadow directory so the generate report can
 * print it as a dim notice. The notice exists so the shadow rule documents
 * itself in the output and the next person hitting a related case does not
 * have to grep the source to learn what was skipped.
 */
type ShadowSkip = {
  /** Relative path of the dropped dir (e.g. `frontend.worktrees-foo`). */
  path: string
  /** The canonical sibling whose presence triggered the skip. */
  canonical: string
}

/**
 * Resolves one source path, including a single glob segment, into existing
 * directories. Missing sources are ignored so optional folders do not break sync.
 * Worktree shadows of canonical siblings are dropped; pass `shadowSink` to
 * receive a record of each skip so callers can surface it in their report.
 */
function resolveSourcePath(
  ctx: SkillContext,
  sourcePath: string,
  shadowSink?: ShadowSkip[],
): string[] {
  // A leading `~` is the home directory, so a personal skills folder can be
  // declared as `~/Projects/skills` rather than a brittle `../../` chain.
  const expandedPath = expandHome(sourcePath)
  const absolutePath = path.resolve(ctx.rootDir, expandedPath)

  if (!expandedPath.includes('*')) {
    if (
      fs.existsSync(absolutePath) &&
      fs.statSync(absolutePath).isDirectory() &&
      !fs.lstatSync(absolutePath).isSymbolicLink()
    ) {
      return [absolutePath]
    }

    return []
  }

  const segments = expandedPath.split('/')
  const globIndex = segments.findIndex((segment) => segment.includes('*'))

  if (globIndex === -1) {
    return []
  }

  const parentPath = path.resolve(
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

  // Worktree shadows live next to their canonical repo and reuse its name
  // as a dotted prefix (e.g. `frontend.worktrees-foo/` next to `frontend/`,
  // `backend.docs-bar/` next to `backend/`). Their skills
  // duplicate the canonical scope and the dotted namespace cannot satisfy
  // the skill-name validator, so the discovery layer drops them up front.
  // The shadow rule is precise: only entries whose pre-dot prefix is itself
  // a sibling directory that matched the same glob are skipped, leaving
  // legitimate dotted directory names (with no canonical twin) alone.
  const canonicalNames = new Set(
    entries
      .filter(
        (entry) =>
          !entry.name.startsWith('.') &&
          !entry.name.includes('.') &&
          entry.isDirectory() &&
          globRegex.test(entry.name),
      )
      .map((entry) => entry.name),
  )

  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue
    }

    if (!entry.isDirectory() || !globRegex.test(entry.name)) {
      continue
    }

    const dotIndex = entry.name.indexOf('.')

    if (dotIndex !== -1) {
      const canonicalName = entry.name.slice(0, dotIndex)

      if (canonicalNames.has(canonicalName)) {
        shadowSink?.push({
          path: path.relative(ctx.rootDir, path.join(parentPath, entry.name)),
          canonical: canonicalName,
        })
        continue
      }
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
  namespace: string,
  sourceSkillName: string,
): string {
  if (sourceSkillName === namespace) {
    return sourceSkillName
  }

  return `${namespace}-${sourceSkillName}`
}

/** Returns the canonical source identity string for a namespace + relative path. */
function sourceKey(namespace: string, relativePath: string): string {
  return skillReference(namespace, relativePath)
}

/** Derives namespace and namespace root from a resolved source directory for global vs scoped exposure. */
function sourceOwner(
  ctx: SkillContext,
  resolvedDir: string,
  exposure: SourceExposure,
): { exposure: SourceExposure; namespace: string; namespaceRoot: string } {
  const relative = normalizedRelativePath(
    path.relative(ctx.rootDir, resolvedDir),
  )

  if (exposure === 'global') {
    const [firstSegment] = relative.split('/')

    if (!firstSegment || firstSegment === '..' || relative.startsWith('../')) {
      return {
        exposure: 'global',
        namespace: path.basename(resolvedDir),
        namespaceRoot: resolvedDir,
      }
    }

    if (firstSegment.startsWith('.')) {
      return {
        exposure: 'global',
        namespace: 'workspace',
        namespaceRoot: path.join(ctx.rootDir, firstSegment),
      }
    }

    return {
      exposure: 'global',
      namespace: firstSegment,
      namespaceRoot: path.join(ctx.rootDir, firstSegment),
    }
  }

  const [firstSegment, secondSegment] = relative.split('/')

  if (firstSegment && secondSegment && !firstSegment.startsWith('.')) {
    return {
      exposure: 'scoped',
      namespace: firstSegment,
      namespaceRoot: path.join(ctx.rootDir, firstSegment),
    }
  }

  return { exposure: 'scoped', namespace: 'root', namespaceRoot: ctx.rootDir }
}

// Source normalization and merging

/** Normalizes a raw sources value into a typed ResolvedSources. Handles both flat { global, scoped } and nested agentplan { skills: { global, scoped } } shapes. */
function normalizeSources(value: unknown): ResolvedSources {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { global: [], scoped: [] }
  }

  // Handle nested agentplan shape: { skills: { global, scoped } }. This branch
  // is live: doctor-skills.ts resolvePolicy passes the raw `userSkills.sources`
  // slice straight to mergeSources -> normalizeSources, and the on-disk agentplan
  // config nests families under `sources` ({ skills, customAgents, instructions }),
  // so the user's `sources` reaches here with a `skills` key that must be unwrapped.
  const asNested = value as { skills?: unknown }

  if (asNested.skills !== undefined) {
    return normalizeSources(asNested.skills)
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

/** Checks whether a source string matches a preference pattern. */
function sourceMatchesPattern(source: string, pattern: string): boolean {
  return skillReferenceMatchesPattern(source, pattern)
}

/** Returns the specificity score for a source pattern string. */
function sourcePatternSpecificity(pattern: string): number {
  return skillReferencePatternSpecificity(pattern)
}

/** Expands source keys into their preference alias forms for matching. */
function sourcePreferenceAliases(sourceKeys: string[]): string[] {
  return sourceKeys.flatMap((key) => {
    const normalized = key.startsWith('./') ? key.slice(2) : key
    const separatorIndex = normalized.indexOf('/')

    if (separatorIndex === -1) {
      return [skillReference('root', normalized)]
    }

    const namespace = normalized.slice(0, separatorIndex)
    const sourcePath = normalized.slice(separatorIndex + 1)

    return [
      skillReference(namespace, sourcePath),
      skillReference(namespace, `./${sourcePath}`),
    ]
  })
}

/** Checks whether a source:-prefixed preference key matches any of the source keys. */
function sourcePreferenceKeyMatchesEntry(
  key: string,
  sourceKeys: string[],
): boolean {
  const pattern = key.slice('source:'.length)

  return sourceKeys.some(
    (sourceKey) =>
      skillReferenceMatchesPattern(
        `source:${sourceKey}`,
        `source:${pattern}`,
      ) ||
      skillReferenceMatchesPattern(
        `source:${sourceKey}`,
        `source:${pattern}/**`,
      ),
  )
}

/**
 * Checks whether a preference key matches a skill entry. Handles regular
 * source patterns (namespace:skill, source:path, *) and skillset: keys.
 */
function preferenceKeyMatchesEntry(
  key: string,
  sources: string[],
  skillsets: string[],
  sourceKeys: string[],
): boolean {
  if (key.startsWith('skillset:')) {
    return skillsets.includes(key.slice('skillset:'.length))
  }

  if (key.startsWith('source:')) {
    return sourcePreferenceKeyMatchesEntry(key, [...sourceKeys, ...sources])
  }

  return [...sources, ...sourcePreferenceAliases(sourceKeys)].some((source) =>
    sourceMatchesPattern(source, key),
  )
}

/**
 * The cascade layer a preference key belongs to, named. Higher tiers override
 * lower ones via RULE_KIND_TIER, so precedence never depends on a char-count
 * tiebreak between two orthogonal selectors (the bug where a cross-cutting
 * `*:name` and a `namespace:*` tied by string length). This is the single
 * taxonomy the precedence ordering and every UI explanation share.
 *   default       `*` / `*:*`        the universal default
 *   source        `source:<root>`    a whole source root
 *   group         `<ns>:*`           a namespace group default
 *   cross-cutting  `*:<value>` / bare `<name>`  pins a name across every namespace
 *   skillset      `skillset:<name>`  a named bundle
 *   exact         `<ns>:<value>`     one skill's own rule
 */
type RuleKind =
  | 'default'
  | 'source'
  | 'group'
  | 'cross-cutting'
  | 'skillset'
  | 'exact'

const RULE_KIND_TIER: Record<RuleKind, number> = {
  default: 0,
  source: 1,
  group: 2,
  'cross-cutting': 3,
  skillset: 4,
  exact: 5,
}

function classifyPreferenceKey(key: string): RuleKind {
  if (key === '*' || key === '*:*') return 'default'
  if (key.startsWith('source:')) return 'source'
  if (key.startsWith('skillset:')) return 'skillset'
  const colon = key.indexOf(':')

  // A bare skill name pins the name across namespaces; a trailing `*` only makes
  // it a name glob within the same layer.
  if (colon === -1) return 'cross-cutting'
  const repoWild = key.slice(0, colon).includes('*')
  const valueWild = key.slice(colon + 1).includes('*')

  if (repoWild && valueWild) return 'default'
  if (repoWild) return 'cross-cutting'
  if (valueWild) return 'group'
  return 'exact'
}

/** The salient human token in a key: the namespace for a group, otherwise the trailing leaf. Empty for the bare default. */
function ruleKeyLabel(key: string): string {
  const kind = classifyPreferenceKey(key)

  if (kind === 'default') return ''
  if (kind === 'group') return key.slice(0, key.indexOf(':'))
  const afterColon = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key

  return afterColon.split('/').filter(Boolean).pop() ?? afterColon
}

function preferenceKeySpecificity(key: string): number {
  return RULE_KIND_TIER[classifyPreferenceKey(key)]
}

/**
 * Returns true if candidate is a better (more specific) match than current.
 * Compares cascade layer first, then character count within the same layer.
 */
function isMoreSpecific(candidate: string, current: string | null): boolean {
  if (!current) return true
  const candidateTier = preferenceKeySpecificity(candidate)
  const currentTier = preferenceKeySpecificity(current)

  if (candidateTier !== currentTier) return candidateTier > currentTier
  return sourcePatternSpecificity(candidate) > sourcePatternSpecificity(current)
}

/** Checks whether a wildcard pattern matches a skill name. Handles undefined skillName gracefully. */
function wildcardMatches(
  pattern: string,
  skillName: string | undefined,
): boolean {
  if (!skillName) return false
  if (pattern === '*') return true
  if (!pattern.endsWith('*')) return pattern === skillName
  return skillName.startsWith(pattern.slice(0, -1))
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
 * Finds the most specific policy entry matching a skill. Handles bare public
 * names via wildcardMatches, colon-separated patterns via
 * preferenceKeyMatchesEntry, and skillset: prefixes.
 */
function bestPolicyMatch(
  preferences: Record<string, unknown> | undefined,
  skillName: string | undefined,
  sources: string[],
  skillsets: string[],
  sourceKeys: string[],
): { enabled: unknown; pattern: string } | null {
  let best: { enabled: unknown; pattern: string } | null = null

  for (const [pattern, enabled] of Object.entries(preferences || {})) {
    const matches = pattern.includes(':')
      ? preferenceKeyMatchesEntry(pattern, sources, skillsets, sourceKeys)
      : wildcardMatches(pattern, skillName)

    if (!matches) {
      continue
    }

    if (isMoreSpecific(pattern, best?.pattern ?? null)) {
      best = { pattern, enabled }
    }
  }

  return best
}

/**
 * Merges base and user skill preferences, respecting the universal-wildcard
 * reset convention: when the user declares `"*"`, base preferences are dropped
 * entirely so higher-specificity base patterns don't leak through.
 */
function mergeSkillPreferences(
  baseSkills: Record<string, unknown>,
  userSkills: Record<string, unknown>,
): Record<string, unknown> {
  const userDeclaresUniversalDefault = '*' in userSkills

  return userDeclaresUniversalDefault
    ? { ...userSkills }
    : { ...baseSkills, ...userSkills }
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
  parseSkillFile,
  preferenceKeyMatchesEntry,
  preferenceKeySpecificity,
  preferenceValueToBoolean,
  publicNameForFolderScopedSkill,
  resolveSourcePath,
  ruleKeyLabel,
  type ShadowSkip,
  runtimeDirectoryName,
  sourceKey,
  sourceOwner,
  wildcardMatches,
  type ResolvedSources,
  type RuleKind,
  type SkillContext,
  type SkillFrontmatter,
  type SkillSources,
  type SourceExposure,
}
