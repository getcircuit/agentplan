import { expect, test } from 'vitest'

import { HARNESS_IDS } from './agents/index.ts'
import {
  enabledHarnesses,
  harnessPreferencesForReading,
  resolveRootHarnesses,
  validateRootHarnesses,
} from './gate-config.ts'
import type { ValidationIssue } from './validation.ts'

const knownHarness = HARNESS_IDS[0]

test('validateRootHarnesses accepts known harness ids with enabled/disabled values', () => {
  const errors: ValidationIssue[] = []
  const harnesses = validateRootHarnesses(
    { [knownHarness]: 'disabled' },
    HARNESS_IDS,
    errors,
  )

  expect(errors).toEqual([])
  expect(harnesses).toEqual({ [knownHarness]: 'disabled' })
})

test('validateRootHarnesses rejects an unknown harness id', () => {
  const errors: ValidationIssue[] = []

  validateRootHarnesses({ 'not-a-harness': 'enabled' }, HARNESS_IDS, errors)

  expect(errors).toEqual([
    {
      path: 'harnesses.not-a-harness',
      message: 'is not a supported harness',
    },
  ])
})

test('validateRootHarnesses rejects a value outside enabled/disabled', () => {
  const errors: ValidationIssue[] = []

  validateRootHarnesses({ [knownHarness]: 'maybe' }, HARNESS_IDS, errors)

  expect(errors).toEqual([
    {
      path: `harnesses.${knownHarness}`,
      message: 'must be "enabled" or "disabled"',
    },
  ])
})

test('resolveRootHarnesses merges user over base', () => {
  const result = resolveRootHarnesses(
    { [knownHarness]: 'disabled' },
    { [knownHarness]: 'enabled' },
  )

  expect(result).toEqual({ ok: true, value: { [knownHarness]: 'enabled' } })
})

test('resolveRootHarnesses blames the base config when the base entry is broken', () => {
  const result = resolveRootHarnesses({ [knownHarness]: 'nope' }, undefined)

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.source).toBe('base')
})

test('resolveRootHarnesses blames the merged config when only the user entry is broken', () => {
  const result = resolveRootHarnesses(
    { [knownHarness]: 'enabled' },
    { 'not-a-harness': 'enabled' },
  )

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.source).toBe('merged')
})

test('enabledHarnesses lets an explicit preference win over detection', () => {
  const [explicitOn, explicitOff, detectedOnly, neither] = HARNESS_IDS

  const enabled = enabledHarnesses(
    { [explicitOn]: 'enabled', [explicitOff]: 'disabled' },
    new Set([explicitOff, detectedOnly]),
  )

  expect(enabled.has(explicitOn)).toBe(true)
  expect(enabled.has(explicitOff)).toBe(false)
  expect(enabled.has(detectedOnly)).toBe(true)
  expect(enabled.has(neither)).toBe(false)
})

test('harnessPreferencesForReading merges user over base and drops invalid values', () => {
  const [overridden, baseOnly, invalidInUser] = HARNESS_IDS

  const preferences = harnessPreferencesForReading(
    {
      [overridden]: 'disabled',
      [baseOnly]: 'enabled',
      [invalidInUser]: 'enabled',
    },
    { [overridden]: 'enabled', [invalidInUser]: 'sometimes' },
  )

  expect(preferences).toEqual({
    [overridden]: 'enabled',
    [baseOnly]: 'enabled',
  })
})

test('harnessPreferencesForReading ignores a harnesses value that is not an object', () => {
  expect(harnessPreferencesForReading('enabled', undefined)).toEqual({})
})
