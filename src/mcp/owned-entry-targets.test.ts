import { expect, test } from 'vitest'

import {
  buildMcpStrategy,
  OWNED_ENTRY_MCP_TARGETS,
  OWNED_ENTRY_MCP_TARGET_BY_ID,
} from './owned-entry-targets.ts'
import { mcpSurfaces } from '../agents/index.ts'

// The per-surface env-reference patterns are load-bearing for the secrets gate:
// each must recognize ONLY its own harness's documented substitution syntax, so a
// value written in another harness's syntax is treated as a literal and still
// trips the gate. These pin the exact syntaxes verified against vendor docs.
// (The mixed-literal stripping behavior built on these patterns is covered in
// owned-entry-secrets.test.ts.)

function envReference(surfaceId: string): RegExp {
  const pattern =
    OWNED_ENTRY_MCP_TARGET_BY_ID.get(surfaceId)?.secretReference?.pattern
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

test('every JSONC owned-entry surface declares its secret-reference pattern and remediation example', () => {
  // Codex runs its own TOML secrets gate, so it omits the pattern. Every other
  // owned-entry surface goes through the generic JSONC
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
    const reference =
      OWNED_ENTRY_MCP_TARGET_BY_ID.get(surfaceId)?.secretReference
    expect(reference?.pattern).toBeInstanceOf(RegExp)
    expect(reference?.example).toMatch(/TOKEN/)
  }
  // Codex intentionally has none.
  expect(
    OWNED_ENTRY_MCP_TARGET_BY_ID.get('codex')?.secretReference,
  ).toBeUndefined()
})

// The derived OWNED_ENTRY_MCP_TARGETS (design-07 `.3`) is now a projection of the
// adapter-owned McpSurface rows. This pins it field-for-field against the
// pre-refactor set so the relocation is provably byte-identical: the operational
// facts MOVED (never rewritten), so each surface carries the EXACT mapper and
// env-reference the adapter declares (reference identity), plus the same
// artifactPath / container key and the same presence/absence of mapServer /
// envReference. A drift in any of these would change a generated config file.
test('derived owned-entry targets preserve their adapter surface contract', () => {
  const declared = new Map(
    mcpSurfaces().map((row) => [row.surface.surfaceId, row]),
  )

  expect(OWNED_ENTRY_MCP_TARGETS).toHaveLength(declared.size)

  // The deterministic law: the derivation is sorted by surfaceId, NOT AGENTS
  // order and NOT the old hand-written order.
  expect(OWNED_ENTRY_MCP_TARGETS.map((surface) => surface.surfaceId)).toEqual([
    'claudeCode',
    'codex',
    'copilot',
    'cursor',
    'gemini',
    'junie',
    'opencode',
  ])

  for (const target of OWNED_ENTRY_MCP_TARGETS) {
    const row = declared.get(target.surfaceId)
    expect(row, `surface ${target.surfaceId} is registered`).toBeDefined()
    if (!row) continue
    const { agent, surface } = row

    expect(target.targetId).toBe(agent.id)
    expect(target.artifactPath).toBe(surface.artifactPath)
    expect(target.mcpContainerKey).toBe(surface.entryLocation.containerPath[0])
    expect(target.createStrategy().containerPath).toEqual(
      surface.entryLocation.containerPath,
    )
    expect(target.mapServer).toBe(surface.mapServer)
    expect(target.secretReference).toBe(surface.secretReference)
    expect(target.doctor).toBe(surface.doctor)
  }
})

// design-07 `.11`: each MCP surface states its entry LOCATION once
// (containerPath + format + optional birth), and both the splice strategy and the
// reserved container key derive from it — the two can no longer drift because
// there is a single source. This asserts that single-source property directly on
// the adapter rows: for every MCP surface, `buildMcpStrategy(entryLocation)` is
// constructible and edits the SAME containerPath the projected `mcpContainerKey`
// is the head of.
test('every MCP surface derives its strategy and reserved key from one entry location (no drift)', () => {
  const rows = mcpSurfaces()
  // Sanity: the seven surfaces are present.
  expect(rows.map(({ surface }) => surface.surfaceId).sort()).toEqual(
    [
      'claudeCode',
      'codex',
      'copilot',
      'cursor',
      'gemini',
      'junie',
      'opencode',
    ].sort(),
  )

  for (const { surface } of rows) {
    const loc = surface.entryLocation

    // Every MCP container is a single top-level key today; the derivation of the
    // reserved container key depends on it.
    expect(
      loc.containerPath.length,
      `${surface.surfaceId} containerPath is single-segment`,
    ).toBe(1)

    // The strategy is constructible from the entry location alone, and it splices
    // the SAME container the location names — so what the planner writes and what
    // clean/doctor read can never diverge from the declared location.
    const strategy = buildMcpStrategy(loc)
    expect(strategy.containerPath).toEqual(loc.containerPath)

    // The reserved container key the projection exposes is the head of that same
    // containerPath — one source, so `mcpContainerKey` and the strategy cannot
    // drift.
    const projected = OWNED_ENTRY_MCP_TARGET_BY_ID.get(surface.surfaceId)
    expect(projected?.mcpContainerKey).toBe(loc.containerPath[0])
    expect(projected?.createStrategy().containerPath).toEqual(loc.containerPath)
  }
})
