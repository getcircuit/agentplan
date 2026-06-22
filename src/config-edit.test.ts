import { expect, test } from 'vitest'

import { editConfig } from './config-edit.ts'

const base = `{
  // keep me
  "skills": {
    "*": "enabled" // and me
  }
}
`

test('skill.set inserts a preference, preserving comments', () => {
  const result = editConfig(base, {
    kind: 'skill.set',
    key: 'frontend:demo',
    state: 'disabled',
  })
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toContain('keep me')
  expect(result.text).toContain('// and me')
  expect(result.text).toContain('"frontend:demo": "disabled"')
  expect(result.changed).toBe(true)
})

test('skill.set replaces an existing value in place', () => {
  const result = editConfig(base, {
    kind: 'skill.set',
    key: '*',
    state: 'disabled',
  })
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toMatch(/"\*":\s*"disabled"/)
  expect(result.text).not.toMatch(/"\*":\s*"enabled"/)
})

test('skill.unset removes a preference key', () => {
  const withKey = editConfig(base, {
    kind: 'skill.set',
    key: 'frontend:demo',
    state: 'disabled',
  })
  expect(withKey.ok).toBe(true)
  if (!withKey.ok) return
  const removed = editConfig(withKey.text, {
    kind: 'skill.unset',
    key: 'frontend:demo',
  })
  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(removed.text).not.toContain('frontend:demo')
  expect(removed.text).toContain('keep me')
})

test('skillset.set writes a skillset: key', () => {
  const result = editConfig(base, {
    kind: 'skillset.set',
    name: 'product-web',
    state: 'enabled',
  })
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toContain('"skillset:product-web": "enabled"')
})

test('target.set creates the targets section when absent', () => {
  const result = editConfig(base, {
    kind: 'target.set',
    agentId: 'cursor',
    state: 'disabled',
  })
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toMatch(/"targets":\s*\{[\s\S]*"cursor":\s*"disabled"/)
})

test('rejects an unknown agent id', () => {
  const result = editConfig(base, {
    kind: 'target.set',
    agentId: 'nope',
    state: 'enabled',
  })
  expect(result).toEqual({ ok: false, error: 'Unknown agent: nope' })
})

test('rejects an invalid skill key without touching the text', () => {
  const result = editConfig(base, {
    kind: 'skill.set',
    key: 'bad key with spaces',
    state: 'enabled',
  })
  expect(result.ok).toBe(false)
})
