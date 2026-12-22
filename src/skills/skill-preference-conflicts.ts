import { parse } from '../vendor/jsonc-parser.mjs'
import { isRecord } from '../validation.ts'
import {
  classifyPreferenceKey,
  isMoreSpecific,
  pathKeyMatches,
  preferenceKeyIdentity,
  withoutLeadingDotSlash,
} from './skill-helpers.ts'

type PreferenceState = 'disabled' | 'enabled'

type UserPreference = {
  key: string
  state: PreferenceState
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

/**
 * Whether two path keys can select the same folder. A concrete path overlaps
 * a glob it matches; two globs overlap when their literal prefixes do.
 */
function pathsOverlap(left: string, right: string): boolean {
  const leftConcrete = !left.includes('*')
  const rightConcrete = !right.includes('*')

  if (leftConcrete && rightConcrete) return left === right
  if (leftConcrete) return pathKeyMatches(right, left)
  if (rightConcrete) return pathKeyMatches(left, right)
  return segmentsOverlap(left, right)
}

/** The last folder of a path key, which usually carries the skill's name. */
function lastSegment(key: string): string {
  return key.split('/').filter(Boolean).pop() ?? key
}

/**
 * Whether two preference keys can select the same skill, judged from the keys
 * alone. `skillset:` keys overlap only with themselves and the universal
 * default, because their reach depends on the skill inventory. A name or name
 * glob overlaps a path when it matches the path's last folder.
 */
function preferenceMatches(targetKey: string, candidateKey: string): boolean {
  if (candidateKey === targetKey) return true

  const candidateKind = classifyPreferenceKey(candidateKey)
  const targetKind = classifyPreferenceKey(targetKey)

  if (candidateKind === 'default' || targetKind === 'default') return true
  if (candidateKind === 'skillset' || targetKind === 'skillset') return false

  const candidateIsName =
    candidateKind === 'name' || candidateKind === 'name-glob'
  const targetIsName = targetKind === 'name' || targetKind === 'name-glob'

  if (candidateIsName && targetIsName) {
    return segmentsOverlap(candidateKey, targetKey)
  }

  if (candidateIsName) {
    return segmentsOverlap(candidateKey, lastSegment(targetKey))
  }

  if (targetIsName) {
    return segmentsOverlap(lastSegment(candidateKey), targetKey)
  }

  return pathsOverlap(
    withoutLeadingDotSlash(candidateKey),
    withoutLeadingDotSlash(targetKey),
  )
}

/**
 * Names which of two matching keys the resolver picks, with the reason. It
 * applies the resolver's own precedence (`isMoreSpecific`, the rule
 * `bestPolicyMatch` uses): rule kind first, then pattern specificity, then the
 * key declared first in the file.
 */
function conflictWarningDetail(
  key: string,
  conflict: UserPreference,
  keyDeclaredFirst: boolean,
): string {
  if (isMoreSpecific(key, conflict.key)) {
    return `${conflict.key}: ${conflict.state} (less specific; ${key} wins)`
  }

  if (isMoreSpecific(conflict.key, key)) {
    return `${conflict.key}: ${conflict.state} (more specific; it still wins)`
  }

  return keyDeclaredFirst
    ? `${conflict.key}: ${conflict.state} (same specificity; ${key} is declared first and wins)`
    : `${conflict.key}: ${conflict.state} (same specificity; it is declared first and still wins)`
}

/**
 * Warnings for existing opposite-state preferences that still match this key,
 * each naming the key generate will apply.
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
  const identity = preferenceKeyIdentity(key)
  // A key already in the file, in any spelling, keeps its place; a new key is
  // appended last.
  const existingIndex = preferences.findIndex(
    (preference) => preferenceKeyIdentity(preference.key) === identity,
  )
  const keyIndex = existingIndex === -1 ? preferences.length : existingIndex
  const conflicts = preferences
    .map((preference, index) => ({ preference, index }))
    .filter(
      ({ preference }) =>
        preferenceKeyIdentity(preference.key) !== identity &&
        preference.state !== state &&
        preferenceMatches(key, preference.key),
    )

  if (conflicts.length === 0) return []

  const details = conflicts.map(({ preference, index }) =>
    conflictWarningDetail(key, preference, keyIndex < index),
  )

  return [
    `Warning: ${key} is also matched by existing ${details.join(', ')}.`,
    'Resolution uses specificity first; when specificity ties, the first matching entry in file order wins.',
  ]
}

export { skillPreferenceConflicts }
