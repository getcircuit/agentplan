import { parse } from '../vendor/jsonc-parser.mjs'
import { isRecord } from '../validation.ts'

type PreferenceState = 'disabled' | 'enabled'

type UserPreference = {
  key: string
  state: PreferenceState
}

type Specificity = {
  literalLength: number
  tier: number
}

/** Reads enabled/disabled skill preferences from config text via the JSONC parser. */
function readPreferences(configText: string): UserPreference[] {
  const config = parse(configText)

  if (!isRecord(config) || !isRecord(config.skills)) return []

  const preferences: UserPreference[] = []

  for (const [key, value] of Object.entries(config.skills)) {
    if (value === 'enabled' || value === 'disabled') {
      preferences.push({ key, state: value })
    }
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
  ) {
    return true
  }

  if (
    candidateKey.startsWith('skillset:') ||
    targetKey.startsWith('skillset:')
  ) {
    return candidateKey === targetKey
  }

  const [candidateRepo, candidateSkill] = candidateKey.split(':')
  const [targetRepo, targetSkill] = targetKey.split(':')

  if (!candidateRepo || !candidateSkill || !targetRepo || !targetSkill) {
    return false
  }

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

  return `${conflict.key}: ${conflict.state} (same specificity; first-declared wins)`
}

/**
 * Warnings for existing opposite-state preferences that still match this key.
 * On a specificity tie the resolver keeps the first matching entry in file
 * order (see bestPolicyMatch), so the copy says first-declared, not last.
 */
function skillPreferenceConflicts({
  configText,
  key,
  state,
}: {
  configText: string
  key: string
  state: PreferenceState
}): string[] {
  const preferences = readPreferences(configText)
  const conflicts = preferences.filter(
    (preference) =>
      preference.key !== key &&
      preference.state !== state &&
      preferenceMatches(key, preference.key),
  )

  if (conflicts.length === 0) return []

  return [
    `Warning: ${key} is also matched by existing ${conflicts.map((preference) => conflictWarningDetail(key, preference)).join(', ')}.`,
    'Resolution uses specificity first; when specificity ties, the first matching entry in file order wins.',
  ]
}

export { skillPreferenceConflicts }
