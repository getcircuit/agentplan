import { expect, test } from 'vitest'

import { customAgentsSurfaces } from '../../agents/index.ts'
import { type CanonicalAgent } from '../parse.ts'
import { resolveFrontmatter } from './traits.ts'

function surface(surfaceId: string) {
  const found = customAgentsSurfaces().find(
    ({ surface }) => surface.surfaceId === surfaceId,
  )
  if (!found) throw new Error(`no surface ${surfaceId}`)
  return found.surface
}

const baseAgent: CanonicalAgent = {
  name: 'route-reviewer',
  description: 'Reviews route changes',
  body: 'You review routes.',
  sourcePath: '.agents/agents/route-reviewer.md',
}

test('readonly: false resolves (no skip) and emits no readonly field where it is not allowlisted', () => {
  // claudeCode does not allowlist `readonly`. `readonly: false` is the permissive
  // default, so it is not an active restriction: the agent resolves and the
  // readonly trait simply contributes no field.
  const resolved = resolveFrontmatter(
    { ...baseAgent, readonly: false },
    surface('claudeCode'),
  )
  expect(resolved.kind).toBe('resolved')
  if (resolved.kind !== 'resolved') return
  expect(resolved.fields.map((f) => f.key)).not.toContain('readonly')
})

test('readonly: true expressed natively becomes a scalar readonly field (Cursor allowlist)', () => {
  // Cursor allowlists `readonly`, so the active restriction is expressed as a
  // native scalar field on the `core` slot, before any default frontmatter.
  const resolved = resolveFrontmatter(
    { ...baseAgent, readonly: true },
    surface('cursor'),
  )
  expect(resolved.kind).toBe('resolved')
  if (resolved.kind !== 'resolved') return
  const readonlyField = resolved.fields.find((f) => f.key === 'readonly')
  expect(readonlyField).toEqual({
    kind: 'scalar',
    key: 'readonly',
    value: 'true',
    escape: false,
  })
})

test('readonly: true expressed via the readonlyFrontmatter fragment (opencode permission map)', () => {
  // opencode has no native `readonly` field but declares a `permission` fragment.
  // The active restriction is expressed as a one-level nested map, not a scalar.
  const resolved = resolveFrontmatter(
    { ...baseAgent, readonly: true },
    surface('opencode'),
  )
  expect(resolved.kind).toBe('resolved')
  if (resolved.kind !== 'resolved') return
  const permission = resolved.fields.find((f) => f.key === 'permission')
  expect(permission).toEqual({
    kind: 'map',
    key: 'permission',
    entries: [
      { key: 'edit', value: 'deny' },
      { key: 'bash', value: 'deny' },
    ],
  })
  // The fragment lands AFTER the surface's default frontmatter (`mode: subagent`).
  const keys = resolved.fields.map((f) => f.key)
  expect(keys.indexOf('permission')).toBeGreaterThan(keys.indexOf('mode'))
})

test('readonly: true skips the whole agent on a surface that can express neither (claudeCode)', () => {
  // claudeCode has neither a native `readonly` field nor a readonlyFrontmatter
  // fragment, so an active restriction cannot be expressed and dropping it would
  // broaden capability. The whole agent is skipped with a loud reason.
  const resolved = resolveFrontmatter(
    { ...baseAgent, readonly: true },
    surface('claudeCode'),
  )
  expect(resolved.kind).toBe('skip')
  if (resolved.kind !== 'skip') return
  expect(resolved.reason).toContain('readonly')
  expect(resolved.reason).toContain('claudeCode')
})

function defaultScalar(surfaceId: string, agent: CanonicalAgent) {
  const resolved = resolveFrontmatter(agent, surface(surfaceId))
  expect(resolved.kind).toBe('resolved')
  if (resolved.kind !== 'resolved') return undefined
  return resolved.fields.find((f) => f.key === 'mode')
}

test('surface: primary emits the opencode surfacing primary value (mode: all)', () => {
  // opencode declares surfacing { key: mode, delegate: subagent, primary: all }.
  // An agent surfaced as `primary` emits the descriptor's primary value as a
  // scalar on the default slot.
  expect(defaultScalar('opencode', { ...baseAgent, surface: 'primary' })).toEqual(
    { kind: 'scalar', key: 'mode', value: 'all', escape: false },
  )
})

test('surface: delegate and omitted both emit the opencode delegate value (mode: subagent)', () => {
  // `delegate` and an omitted `surface` both resolve to the descriptor's delegate
  // value, so opencode stays byte-identical to the former `mode: subagent`
  // default frontmatter regardless of which form the author used.
  const expected = { kind: 'scalar', key: 'mode', value: 'subagent', escape: false }
  expect(defaultScalar('opencode', { ...baseAgent, surface: 'delegate' })).toEqual(
    expected,
  )
  expect(defaultScalar('opencode', baseAgent)).toEqual(expected)
})

test('a non-opencode harness without a surfacing descriptor writes no surface/mode field', () => {
  // claudeCode declares no surfacing descriptor, so the surface trait drops
  // (never skips, since surfacing is not capability-restricting) and emits no key
  // for either surfacing intent.
  for (const intent of ['primary', 'delegate', undefined] as const) {
    const resolved = resolveFrontmatter(
      { ...baseAgent, surface: intent },
      surface('claudeCode'),
    )
    expect(resolved.kind, `surface: ${intent}`).toBe('resolved')
    if (resolved.kind !== 'resolved') continue
    const keys = resolved.fields.map((f) => f.key)
    expect(keys).not.toContain('surface')
    expect(keys).not.toContain('mode')
  }
})
