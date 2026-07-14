import { expect, test } from 'vitest'

import {
  buildMcpStrategy,
  OWNED_ENTRY_MCP_TARGETS,
  OWNED_ENTRY_MCP_TARGET_BY_ID,
} from './owned-entry-targets.ts'
import { mcpSurfaces } from '../agents/index.ts'
import {
  CLAUDE_CODE_ENV_REFERENCE,
  mapClaudeCodeServerEntry,
} from '../agents/claude-code.ts'
import {
  mapCopilotServerEntry,
  VSCODE_ENV_REFERENCE,
  VSCODE_MCP_CONTAINER_KEY,
} from '../agents/copilot.ts'
import { CURSOR_ENV_REFERENCE, mapCursorServerEntry } from '../agents/cursor.ts'
import { GEMINI_ENV_REFERENCE, mapGeminiOwnedEntry } from '../agents/gemini.ts'
import { JUNIE_ENV_REFERENCE, mapJunieServerEntry } from '../agents/junie.ts'
import { MCP_SERVERS_CONTAINER_KEY } from '../agents/mcp-servers.ts'
import {
  mapOpencodeServerEntry,
  OPENCODE_ENV_REFERENCE,
  OPENCODE_MCP_CONTAINER_KEY,
} from '../agents/opencode.ts'
import { CODEX_MCP_CONTAINER_KEY } from '../artifacts/toml-strategy.ts'

// The per-surface env-reference patterns are load-bearing for the secrets gate:
// each must recognize ONLY its own harness's documented substitution syntax, so a
// value written in another harness's syntax is treated as a literal and still
// trips the gate. These pin the exact syntaxes verified against vendor docs.
// (The mixed-literal stripping behavior built on these patterns is covered in
// owned-entry-secrets.test.ts.)

function envReference(surfaceId: string): RegExp {
  const pattern = OWNED_ENTRY_MCP_TARGET_BY_ID.get(surfaceId)?.envReference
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
      OWNED_ENTRY_MCP_TARGET_BY_ID.get(surfaceId)?.envReference,
    ).toBeInstanceOf(RegExp)
  }
  // Codex intentionally has none.
  expect(
    OWNED_ENTRY_MCP_TARGET_BY_ID.get('codex')?.envReference,
  ).toBeUndefined()
})

// The derived OWNED_ENTRY_MCP_TARGETS (design-07 `.3`) is now a projection of the
// adapter-owned McpSurface rows. This pins it field-for-field against the
// pre-refactor set so the relocation is provably byte-identical: the operational
// facts MOVED (never rewritten), so each surface carries the EXACT mapper and
// env-reference the adapter exports (reference identity), plus the same
// artifactPath / container key and the same presence/absence of mapServer /
// envReference. A drift in any of these would change a generated config file.
test('derived OWNED_ENTRY_MCP_TARGETS equals the pre-refactor set field-for-field', () => {
  type ExpectedSurface = {
    artifactPath: string
    mcpContainerKey: string
    // Reference identity to the adapter's exported mapper, or null for the
    // resolver-only codex surface (no generic mapper).
    mapServer: ((server: never) => unknown) | null
    // Reference identity to the adapter's exported env-reference regex, or null
    // for codex (no generic secrets gate).
    envReference: RegExp | null
  }

  // The single source of truth for what each of the 7 surfaces must project.
  const expected: Record<string, ExpectedSurface> = {
    opencode: {
      artifactPath: 'opencode.json',
      mcpContainerKey: OPENCODE_MCP_CONTAINER_KEY,
      mapServer: mapOpencodeServerEntry,
      envReference: OPENCODE_ENV_REFERENCE,
    },
    gemini: {
      artifactPath: '.gemini/settings.json',
      mcpContainerKey: MCP_SERVERS_CONTAINER_KEY,
      mapServer: mapGeminiOwnedEntry,
      envReference: GEMINI_ENV_REFERENCE,
    },
    claudeCode: {
      artifactPath: '.mcp.json',
      mcpContainerKey: MCP_SERVERS_CONTAINER_KEY,
      mapServer: mapClaudeCodeServerEntry,
      envReference: CLAUDE_CODE_ENV_REFERENCE,
    },
    cursor: {
      artifactPath: '.cursor/mcp.json',
      mcpContainerKey: MCP_SERVERS_CONTAINER_KEY,
      mapServer: mapCursorServerEntry,
      envReference: CURSOR_ENV_REFERENCE,
    },
    junie: {
      artifactPath: '.junie/mcp/mcp.json',
      mcpContainerKey: MCP_SERVERS_CONTAINER_KEY,
      mapServer: mapJunieServerEntry,
      envReference: JUNIE_ENV_REFERENCE,
    },
    copilot: {
      artifactPath: '.vscode/mcp.json',
      mcpContainerKey: VSCODE_MCP_CONTAINER_KEY,
      mapServer: mapCopilotServerEntry,
      envReference: VSCODE_ENV_REFERENCE,
    },
    codex: {
      artifactPath: '.codex/config.toml',
      mcpContainerKey: CODEX_MCP_CONTAINER_KEY,
      mapServer: null,
      envReference: null,
    },
  }

  // Exactly the 7 surfaces, no more, no fewer.
  expect(
    OWNED_ENTRY_MCP_TARGETS.map((surface) => surface.surfaceId).sort(),
  ).toEqual(Object.keys(expected).sort())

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

  for (const [surfaceId, want] of Object.entries(expected)) {
    const surface = OWNED_ENTRY_MCP_TARGET_BY_ID.get(surfaceId)
    expect(surface, `surface ${surfaceId} is registered`).toBeDefined()
    if (!surface) continue

    expect(surface.artifactPath).toBe(want.artifactPath)
    expect(surface.mcpContainerKey).toBe(want.mcpContainerKey)
    // Every surface parses/splices via a factory.
    expect(typeof surface.createStrategy).toBe('function')

    if (want.mapServer) {
      // Reference identity: the mapper MOVED from the central literal into the
      // adapter, never rewritten, so the projection carries the very function the
      // adapter exports.
      expect(surface.mapServer).toBe(want.mapServer)
    } else {
      expect(surface.mapServer).toBeUndefined()
    }

    if (want.envReference) {
      expect(surface.envReference).toBe(want.envReference)
    } else {
      expect(surface.envReference).toBeUndefined()
    }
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
