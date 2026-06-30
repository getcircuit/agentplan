import { expect, test } from 'vitest'

import { AGENT_IDS } from './agents/index.ts'
import { resolveRootTargets, validateRootTargets } from './gate-config.ts'
import type { ValidationIssue } from './validation.ts'

const knownAgent = AGENT_IDS[0]

test('validateRootTargets accepts known agent ids with enabled/disabled values', () => {
  const errors: ValidationIssue[] = []
  const targets = validateRootTargets(
    { [knownAgent]: 'disabled' },
    AGENT_IDS,
    errors,
  )

  expect(errors).toEqual([])
  expect(targets).toEqual({ [knownAgent]: 'disabled' })
})

test('validateRootTargets rejects an unknown agent id', () => {
  const errors: ValidationIssue[] = []

  validateRootTargets({ 'not-an-agent': 'enabled' }, AGENT_IDS, errors)

  expect(errors).toEqual([
    {
      path: 'targets.not-an-agent',
      message: 'uses an unsupported agent target',
    },
  ])
})

test('validateRootTargets rejects a value outside enabled/disabled', () => {
  const errors: ValidationIssue[] = []

  validateRootTargets({ [knownAgent]: 'maybe' }, AGENT_IDS, errors)

  expect(errors).toEqual([
    {
      path: `targets.${knownAgent}`,
      message: 'must be "enabled" or "disabled"',
    },
  ])
})

test('resolveRootTargets merges user over base', () => {
  const result = resolveRootTargets(
    { [knownAgent]: 'disabled' },
    { [knownAgent]: 'enabled' },
  )

  expect(result).toEqual({ ok: true, value: { [knownAgent]: 'enabled' } })
})

test('resolveRootTargets blames the base config when the base entry is broken', () => {
  const result = resolveRootTargets({ [knownAgent]: 'nope' }, undefined)

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.source).toBe('base')
})

test('resolveRootTargets blames the merged config when only the user entry is broken', () => {
  const result = resolveRootTargets(
    { [knownAgent]: 'enabled' },
    { 'not-an-agent': 'enabled' },
  )

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.source).toBe('merged')
})
