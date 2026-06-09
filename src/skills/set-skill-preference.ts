import { stripJsonComments } from '../jsonc.ts'
import { skillPreferenceKeyPatternSource } from '../user-config-contract.ts'

type PreferenceState = 'disabled' | 'enabled'

type UserPreference = {
  key: string
  state: PreferenceState
}

type Specificity = {
  literalLength: number
  tier: number
}

type SetSkillPreferenceOptions = {
  /** Raw config file content (JSONC text). */
  configText: string
  key: string
  state: PreferenceState
}

/** Result of updating a skill preference in config text. */
type SetSkillPreferenceResult =
  | { ok: true; updatedText: string; conflictWarnings: string[] }
  | { ok: false; error: string }

const preferenceKeyPattern = new RegExp(skillPreferenceKeyPatternSource)

/** Escapes a user-authored preference key before embedding it in a RegExp. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Detects the file newline so CLI edits do not churn user formatting. */
function detectNewline(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

/** Finds the matching object brace while ignoring strings and JSONC comments. */
function findMatchingBrace(text: string, openingBraceIndex: number): number {
  let depth = 0
  let inString = false
  let escaped = false
  let inLineComment = false
  let inBlockComment = false

  for (let index = openingBraceIndex; index < text.length; index += 1) {
    const character = text[index]
    const nextCharacter = text[index + 1]

    if (inLineComment) {
      if (character === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (character === '*' && nextCharacter === '/') {
        inBlockComment = false
        index += 1
      }
      continue
    }
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') {
      inString = true
      continue
    }
    if (character === '/' && nextCharacter === '/') {
      inLineComment = true
      index += 1
      continue
    }
    if (character === '/' && nextCharacter === '*') {
      inBlockComment = true
      index += 1
      continue
    }
    if (character === '{') depth += 1
    if (character === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }

  return -1
}

/** Locates the `skills` object so the CLI can edit one preference in place. */
function skillsObjectRange(
  text: string,
): { end: number; start: number } | null {
  const propertyMatch = text.match(/"skills"\s*:/)
  if (!propertyMatch || propertyMatch.index === undefined) return null
  const openingBraceIndex = text.indexOf('{', propertyMatch.index)
  if (openingBraceIndex === -1) return null
  const closingBraceIndex = findMatchingBrace(text, openingBraceIndex)
  if (closingBraceIndex === -1) return null
  return { start: openingBraceIndex, end: closingBraceIndex }
}

/** Replaces an existing preference value inside the `skills` object if present. */
function replaceExistingPreference(
  text: string,
  range: { end: number; start: number },
  key: string,
  state: PreferenceState,
): string | null {
  const skillsText = text.slice(range.start, range.end + 1)
  const pattern = new RegExp(
    `(${escapeRegExp(JSON.stringify(key))}\\s*:\\s*)"(?:disabled|enabled|file:[^"]*)"`,
  )
  if (!pattern.test(skillsText)) return null
  const updatedSkillsText = skillsText.replace(
    pattern,
    `$1${JSON.stringify(state)}`,
  )
  return `${text.slice(0, range.start)}${updatedSkillsText}${text.slice(range.end + 1)}`
}

/** Inserts a missing preference while preserving comments already inside `skills`. */
function insertPreference(
  text: string,
  range: { end: number; start: number },
  key: string,
  state: PreferenceState,
): string {
  const newline = detectNewline(text)
  const inner = text.slice(range.start + 1, range.end)
  const normalizedInner = stripJsonComments(inner).trim()
  const propertyIndent = text.match(/^([ \t]*)"skills"\s*:/m)?.[1] ?? '  '
  const entryIndent = `${propertyIndent}  `
  const needsLeadingComma =
    normalizedInner !== '' && !normalizedInner.endsWith(',')
  const insertionPrefix =
    normalizedInner === ''
      ? `${newline}${entryIndent}`
      : `${needsLeadingComma ? ',' : ''}${newline}${entryIndent}`
  const insertion = `${insertionPrefix}${JSON.stringify(key)}: ${JSON.stringify(state)}${newline}${propertyIndent}`
  return `${text.slice(0, range.end)}${insertion}${text.slice(range.end)}`
}

/** Reads existing user preferences from the skills object without requiring strict JSONC parsing. */
function existingPreferences(
  text: string,
  range: { end: number; start: number },
): UserPreference[] {
  const skillsText = stripJsonComments(text.slice(range.start, range.end + 1))
  const preferences: UserPreference[] = []
  const pattern = /"((?:\\.|[^"\\])+)"\s*:\s*"(disabled|enabled)"/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(skillsText)) !== null) {
    preferences.push({
      key: JSON.parse(`"${match[1]}"`) as string,
      state: match[2] as PreferenceState,
    })
  }
  return preferences
}

