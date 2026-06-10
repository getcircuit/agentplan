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
  // Default fake home carries the opencode marker so detection-defaulted MCP
  // targets behave as the historical "opencode default-enabled" tests expect.
  fs.mkdirSync('/home/agent/.config/opencode', { recursive: true })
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
      harnesses: { claude: true },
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
  expect(result?.harnesses.claude).toMatchObject({ active: true })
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
  const opencode = result?.universalAgents.find((agent) => agent.id === 'opencode')
  const codex = result?.universalAgents.find((agent) => agent.id === 'codex')
  expect(opencode).toMatchObject({ id: 'opencode', detected: true })
  expect(codex).toMatchObject({ id: 'codex', detected: false })
  expect(opencode?.searchedPaths).toContain('.config/opencode')
  expect(codex?.searchedPaths).toContain('.codex')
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
        servers: {
          docs: {
            type: 'local',
            command: 'node',
            args: ['docs.js'],
          },
        },
      },
    },
  })

  executeGenerateResult(configPath, generate({ configPath }))

  const result = list({ configPath })

  expect(result?.mcp.configPath).toBe('/workspace/agentplan.jsonc')
  expect(result?.mcp.targets).toContainEqual(
    expect.objectContaining({
      targetId: 'opencode',
      artifactPath: 'opencode.json',
      artifactState: 'managed-in-sync',
      status: 'unchanged',
    }),
  )
  expect(result?.mcp.servers).toContainEqual(
    expect.objectContaining({
      name: 'docs',
      enabled: true,
      type: 'local',
      desiredTargets: ['opencode'],
      materializedTargets: ['opencode'],
      omittedTargets: [],
    }),
  )
  expect(result?.mcp.materializedTargets).toEqual(['opencode'])
})

test('list reports stale managed MCP artifacts from current config state', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        servers: {
          docs: { type: 'local', command: 'node', args: ['old.js'] },
        },
      },
    },
  })
  executeGenerateResult(configPath, generate({ configPath }))
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      mcp: {
        servers: {
          docs: { type: 'local', command: 'node', args: ['new.js'] },
        },
      },
    },
  })

  const result = list({ configPath })

  expect(result?.mcp.targets).toContainEqual(
    expect.objectContaining({
      targetId: 'opencode',
      artifactState: 'stale-managed',
      status: 'update',
      reason: 'content-outdated',
    }),
  )
  expect(result?.mcp.staleManagedArtifacts).toEqual(['opencode'])
})

test('list reports preserved user-owned MCP artifacts', () => {
  const { configPath } = createAgentplanWorkspace()
  executeGenerateResult(configPath, generate({ configPath }))
  writeText({
    filePath: '/workspace/opencode.json',
    text: '{"theme":"user"}\n',
  })
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      mcp: {
        servers: {
          docs: { type: 'local', command: 'node' },
        },
      },
    },
  })

  const result = list({ configPath })

  expect(result?.mcp.targets).toContainEqual(
    expect.objectContaining({
      targetId: 'opencode',
      artifactState: 'user-owned-preserved',
      status: 'preserve',
      reason: 'user-owned-artifact',
    }),
  )
  expect(result?.mcp.skippedUserOwnedArtifacts).toEqual(['opencode'])
  expect(
    result?.mcp.diagnostics
      .map((d) => [d.summary, d.detail || '', d.source || ''].join(' '))
      .join('\n'),
  ).toContain(
    'opencode.json because it is not managed by agentplan.lock.json',
  )
})

test('list attaches a lean skills summary without the per-skill array', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      harnesses: { claude: true },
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
