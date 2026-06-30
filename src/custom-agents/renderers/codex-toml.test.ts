import { expect, test } from 'vitest'

import { parseCodexFlatToml } from '../../agents/codex/toml.ts'
import { customAgentsSurfaces } from '../../agents/index.ts'
import type { CanonicalAgent } from '../parse.ts'
import { renderAgent } from './markdown.ts'

function codexSurface() {
  const found = customAgentsSurfaces().find(
    ({ surface }) => surface.surfaceId === 'codex',
  )

  if (!found) throw new Error('no codex custom-agents surface')
  return found.surface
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
  // The namespaced model token is no longer canonical, so it never appears.
  expect(out.content).not.toContain('model =')
})

test('codex round-trips a multiline body with quotes, newlines, and backslashes', () => {
  // A body the naive serializer would corrupt: embedded double-quotes, a
  // newline, a literal backslash, and a tab. The shared writer escapes them and
  // the renderer asserts the parse-back matches before emitting.
  const trickyBody = 'Line one with "quotes"\nLine two\\path\there'
  const out = renderAgent({ ...baseAgent, body: trickyBody }, codexSurface())

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return

  // The emitted file is single-line-per-key valid TOML (basic-string escapes).
  const parsed = parseCodexFlatToml(out.content)

  expect(parsed.ok).toBe(true)
  if (!parsed.ok) return
  // developer_instructions survives serialize -> parse byte-for-byte.
  expect(parsed.value.developer_instructions).toBe(trickyBody)
  expect(parsed.value.name).toBe('route-reviewer')
})

test('codex capability safety: readonly:true skips with the shared reason (no direct readonly field)', () => {
  const out = renderAgent({ ...baseAgent, readonly: true }, codexSurface())

  expect(out.kind).toBe('skip')
  if (out.kind !== 'skip') return
  expect(out.reason).toContain('readonly')
  expect(out.reason).toContain('codex')
})

test('codex surface: primary writes no surfacing key and carries the drop notice', () => {
  // Codex has no primary concept for custom agents (primarySupport: none), so a
  // surface: primary agent renders the normal TOML (no extra key) and carries the
  // drop notice on the written file.
  const out = renderAgent({ ...baseAgent, surface: 'primary' }, codexSurface())

  expect(out.kind).toBe('file')
  if (out.kind !== 'file') return
  expect(out.content).not.toContain('surface')
  expect(out.content).not.toContain('mode')
  const dropped = out.diagnostics.filter(
    (d) => d.code === 'custom-agent-surface-dropped',
  )

  expect(dropped).toHaveLength(1)
  expect(dropped[0].summary).toContain('codex')
})
