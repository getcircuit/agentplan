import { expect, test } from 'vitest'

import { customAgentsSurfaces } from '../../agents/index.ts'
import type { CanonicalAgent } from '../parse.ts'
import { renderAgent } from './render-agent.ts'

function surface(surfaceId: string) {
  const found = customAgentsSurfaces().find(
    ({ surface: candidate }) => candidate.surfaceId === surfaceId,
  )

  if (!found) throw new Error(`no surface ${surfaceId}`)
  return found
}

const baseAgent: CanonicalAgent = {
  name: 'route-reviewer',
  description: 'Reviews route changes',
  body: 'You review routes.',
  sourcePath: '.agents/agents/route-reviewer.md',
}

test('claudeCode golden: frontmatter name, .md path, portable core only', () => {
  const out = renderAgent(baseAgent, surface('claudeCode'))

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.rootRelativePath).toBe('.claude/agents/route-reviewer.md')
  expect(out.content).toBe(
    `---
name: route-reviewer
description: Reviews route changes
---

You review routes.
`,
  )
})

test('no renderer emits the removed namespaced fields under any path', () => {
  // The canonical agent can no longer carry model/tools/mcpServers, but assert
  // the rendered output never grows those keys for any markdown harness either.
  for (const surfaceId of [
    'claudeCode',
    'cursor',
    'junie',
    'gemini',
    'copilot',
    'opencode',
    'pi',
  ]) {
    const out = renderAgent(baseAgent, surface(surfaceId))

    expect(out.kind).toBe('file')
    if (out.kind !== 'file') continue
    expect(out.content).not.toContain('model:')
    expect(out.content).not.toContain('tools:')
    expect(out.content).not.toContain('mcpServers:')
  }
})

test('opencode golden: identity from filename, no name key, default mode subagent', () => {
  const out = renderAgent(baseAgent, surface('opencode'))

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.rootRelativePath).toBe('.opencode/agents/route-reviewer.md')
  expect(out.content).not.toContain('name:')
  // mode: subagent is a renderer-internal opencode default, not a canonical field.
  expect(out.content).toContain('mode: subagent')
})

test('opencode surface: primary renders mode: all', () => {
  const out = renderAgent(
    { ...baseAgent, surface: 'primary' },
    surface('opencode'),
  )

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.content).toContain('mode: all')
  expect(out.content).not.toContain('mode: subagent')
})

test('opencode surface: delegate renders mode: subagent', () => {
  const out = renderAgent(
    { ...baseAgent, surface: 'delegate' },
    surface('opencode'),
  )

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.content).toContain('mode: subagent')
  expect(out.content).not.toContain('mode: all')
})

test('opencode omitting surface renders byte-identical to surface: delegate (mode: subagent)', () => {
  // The omitted-surface render must equal the delegate render exactly, so an
  // existing agent that never declared `surface` keeps its current bytes.
  const omitted = renderAgent(baseAgent, surface('opencode'))
  const delegate = renderAgent(
    { ...baseAgent, surface: 'delegate' },
    surface('opencode'),
  )

  expect(omitted.kind).toBe('file')
  expect(delegate.kind).toBe('file')
  if (omitted.kind !== 'file' || delegate.kind !== 'file') return
  expect(omitted.content).toBe(delegate.content)
})

test('a non-opencode harness writes no surface or mode field for any surfacing intent', () => {
  // Only opencode maps the surface trait to a native field. Every other markdown
  // harness must emit neither `surface` nor `mode`, whatever the agent declares.
  for (const surfaceId of [
    'claudeCode',
    'cursor',
    'junie',
    'gemini',
    'copilot',
    'pi',
  ]) {
    for (const intent of ['primary', 'delegate'] as const) {
      const out = renderAgent(
        { ...baseAgent, surface: intent },
        surface(surfaceId),
      )

      expect(out.kind, `${surfaceId} surface: ${intent}`).toBe('file')
      if (out.kind !== 'file') continue
      expect(out.content).not.toContain('surface:')
      expect(out.content).not.toContain('mode:')
    }
  }
})

test('renderAgent carries the surface afford notice on the written file (claudeCode, copilot)', () => {
  // The Afford notice rides ALONGSIDE the written file: the frontmatter is
  // unchanged, but the file outcome carries the transparency notice so the
  // planner can surface it during generate.
  for (const surfaceId of ['claudeCode', 'copilot']) {
    const out = renderAgent(
      { ...baseAgent, surface: 'primary' },
      surface(surfaceId),
    )

    expect(out.kind, surfaceId).toBe('file')
    if (out.kind !== 'file') continue
    expect(out.content).not.toContain('surface:')
    expect(out.content).not.toContain('mode:')
    const afford = out.diagnostics.filter(
      (d) => d.code === 'custom-agent-surface-afford',
    )

    expect(afford, surfaceId).toHaveLength(1)
  }
})

test('renderAgent carries the surface drop notice on the written file (delegate-only harnesses)', () => {
  for (const surfaceId of ['cursor', 'gemini', 'pi', 'junie']) {
    const out = renderAgent(
      { ...baseAgent, surface: 'primary' },
      surface(surfaceId),
    )

    expect(out.kind, surfaceId).toBe('file')
    if (out.kind !== 'file') continue
    expect(out.content).not.toContain('surface:')
    expect(out.content).not.toContain('mode:')
    const dropped = out.diagnostics.filter(
      (d) => d.code === 'custom-agent-surface-dropped',
    )

    expect(dropped, surfaceId).toHaveLength(1)
  }
})

