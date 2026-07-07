import { expect, test } from 'vitest'

import { OWNED_ENTRY_MCP_SURFACE_BY_ID } from './owned-entry-surfaces.ts'

// The per-surface env-reference patterns are load-bearing for the secrets gate:
// each must recognize ONLY its own harness's documented substitution syntax, so a
// value written in another harness's syntax is treated as a literal and still
// trips the gate. These pin the exact syntaxes verified against vendor docs.
// (The mixed-literal stripping behavior built on these patterns is covered in
// owned-entry-secrets.test.ts.)

function envReference(surfaceId: string): RegExp {
  const pattern = OWNED_ENTRY_MCP_SURFACE_BY_ID.get(surfaceId)?.envReference
  if (!pattern) throw new Error(`no env reference pattern for ${surfaceId}`)
  return pattern
}

test('Claude Code recognizes ${VAR} and ${VAR:-default}, rejects $VAR and {env:VAR}', () => {
  const p = envReference('claudeCode')
  expect(p.test('Bearer ${API_KEY}')).toBe(true)
  expect(p.test('${API_KEY:-fallback}')).toBe(true)
  // Not Claude Code's syntax: bare $VAR and opencode's {env:VAR} are literals.
  expect(p.test('$API_KEY')).toBe(false)
  expect(p.test('{env:API_KEY}')).toBe(false)
  expect(p.test('sk-literalkey1234567890')).toBe(false)
})

test('Cursor recognizes ${env:VAR} only, rejects ${VAR} and $VAR', () => {
  const p = envReference('cursor')
  expect(p.test('${env:TOKEN}')).toBe(true)
  // A bare ${VAR} (no env: prefix) or $VAR is a literal for Cursor.
  expect(p.test('${TOKEN}')).toBe(false)
  expect(p.test('$TOKEN')).toBe(false)
})

test('Junie recognizes both $VAR and ${env:VAR}, anchored on an identifier', () => {
  const p = envReference('junie')
  expect(p.test('$BRAVE_API_KEY')).toBe(true)
  expect(p.test('Bearer ${env:MY_JWT}')).toBe(true)
  expect(p.test('literal-value')).toBe(false)
  // `$` must be followed by an identifier start: money values are literals.
  expect(p.test('$5')).toBe(false)
  expect(p.test('US$100')).toBe(false)
})

test('Copilot/VS Code recognizes ${input:id} and ${env:VAR}, rejects ${VAR}', () => {
  const p = envReference('copilot')
  expect(p.test('${input:api-key}')).toBe(true)
  expect(p.test('${env:GH_TOKEN}')).toBe(true)
  // A bare ${VAR} is a literal for VS Code.
  expect(p.test('${GH_TOKEN}')).toBe(false)
})

test('every JSONC owned-entry surface declares an env-reference pattern (required by the generic secrets gate)', () => {
  // Codex is TOML/resolver-only and runs its own secrets gate, so it omits the
  // pattern. Every other owned-entry surface goes through the generic JSONC
  // secrets scan, which requires envReference — a missing one would silently
  // skip secret scanning for that file.
  for (const surfaceId of [
    'opencode',
    'gemini',
    'claudeCode',
    'cursor',
    'junie',
    'copilot',
  ]) {
    expect(
      OWNED_ENTRY_MCP_SURFACE_BY_ID.get(surfaceId)?.envReference,
    ).toBeInstanceOf(RegExp)
  }
  // Codex intentionally has none.
  expect(
    OWNED_ENTRY_MCP_SURFACE_BY_ID.get('codex')?.envReference,
  ).toBeUndefined()
})
