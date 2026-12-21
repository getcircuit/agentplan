import fs from 'node:fs'
import { vol } from 'memfs'
import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('node:fs', async () => {
  const { fs: memfs } = await import('memfs')

  return {
    default: memfs,
    ...memfs,
  }
})

vi.mock('node:os', () => ({
  default: { homedir: () => '/home/agent' },
  homedir: () => '/home/agent',
}))

beforeEach(() => {
  vol.reset()
  fs.mkdirSync('/workspace', { recursive: true })
  // The `.cursor` marker detection-defaults the `cursor` MCP surface, and the
  // `.config/opencode` marker marks opencode as a detected native harness,
  // which the detection-status tests below assert. Both surfaces (like every
  // MCP surface) own their server entries inside a user-owned file,
  // so the MCP projections these tests exercise are the owned-entry ones.
  fs.mkdirSync('/home/agent/.config/opencode', { recursive: true })
  fs.mkdirSync('/home/agent/.cursor', { recursive: true })
})

import { generate } from './generate.ts'
import type { McpCapabilityPlan } from './generate.ts'
import { HARNESS_IDS } from './agents/index.ts'
import { buildMcpListResult, list } from './list.ts'
import {
  createAgentplanWorkspace,
  executeGenerateResult,
  writeJson,
  writeText,
} from '#test/utils/agentplan-fixtures.ts'

test('list returns null when lock is missing', () => {
  const { configPath } = createAgentplanWorkspace()

  expect(list({ configPath })).toBeNull()
})

test('list ignores a 1.x lock and lists nothing until generate rewrites it', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      harnesses: { 'claude-code': 'enabled' },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  executeGenerateResult(configPath, generate({ configPath }))
  expect(list({ configPath })).not.toBeNull()

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  writeJson({
    filePath: '/workspace/agentplan.lock.json',
    data: { ...lock, schemaVersion: 1 },
  })

  expect(list({ configPath })).toBeNull()
})

test('list returns sources from the lock and the bridge an enabled harness wrote', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      harnesses: { 'claude-code': 'enabled' },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  executeGenerateResult(configPath, generate({ configPath }))

  const result = list({ configPath })

  expect(result).not.toBeNull()
  expect(result?.sources).toEqual([
    {
      origin: 'user',
      path: 'doc.md',
    },
  ])
  expect(
    result?.harnesses.find((entry) => entry.id === 'claude-code'),
  ).toMatchObject({ enabled: true, reason: 'config', bridge: 'written' })
})

test('list inventories every harness with live detection, gate and bridge status', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      harnesses: { junie: 'disabled' },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  executeGenerateResult(configPath, generate({ configPath }))

  const result = list({ configPath })
  const byId = new Map(result?.harnesses.map((entry) => [entry.id, entry]))

  expect(result?.harnesses.map((entry) => entry.id)).toEqual(HARNESS_IDS)
  // The opencode and cursor markers are in the fake home (beforeEach).
  expect(byId.get('opencode')).toEqual({
    id: 'opencode',
    label: 'OpenCode',
    detected: true,
    enabled: true,
    reason: 'detected',
    bridge: 'none',
    homeInstructions: null,
  })
  expect(byId.get('codex')).toMatchObject({
    detected: false,
    enabled: false,
    reason: 'undetected',
    bridge: 'none',
    homeInstructions: null,
  })
  expect(byId.get('junie')).toMatchObject({
    detected: false,
    enabled: false,
    reason: 'config',
    bridge: 'not-written',
    homeInstructions: null,
  })
})

test('list reads detection live, not from the last generate', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  executeGenerateResult(configPath, generate({ configPath }))
  fs.mkdirSync('/home/agent/.codex', { recursive: true })

  const codex = list({ configPath })?.harnesses.find(
    (entry) => entry.id === 'codex',
  )

  expect(codex).toMatchObject({
    detected: true,
    enabled: true,
    reason: 'detected',
  })
})