test('renderAgent attaches no surface notice for delegate or omitted surface', () => {
  for (const surfaceId of [
    'claudeCode',
    'copilot',
    'cursor',
    'gemini',
    'pi',
    'junie',
    'opencode',
  ]) {
    for (const intent of ['delegate', undefined] as const) {
      const out = renderAgent(
        { ...baseAgent, surface: intent },
        surface(surfaceId),
      )

      expect(out.kind, `${surfaceId} ${intent}`).toBe('file')
      if (out.kind !== 'file') continue
      const surfaceNotices = out.diagnostics.filter(
        (d) =>
          d.code === 'custom-agent-surface-afford' ||
          d.code === 'custom-agent-surface-dropped',
      )

      expect(surfaceNotices, `${surfaceId} ${intent}`).toEqual([])
    }
  }
})

test('cursor golden: emits readonly (the one portable restriction)', () => {
  const out = renderAgent({ ...baseAgent, readonly: true }, surface('cursor'))

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.rootRelativePath).toBe('.cursor/agents/route-reviewer.md')
  expect(out.content).toContain('readonly: true')
})

test('junie golden: portable core only, no name-key omission', () => {
  const out = renderAgent(baseAgent, surface('junie'))

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.rootRelativePath).toBe('.junie/agents/route-reviewer.md')
  expect(out.content).toContain('name: route-reviewer')
  expect(out.content).toContain('description: Reviews route changes')
})

test('copilot golden: .agent.md suffix, portable core only', () => {
  const out = renderAgent(baseAgent, surface('copilot'))

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.rootRelativePath).toBe('.github/agents/route-reviewer.agent.md')
  expect(out.content).toContain('name: route-reviewer')
})

test('gemini golden: frontmatter name and description', () => {
  const out = renderAgent(baseAgent, surface('gemini'))

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.rootRelativePath).toBe('.gemini/agents/route-reviewer.md')
  expect(out.content).toContain('name: route-reviewer')
})

test('pi golden: identity from filename, no name key', () => {
  const out = renderAgent(baseAgent, surface('pi'))

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.rootRelativePath).toBe('.pi/agents/route-reviewer.md')
  expect(out.content).not.toContain('name:')
})

test('cursor binds readonly directly, so a readonly-only agent renders, not skips', () => {
  const out = renderAgent({ ...baseAgent, readonly: false }, surface('cursor'))

  expect(out.kind).toBe('file')
})

test('readonly: false is not restricting, so Claude renders without restriction fields', () => {
  // Claude emits its read-only tools only for the active value. With value-aware restriction,
  // `readonly: false` (the permissive default) restricts nothing, so the agent
  // renders for claudeCode and simply omits the field. Presence-based detection
  // wrongly skipped it.
  const out = renderAgent(
    { ...baseAgent, readonly: false },
    surface('claudeCode'),
  )

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.content).not.toContain('readonly')
})

test('readonly: true is restricting and Claude expresses it through its tool binding', () => {
  const out = renderAgent(
    { ...baseAgent, readonly: true },
    surface('claudeCode'),
  )

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.content).toContain('tools: Read, Grep, Glob')
})

test('readonly: true IS restricting on non-cursor harnesses without an alternative mechanism (fix B)', () => {
  // Claude and Copilot express readonly through registry-owned active field bindings.
  // These remaining harnesses have no safe equivalent and must still skip.
  for (const surfaceId of ['junie', 'gemini', 'pi']) {
    const out = renderAgent(
      { ...baseAgent, readonly: true },
      surface(surfaceId),
    )

    expect(out.kind).toBe('skip')
    if (out.kind !== 'skip') continue
    expect(out.reason).toContain('readonly')
  }
})

test('opencode readonly: true renders a permission map instead of skipping', () => {
  // opencode has no native `readonly` field but declares an active permission binding
  // that denies every tool before allowing the documented read/search set. A
  // readonly agent must not regain mutation through task, custom, or MCP tools.
  const out = renderAgent({ ...baseAgent, readonly: true }, surface('opencode'))

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.content).toContain(
    [
      'permission:',
      '  "*": deny',
      '  read: allow',
      '  glob: allow',
      '  grep: allow',
      '  list: allow',
      '  lsp: allow',
      '  webfetch: allow',
      '  websearch: allow',
      '  skill: allow',
      '  question: allow',
    ].join('\n'),
  )
  expect(out.content).not.toContain('  task: allow')
  expect(out.content).not.toContain('readonly:')
})

test('opencode readonly: false emits no permission block', () => {
  // readonly: false is the permissive default; no restriction is active, so no
  // active permission field is emitted.
  const out = renderAgent(
    { ...baseAgent, readonly: false },
    surface('opencode'),
  )

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.content).not.toContain('permission:')
  expect(out.content).not.toContain('readonly:')
})

test('opencode without readonly emits no permission block', () => {
  // readonly undefined: same as false, no restriction active.
  const out = renderAgent(baseAgent, surface('opencode'))

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.content).not.toContain('permission:')
})
