import { expect, test } from 'vitest'

import { OWNED_ENTRY_MCP_TARGET_BY_ID } from '../mcp/owned-entry-targets.ts'
import {
  attributeSettingsTarget,
  SETTINGS_TARGETS,
} from './settings-targets.ts'

test('a Claude settings file attributes to Claude Code as JSON', () => {
  // Claude Code's `.claude/settings.json` is settings-only: its MCP servers live
  // in the separate `.mcp.json`, so nothing is reserved.
  expect(attributeSettingsTarget('.claude/settings.json')).toEqual({
    surfaceId: 'claudeCode',
    format: 'json',
    reservedKeys: [],
  })
})

test('the codex config attributes as TOML and reserves its mcp_servers block', () => {
  const result = attributeSettingsTarget('.codex/config.toml')
  expect(result).toMatchObject({ surfaceId: 'codex', format: 'toml' })
  expect('reservedKeys' in result && result.reservedKeys).toContain(
    'mcp_servers',
  )
})

test('opencode.json attributes as JSON and reserves its mcp block', () => {
  const result = attributeSettingsTarget('opencode.json')
  expect(result).toMatchObject({ surfaceId: 'opencode', format: 'json' })
  expect('reservedKeys' in result && result.reservedKeys).toContain('mcp')
})

test('the Gemini settings file attributes as JSON and reserves its mcpServers block', () => {
  const result = attributeSettingsTarget('.gemini/settings.json')
  expect(result).toMatchObject({ surfaceId: 'gemini', format: 'json' })
  expect('reservedKeys' in result && result.reservedKeys).toContain(
    'mcpServers',
  )
})

test('the VS Code settings file has no MCP reservation from its separate MCP file', () => {
  expect(attributeSettingsTarget('.vscode/settings.json')).toEqual({
    surfaceId: 'copilot',
    format: 'json',
    reservedKeys: [],
  })
})

test('the pi settings file attributes as JSON with nothing reserved', () => {
  // Pi's `.pi/settings.json` hosts no MCP container (pi has no core MCP
  // support), so nothing is reserved.
  expect(attributeSettingsTarget('.pi/settings.json')).toEqual({
    surfaceId: 'pi',
    format: 'json',
    reservedKeys: [],
  })
})

test('a non-settings path is rejected as not-a-settings-file', () => {
  expect(attributeSettingsTarget('.claude/statusline.sh')).toEqual({
    rejected: 'not-a-settings-file',
  })
  expect(attributeSettingsTarget('README.md')).toEqual({
    rejected: 'not-a-settings-file',
  })
})

test('a path alias cannot bypass a settings target', () => {
  // A leading `./`, a `.` segment, and a doubled slash all alias a target path;
  // each must canonicalize back and still resolve, not fall through to rejection.
  expect(attributeSettingsTarget('./opencode.json')).toMatchObject({
    surfaceId: 'opencode',
  })
  expect(attributeSettingsTarget('.gemini/./settings.json')).toMatchObject({
    surfaceId: 'gemini',
  })
  expect(attributeSettingsTarget('.codex//config.toml')).toMatchObject({
    surfaceId: 'codex',
  })
})

// The derived SETTINGS_TARGETS (design-07 `.4`) is now a projection of the
// adapter-owned `kind: 'settings'` surfaces. This pins it field-for-field against
// the five adapter declarations: same surfaceId, targetId, artifactPath, format,
// and the exact reservedKeys set the canonical by-path scan produces. These are
// data, so the expected rows are hardcoded as the oracle. A drift in any field —
// especially a reserved set — changes which top-level keys settings may claim.
test('derived SETTINGS_TARGETS equals the six adapter declarations field-for-field', () => {
  type ExpectedRow = {
    targetId: string
    artifactPath: string
    format: 'json' | 'toml'
    reservedKeys: string[]
  }

  // The six settings surfaces and the exact reserved sets derived from
  // co-hosted MCP containers.
  const expected: Record<string, ExpectedRow> = {
    claudeCode: {
      targetId: 'claudeCode',
      artifactPath: '.claude/settings.json',
      format: 'json',
      // Settings-only file (MCP servers live in `.mcp.json`): nothing reserved.
      reservedKeys: [],
    },
    codex: {
      targetId: 'codex',
      artifactPath: '.codex/config.toml',
      format: 'toml',
      // Also the codex MCP owned-entry file: `mcp_servers` reserved by-path.
      reservedKeys: ['mcp_servers'],
    },
    opencode: {
      targetId: 'opencode',
      artifactPath: 'opencode.json',
      format: 'json',
      // Also the opencode MCP owned-entry file: `mcp` reserved by-path.
      reservedKeys: ['mcp'],
    },
    gemini: {
      targetId: 'gemini',
      artifactPath: '.gemini/settings.json',
      format: 'json',
      // Also the Gemini MCP owned-entry file: `mcpServers` reserved by-path.
      reservedKeys: ['mcpServers'],
    },
    copilot: {
      targetId: 'copilot',
      artifactPath: '.vscode/settings.json',
      format: 'json',
      // Its MCP servers live in `.vscode/mcp.json`, so nothing is reserved.
      reservedKeys: [],
    },
    pi: {
      targetId: 'pi',
      artifactPath: '.pi/settings.json',
      format: 'json',
      // Pi has no core MCP support, so no container key exists to reserve.
      reservedKeys: [],
    },
  }

  // Exactly the 6 surfaces, no more, no fewer.
  expect(SETTINGS_TARGETS.map((surface) => surface.surfaceId).sort()).toEqual(
    Object.keys(expected).sort(),
  )

  // The deterministic law: the derivation is sorted by surfaceId, NOT the old
  // hand-written declaration order (claudeCode, codex, opencode, gemini, copilot).
  expect(SETTINGS_TARGETS.map((surface) => surface.surfaceId)).toEqual([
    'claudeCode',
    'codex',
    'copilot',
    'gemini',
    'opencode',
    'pi',
  ])

  for (const [surfaceId, want] of Object.entries(expected)) {
    const surface = SETTINGS_TARGETS.find((row) => row.surfaceId === surfaceId)
    expect(surface, `settings surface ${surfaceId} is present`).toBeDefined()
    if (!surface) continue

    expect(surface.targetId).toBe(want.targetId)
    expect(surface.artifactPath).toBe(want.artifactPath)
    expect(surface.format).toBe(want.format)
    // Reserved sets are order-insensitive (a Set under the hood), so compare as
    // sorted sets: the exact membership is what gates key claims.
    expect([...surface.reservedKeys].sort()).toEqual(
      [...want.reservedKeys].sort(),
    )
  }
})

test('a reserved MCP key is sourced from the MCP owned-entry registry, not hardcoded twice', () => {
  // Prove the reservation is DERIVED: for each file that is both an MCP surface
  // and a settings target, the key the settings surface reserves is exactly the
  // container key the MCP surface owns.
  const coHostedFiles: Array<{ surfaceId: string; to: string }> = [
    { surfaceId: 'opencode', to: 'opencode.json' },
    { surfaceId: 'gemini', to: '.gemini/settings.json' },
    { surfaceId: 'codex', to: '.codex/config.toml' },
  ]

  for (const { surfaceId, to } of coHostedFiles) {
    const mcpKey = OWNED_ENTRY_MCP_TARGET_BY_ID.get(surfaceId)?.mcpContainerKey
    expect(mcpKey).toBeTypeOf('string')
    const result = attributeSettingsTarget(to)
    expect('reservedKeys' in result && result.reservedKeys).toContain(mcpKey)
  }
})
