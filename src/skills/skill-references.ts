/**
 * Parsed form of the quasi-standard `repo:value` skill reference. The value is
 * intentionally opaque so callers can use either public skill names or source
 * paths while sharing the same matching rules.
 */
export type SkillReferenceParts = {
  repoName: string
  value: string
}

/**
 * Inputs used to derive every supported alias for a discovered skill. Aliases
 * keep old path-based preferences valid while the UI nudges users toward the
 * shorter `repo:skill-name` form.
 */
export type SkillReferenceAliasesOptions = {
  relativePath: string
  repoName: string
  skillName: string
}

/** Matches any syntactically complete `repo:value` preference key. */
export const skillReferencePattern = /^[^\s:]+:[^\s:]+$/

/** Matches concrete source keys only; wildcards are intentionally rejected. */
export const concreteSkillSourcePattern = /^[^\s*:]+:[^\s*]+$/

/** Builds the canonical textual representation for a skill reference. */
export function skillReference(repoName: string, value: string): string {
  return `${repoName}:${value}`
}

/** Parses the first `:` as the repo/value separator and leaves the value opaque. */
export function parseSkillReference(value: string): SkillReferenceParts | null {
  const separatorIndex = value.indexOf(':')
  if (separatorIndex === -1) {
    return null
  }

  return {
    repoName: value.slice(0, separatorIndex),
    value: value.slice(separatorIndex + 1),
  }
}

/** Returns the preferred short preference key for a repo-scoped skill. */
export function shortSkillReference({
  repoName,
  skillName,
}: {
  repoName: string
  skillName: string
}): string {
  return skillReference(repoName, skillName)
}

/**
 * Returns all preference keys that should match a skill source. This exists so
 * lock validation and generation agree on backward-compatible aliases.
 */
export function skillReferenceAliases({
  relativePath,
  repoName,
  skillName,
}: SkillReferenceAliasesOptions): string[] {
  return [
    shortSkillReference({ repoName, skillName }),
    skillReference(repoName, relativePath),
    skillReference(repoName, `./${relativePath}`),
  ]
}

/** Scores glob patterns by non-wildcard character count for tie breaking. */
export function skillReferencePatternSpecificity(pattern: string): number {
  return pattern.replace(/\*/g, '').length
}

/**
 * Matches a reference against exact and `*` glob patterns in both repo and value
 * positions. Path values are normalized so `./foo` and `foo` are equivalent
 * without treating `.foo` as `foo`.
 */
export function skillReferenceMatchesPattern(
  reference: string,
  pattern: string,
): boolean {
  const referenceParts = parseSkillReference(reference)
  const patternParts = parseSkillReference(pattern)
  if (!referenceParts || !patternParts) {
    return reference === pattern || pattern === '*'
  }

  return (
    globPartMatches(referenceParts.repoName, patternParts.repoName) &&
    globPartMatches(
      normalizePathValue(referenceParts.value),
      normalizePathValue(patternParts.value),
    )
  )
}

/** Normalizes path-like reference values before matching aliases. */
function normalizePathValue(value: string): string {
  return value.startsWith('./') ? value.slice(2) : value
}

/** Applies simple `*` glob matching to one reference segment. */
function globPartMatches(value: string, pattern: string): boolean {
  const expression = new RegExp(
    `^${pattern.split('*').map(escapeRegExp).join('.*')}$`,
  )
  return expression.test(value)
}

/** Escapes user-authored preference text before embedding it in a RegExp. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