function segmentsOverlap(left: string, right: string): boolean {
  if (left === '*' || right === '*') {
    return true
  }
  if (!left.includes('*') && !right.includes('*')) {
    return left === right
  }

  const leftPrefix = left.split('*')[0]
  const rightPrefix = right.split('*')[0]
  return (
    leftPrefix.startsWith(rightPrefix) || rightPrefix.startsWith(leftPrefix)
  )
}

/** Simple preference overlap check for conflict warnings, mirroring supported key grammar. */
function preferenceMatches(targetKey: string, candidateKey: string): boolean {
  if (
    candidateKey === targetKey ||
    candidateKey === '*' ||
    candidateKey === '*:*'
  )
    return true
  if (candidateKey.startsWith('skillset:') || targetKey.startsWith('skillset:'))
    return candidateKey === targetKey

  const [candidateRepo, candidateSkill] = candidateKey.split(':')
  const [targetRepo, targetSkill] = targetKey.split(':')
  if (!candidateRepo || !candidateSkill || !targetRepo || !targetSkill)
    return false
  const repoMatches = segmentsOverlap(candidateRepo, targetRepo)
  const skillMatches = segmentsOverlap(candidateSkill, targetSkill)
  return repoMatches && skillMatches
}

function preferenceSpecificity(key: string): Specificity {
  if (key === '*' || key === '*:*') {
    return { tier: 0, literalLength: 0 }
  }
  if (key.startsWith('skillset:')) {
    return { tier: 2, literalLength: key.replaceAll('*', '').length }
  }
  return {
    tier: key.includes('*') ? 1 : 3,
    literalLength: key.replaceAll('*', '').length,
  }
}

function compareSpecificity(left: string, right: string): number {
  const leftSpecificity = preferenceSpecificity(left)
  const rightSpecificity = preferenceSpecificity(right)
  if (leftSpecificity.tier !== rightSpecificity.tier) {
    return leftSpecificity.tier - rightSpecificity.tier
  }
  return leftSpecificity.literalLength - rightSpecificity.literalLength
}

function conflictWarningDetail(key: string, conflict: UserPreference): string {
  const comparison = compareSpecificity(key, conflict.key)
  if (comparison > 0) {
    return `${conflict.key}: ${conflict.state} (less specific; ${key} wins)`
  }
  if (comparison < 0) {
    return `${conflict.key}: ${conflict.state} (more specific; it still wins)`
  }
  return `${conflict.key}: ${conflict.state} (same specificity; later entries win)`
}

/** Returns warnings for existing opposite-state prefs that may still affect this key. */
function conflictWarnings(
  preferences: UserPreference[],
  key: string,
  state: PreferenceState,
): string[] {
  const conflicts = preferences.filter(
    (preference) =>
      preference.key !== key &&
      preference.state !== state &&
      preferenceMatches(key, preference.key),
  )
  if (conflicts.length === 0) return []

  return [
    `Warning: ${key} is also matched by existing ${conflicts.map((preference) => conflictWarningDetail(key, preference)).join(', ')}.`,
    'Resolution uses specificity first; when specificity ties, the last matching entry wins. Run agentplan skills generate to confirm final resolved skill state.',
  ]
}

/** Sets one user preference in the provided user-owned skill config text. */
function setSkillPreference({
  configText,
  key,
  state,
}: SetSkillPreferenceOptions): SetSkillPreferenceResult {
  if (!preferenceKeyPattern.test(key)) {
    return { ok: false, error: `Invalid skill preference key: ${key}` }
  }

  const range = skillsObjectRange(configText)
  if (!range) {
    return {
      ok: false,
      error: 'Could not find "skills" object in workspace skill config.',
    }
  }

  const preferences = existingPreferences(configText, range)
  const updated =
    replaceExistingPreference(configText, range, key, state) ??
    insertPreference(configText, range, key, state)

  return {
    ok: true,
    updatedText: updated,
    conflictWarnings: conflictWarnings(preferences, key, state),
  }
}

export { setSkillPreference }
