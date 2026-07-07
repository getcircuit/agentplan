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
  // `.config/opencode` marker marks opencode as a detected universal agent,
  // which the detection-status tests below assert. Both surfaces (like every
  // MCP surface, design-04) own their server entries inside a user-owned file,
  // so the MCP projections these tests exercise are the owned-entry ones.
  fs.mkdirSync('/home/agent/.config/opencode', { recursive: true })
  fs.mkdirSync('/home/agent/.cursor', { recursive: true })
})

import { generate } from './generate.ts'
import { list } from './list.ts'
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

test('list returns sources and harnesses from disk', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      targets: { claudeCode: 'enabled' },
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
  expect(result?.harnesses.claudeCode).toMatchObject({ active: true })
})

test('list surfaces universal agents with detection status', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  executeGenerateResult(configPath, generate({ configPath }))

  const result = list({ configPath })

  expect(result).not.toBeNull()
  // opencode marker is in the fake home (beforeEach); codex and cursor are not.
  const opencode = result?.universalAgents.find(
    (agent) => agent.id === 'opencode',
  )

  const codex = result?.universalAgents.find((agent) => agent.id === 'codex')

  expect(opencode).toEqual({ id: 'opencode', detected: true })
  expect(codex).toEqual({ id: 'codex', detected: false })
  // claudeCode and junie are bridge agents, not universal.
  expect(
    result?.universalAgents.some((agent) => agent.id === 'claudeCode'),
  ).toBe(false)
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
  // Every MCP surface is owned-entries (design-04): the whole-file target
  // table is empty, and the detected surfaces (opencode + cursor via the fake
  // home markers) ride the owned-entry projections instead — desired and
  // materialized targets plus one managed-entry row per file.
  expect(result?.mcp.targets).toEqual([])
  expect(result?.mcp.servers).toContainEqual(
    expect.objectContaining({
      name: 'docs',
      enabled: true,
      desiredTargets: ['opencode', 'cursor'],
      materializedTargets: ['opencode', 'cursor'],
      omittedTargets: [],
    }),
  )
  expect(result?.mcp.materializedTargets).toEqual(['opencode', 'cursor'])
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

test('list keeps owned MCP entries listed as managed when the config changed but has not regenerated', () => {
  // Under whole-file ownership this scenario produced a 'stale-managed' row
  // and a staleManagedArtifacts entry. Owned-entry surfaces (design-04) have
  // no whole-file staleness projection: the lock still claims the entries it
  // wrote, so list keeps reporting them as desired/materialized with their
  // managed-entry rows, and the config change only becomes visible through
  // the next `agentplan generate` (which updates the entries in place). The
  // whole-file stale/diverged/user-owned report arrays are permanently empty.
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

  expect(result?.mcp.targets).toEqual([])
  expect(result?.mcp.staleManagedArtifacts).toEqual([])
  expect(result?.mcp.divergedManagedArtifacts).toEqual([])
  expect(result?.mcp.materializedTargets).toEqual(['opencode', 'cursor'])
  expect(result?.managedEntries).toContainEqual({
    file: '.cursor/mcp.json',
    name: 'docs',
  })
})

test('list claims no ownership of a user-owned MCP file it never managed', () => {
  // A hand-written .cursor/mcp.json with no lock claim used to surface as a
  // whole-file 'user-owned-preserved' row plus a preserve diagnostic. Under
  // owned-entries (design-04) the file is ALWAYS the user's; agentplan's claim
  // is per entry, read from the lock. With no owned-entry record for cursor,
  // list reports no managed entries for the file and the whole-file
  // skipped/preserved arrays stay empty — the user's file simply is not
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

  expect(result?.mcp.targets).toEqual([])
  expect(result?.mcp.skippedUserOwnedArtifacts).toEqual([])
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
      targets: { claudeCode: 'enabled' },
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

test('list returns null when explicit lock is null', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  expect(list({ configPath, lock: null })).toBeNull()
})