test('list reports managed MCP artifacts and server materialization', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: {
          command: 'node',
          args: ['docs.js'],
        },
      },
    },
  })

  executeGenerateResult(configPath, generate({ configPath }))

  const result = list({ configPath })

  expect(result?.mcp.configPath).toBe('/workspace/agentplan.jsonc')
  // Every MCP surface is owned-entries: the detected surfaces
  // (opencode + cursor via the fake home markers) ride the owned-entry
  // projections — desired and materialized targets plus one managed-entry row
  // per file.
  // Order-insensitive: the owned-entry projection is now sorted
  // by surfaceId, so the target arrays are compared as sets (sort before compare).
  const docsServer = result?.mcp.servers.find(
    (server) => server.name === 'docs',
  )
  expect(docsServer).toMatchObject({ name: 'docs', enabled: true })
  expect([...(docsServer?.desiredHarnesses ?? [])].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  expect([...(docsServer?.materializedHarnesses ?? [])].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  expect(docsServer?.omittedHarnesses).toEqual([])
  expect([...(result?.mcp.materializedHarnesses ?? [])].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  // The lock records per-entry ownership; list flattens it to one row per
  // managed server entry in each user-owned file.
  expect(result?.managedEntries).toContainEqual({
    file: '.cursor/mcp.json',
    name: 'docs',
  })
  expect(result?.managedEntries).toContainEqual({
    file: 'opencode.json',
    name: 'docs',
  })
})

test('list folds multiple MCP surfaces into one owning-agent status', () => {
  const result = buildMcpListResult('/workspace/agentplan.jsonc', {
    configPath: '/workspace/agentplan.jsonc',
    mcp: {
      servers: {
        docs: {
          enabled: true,
          type: 'local',
          command: 'node',
          args: ['docs.js'],
        },
      },
    },
    harnesses: {},
    ownedEntryTargets: [
      {
        surfaceId: 'example-primary',
        targetId: 'example',
        artifactPath: 'example.json',
        enabled: true,
        emittedServers: ['docs'],
        omittedServers: [],
      },
      {
        surfaceId: 'example-secondary',
        targetId: 'example',
        artifactPath: 'example.local.json',
        enabled: true,
        emittedServers: [],
        omittedServers: ['docs'],
      },
    ],
    diagnostics: [],
  } satisfies McpCapabilityPlan)

  expect(result.desiredHarnesses).toEqual(['example'])
  expect(result.materializedHarnesses).toEqual(['example'])
  expect(result.servers[0]).toMatchObject({
    desiredHarnesses: ['example'],
    materializedHarnesses: ['example'],
    omittedHarnesses: [],
  })
})

test('list sorts MCP target arrays independently of surface projection order', () => {
  const result = buildMcpListResult('/workspace/agentplan.jsonc', {
    configPath: '/workspace/agentplan.jsonc',
    mcp: {
      servers: {
        docs: { enabled: true, type: 'local', command: 'node', args: [] },
      },
    },
    harnesses: {},
    ownedEntryTargets: [
      {
        surfaceId: 'opencode',
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        enabled: true,
        emittedServers: ['docs'],
        omittedServers: [],
      },
      {
        surfaceId: 'cursor',
        targetId: 'cursor',
        artifactPath: '.cursor/mcp.json',
        enabled: true,
        emittedServers: [],
        omittedServers: ['docs'],
      },
      {
        surfaceId: 'claude-code',
        targetId: 'claude-code',
        artifactPath: '.mcp.json',
        enabled: true,
        emittedServers: ['docs'],
        omittedServers: [],
      },
    ],
    diagnostics: [],
  } satisfies McpCapabilityPlan)

  expect(result.desiredHarnesses).toEqual(['claude-code', 'cursor', 'opencode'])
  expect(result.materializedHarnesses).toEqual(['claude-code', 'opencode'])
  expect(result.servers[0]).toMatchObject({
    desiredHarnesses: ['claude-code', 'cursor', 'opencode'],
    materializedHarnesses: ['claude-code', 'opencode'],
    omittedHarnesses: ['cursor'],
  })
})

test('list keeps owned MCP entries listed as managed when the config changed but has not regenerated', () => {
  // Under whole-file ownership this scenario produced a 'stale-managed' row.
  // Owned-entry surfaces have no whole-file staleness projection:
  // the lock still claims the entries it wrote, so list keeps reporting them as
  // desired/materialized with their managed-entry rows, and the config change
  // only becomes visible through the next `agentplan generate` (which updates
  // the entries in place).
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node', args: ['old.js'] },
      },
    },
  })

  executeGenerateResult(configPath, generate({ configPath }))
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node', args: ['new.js'] },
      },
    },
  })

  const result = list({ configPath })

  // Order-insensitive: sort before compare.
  expect([...(result?.mcp.materializedHarnesses ?? [])].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  expect(result?.managedEntries).toContainEqual({
    file: '.cursor/mcp.json',
    name: 'docs',
  })
})

test('list claims no ownership of a user-owned MCP file it never managed', () => {
  // A hand-written .cursor/mcp.json with no lock claim used to surface as a
  // whole-file 'user-owned-preserved' row plus a preserve diagnostic. Under
  // owned-entries the file is ALWAYS the user's; agentplan's claim
  // is per entry, read from the lock. With no owned-entry record for cursor,
  // list reports no managed entries for the file — the user's file simply is not
  // agentplan's to report on until a generate splices a managed entry in.
  const { configPath } = createAgentplanWorkspace()

  executeGenerateResult(configPath, generate({ configPath }))
  const userContent = '{"custom":"user"}\n'
  writeText({
    filePath: '/workspace/.cursor/mcp.json',
    text: userContent,
  })
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  const result = list({ configPath })

  // No managed-entry claim over the user's file: the lock never recorded one.
  expect(
    result?.managedEntries.filter((entry) => entry.file === '.cursor/mcp.json'),
  ).toEqual([])
  // And list never touches the file.
  expect(fs.readFileSync('/workspace/.cursor/mcp.json', 'utf8')).toBe(
    userContent,
  )
})

test('list attaches a lean skills summary without the per-skill array', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      harnesses: { 'claude-code': 'enabled' },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  executeGenerateResult(configPath, generate({ configPath }))

  const result = list({ configPath })

  expect(result?.skills).toMatchObject({
    enabled: expect.any(Number),
    disabled: expect.any(Number),
    total: expect.any(Number),
    status: expect.stringMatching(/^(synced|out-of-sync)$/),
    problems: expect.any(Array),
  })
  // The heavy per-skill array is not embedded in the overview summary.
  expect(
    (result?.skills as Record<string, unknown> | null)?.skills,
  ).toBeUndefined()
})
