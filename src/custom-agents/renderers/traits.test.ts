import { expect, test } from 'vitest'

import { customAgentsSurfaces } from '../../agents/index.ts'
import type { CanonicalAgent } from '../parse.ts'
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
  expect(
    defaultScalar('opencode', { ...baseAgent, surface: 'primary' }),
  ).toEqual({ kind: 'scalar', key: 'mode', value: 'all', escape: false })
})

test('surface: delegate and omitted both emit the opencode delegate value (mode: subagent)', () => {
  // `delegate` and an omitted `surface` both resolve to the descriptor's delegate
  // value, so opencode stays byte-identical to the former `mode: subagent`
  // default frontmatter regardless of which form the author used.
  const expected = {
    kind: 'scalar',
    key: 'mode',
    value: 'subagent',
    escape: false,
  }

  expect(
    defaultScalar('opencode', { ...baseAgent, surface: 'delegate' }),
  ).toEqual(expected)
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

// The primary-support outcomes (Afford / Drop) the invocation matrix established.
// opencode is the in-file Express case, covered by the mode: all test above.
const INVOCATION_HARNESSES = [
  { surfaceId: 'claudeCode', command: 'claude --agent route-reviewer' },
  { surfaceId: 'copilot', command: 'copilot --agent=route-reviewer' },
] as const

const DELEGATE_ONLY_SURFACE_IDS = [
  'cursor',
  'gemini',
  'codex',
  'pi',
  'junie',
] as const

test('surface: primary on an invocation harness emits no field but attaches the afford notice with the concrete command', () => {
  for (const { surfaceId, command } of INVOCATION_HARNESSES) {
    const resolved = resolveFrontmatter(
      { ...baseAgent, surface: 'primary' },
      surface(surfaceId),
    )

    expect(resolved.kind, surfaceId).toBe('resolved')
    if (resolved.kind !== 'resolved') continue

    // No frontmatter field is written for the surfacing intent.
    const keys = resolved.fields.map((f) => f.key)

    expect(keys, surfaceId).not.toContain('surface')
    expect(keys, surfaceId).not.toContain('mode')

    // Exactly one afford notice, naming the agent and the substituted command.
    const notices = resolved.diagnostics.filter(
      (d) => d.code === 'custom-agent-surface-afford',
    )

    expect(notices, surfaceId).toHaveLength(1)
    expect(notices[0].severity).toBe('notice')
    expect(notices[0].summary).toContain('route-reviewer')
    expect(notices[0].summary).toContain(command)
    // No drop notice on an invocation harness.
    expect(
      resolved.diagnostics.some(
        (d) => d.code === 'custom-agent-surface-dropped',
      ),
    ).toBe(false)
  }
})

test('an unsafe agent name is POSIX shell-quoted in the afford command, while a slug name stays bare', () => {
  // The parser only requires name == filename stem, so a name may carry spaces or
  // a single quote (e.g. from `route reviewer.md`). The afford command is meant to
  // be copy-pasted into a shell, so an unsafe name must be single-quoted in both
  // command shapes (`--agent <name>` and `--agent=<name>`); a plain slug stays bare.
  const cases = [
    {
      name: 'route reviewer',
      claudeCode: "claude --agent 'route reviewer'",
      copilot: "copilot --agent='route reviewer'",
    },
    {
      name: "a'b",
      claudeCode: "claude --agent 'a'\\''b'",
      copilot: "copilot --agent='a'\\''b'",
    },
  ]

  for (const { name, claudeCode, copilot } of cases) {
    for (const { surfaceId, command } of [
      { surfaceId: 'claudeCode', command: claudeCode },
      { surfaceId: 'copilot', command: copilot },
    ] as const) {
      const resolved = resolveFrontmatter(
        { ...baseAgent, name, surface: 'primary' },
        surface(surfaceId),
      )

      expect(resolved.kind, `${surfaceId} ${name}`).toBe('resolved')
      if (resolved.kind !== 'resolved') continue
      const notices = resolved.diagnostics.filter(
        (d) => d.code === 'custom-agent-surface-afford',
      )

      expect(notices, `${surfaceId} ${name}`).toHaveLength(1)
      expect(notices[0].summary, `${surfaceId} ${name}`).toContain(command)
    }
  }

  // The common slug case is unchanged: the name is emitted bare, with no quotes.
  for (const { surfaceId, command } of INVOCATION_HARNESSES) {
    const resolved = resolveFrontmatter(
      { ...baseAgent, name: 'reviewbot', surface: 'primary' },
      surface(surfaceId),
    )

    expect(resolved.kind, surfaceId).toBe('resolved')
    if (resolved.kind !== 'resolved') continue
    const notices = resolved.diagnostics.filter(
      (d) => d.code === 'custom-agent-surface-afford',
    )

    expect(notices, surfaceId).toHaveLength(1)
    const bareCommand = command.replace('route-reviewer', 'reviewbot')

    expect(notices[0].summary, surfaceId).toContain(bareCommand)
    expect(notices[0].summary, surfaceId).not.toContain("'reviewbot'")
  }
})

test('surface: primary on each delegate-only harness emits no field but attaches the drop notice', () => {
  for (const surfaceId of DELEGATE_ONLY_SURFACE_IDS) {
    const resolved = resolveFrontmatter(
      { ...baseAgent, surface: 'primary' },
      surface(surfaceId),
    )

    expect(resolved.kind, surfaceId).toBe('resolved')
    if (resolved.kind !== 'resolved') continue

    const keys = resolved.fields.map((f) => f.key)

    expect(keys, surfaceId).not.toContain('surface')
    expect(keys, surfaceId).not.toContain('mode')

    const notices = resolved.diagnostics.filter(
      (d) => d.code === 'custom-agent-surface-dropped',
    )

    expect(notices, surfaceId).toHaveLength(1)
    expect(notices[0].severity).toBe('notice')
    expect(notices[0].summary).toContain('route-reviewer')
    expect(notices[0].summary).toContain(surfaceId)
    // No afford notice on a delegate-only harness.
    expect(
      resolved.diagnostics.some(
        (d) => d.code === 'custom-agent-surface-afford',
      ),
    ).toBe(false)
  }
})

test('surface: delegate or omitted attaches no surface notice on any harness', () => {
  // The Afford/Drop notices fire ONLY for surface: primary. Every harness, for
  // both the explicit delegate value and an omitted surface, must resolve with
  // no surface-trait diagnostic at all.
  const allSurfaceIds = [
    'opencode',
    ...INVOCATION_HARNESSES.map((h) => h.surfaceId),
    ...DELEGATE_ONLY_SURFACE_IDS,
  ]

  for (const surfaceId of allSurfaceIds) {
    for (const intent of ['delegate', undefined] as const) {
      const resolved = resolveFrontmatter(
        { ...baseAgent, surface: intent },
        surface(surfaceId),
      )

      expect(resolved.kind, `${surfaceId} surface: ${intent}`).toBe('resolved')
      if (resolved.kind !== 'resolved') continue
      const surfaceNotices = resolved.diagnostics.filter(
        (d) =>
          d.code === 'custom-agent-surface-afford' ||
          d.code === 'custom-agent-surface-dropped',
      )

      expect(surfaceNotices, `${surfaceId} surface: ${intent}`).toEqual([])
    }
  }
})

test('opencode (in-file primary) attaches no surface notice even for surface: primary', () => {
  // opencode expresses primacy as the mode: all frontmatter field, so the
  // Afford/Drop notice machinery must stay silent: the file already shows it.
  const resolved = resolveFrontmatter(
    { ...baseAgent, surface: 'primary' },
    surface('opencode'),
  )

  expect(resolved.kind).toBe('resolved')
  if (resolved.kind !== 'resolved') return
  expect(
    resolved.diagnostics.filter(
      (d) =>
        d.code === 'custom-agent-surface-afford' ||
        d.code === 'custom-agent-surface-dropped',
    ),
  ).toEqual([])
  // And it still emits the in-file primary value.
  expect(resolved.fields).toContainEqual({
    kind: 'scalar',
    key: 'mode',
    value: 'all',
    escape: false,
  })
})
