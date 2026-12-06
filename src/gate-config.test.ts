import { expect, test } from 'vitest'

import { HARNESS_IDS } from './agents/index.ts'
import { resolveRootHarnesses, validateRootHarnesses } from './gate-config.ts'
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
