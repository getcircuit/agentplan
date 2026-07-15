import { expect, test } from 'vitest'

import { customAgentsSurfaces } from '../index.ts'
import type { CanonicalAgent } from '../../custom-agents/parse.ts'
import { renderAgent } from '../../custom-agents/renderers/render-agent.ts'
import { parseCodexFlatToml } from './toml.ts'

function codexSurface() {
  const found = customAgentsSurfaces().find(
    ({ surface }) => surface.surfaceId === 'codex',
  )

  if (!found) throw new Error('no codex custom-agents surface')

  return found
}

const baseAgent: CanonicalAgent = {
  name: 'route-reviewer',
  description: 'Reviews route changes',
  body: 'You review routes.',
  sourcePath: '.agents/agents/route-reviewer.md',
}

test('codex golden: flat TOML with name, description, developer_instructions from body (no model)', () => {
  const out = renderAgent(baseAgent, codexSurface())

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.rootRelativePath).toBe('.codex/agents/route-reviewer.toml')
  expect(out.content).toBe(
    `name = "route-reviewer"
description = "Reviews route changes"
developer_instructions = "You review routes."
`,
  )
  expect(out.content).not.toContain('model =')
})

test('codex round-trips a multiline body with quotes, newlines, and backslashes', () => {
  const trickyBody = 'Line one with "quotes"\nLine two\\path\there'
  const out = renderAgent({ ...baseAgent, body: trickyBody }, codexSurface())

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return

  const parsed = parseCodexFlatToml(out.content)

  expect(parsed.ok).toBe(true)
  if (!parsed.ok) return
  expect(parsed.value.developer_instructions).toBe(trickyBody)
  expect(parsed.value.name).toBe('route-reviewer')
})

test('codex readonly:true skips instead of relying on an overridable sandbox default', () => {
  const out = renderAgent({ ...baseAgent, readonly: true }, codexSurface())

  expect(out).toMatchObject({ kind: 'skip' })
})

test('codex surface: primary writes no surfacing key and carries the drop notice', () => {
  const out = renderAgent({ ...baseAgent, surface: 'primary' }, codexSurface())

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.content).not.toContain('surface')
  expect(out.content).not.toContain('mode')
  const dropped = out.diagnostics.filter(
    (diagnostic) => diagnostic.code === 'custom-agent-surface-dropped',
  )

  expect(dropped).toHaveLength(1)
  expect(dropped[0].summary).toContain('codex')
})
