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
import { AGENTS, AGENT_MCP_TARGET_IDS } from './agents/index.ts'
import { HARNESSES } from './harnesses.ts'
import { list } from './list.ts'
import { MCP_TARGETS } from './mcp/targets.ts'
import { validateMcpConfig } from './mcp/validator.ts'
import { verify } from './verify.ts'
import {
  createAgentplanWorkspace,
  executeGenerateResult,
} from '#test/utils/agentplan-fixtures.ts'

function generateToFs(configPath: string) {
  const result = generate({ configPath })
  executeGenerateResult(configPath, result)
  return result
}

test('package registry projects to harness config keys MCP targets schema keys and runtime validation', () => {
  const harnessConfigIds = AGENTS.flatMap((agent) =>
    agent.harnessConfigId ? [agent.harnessConfigId] : [],
  )

  expect(Object.keys(HARNESSES)).toEqual(harnessConfigIds)
  expect(Object.keys(MCP_TARGETS)).toEqual(AGENT_MCP_TARGET_IDS)

  // MCP_TARGETS is typed total over AgentId; that holds only while every
  // registered agent declares an mcp surface whose targetId equals its id.
  for (const agent of AGENTS) {
    expect(agent.mcp).not.toBeNull()
    expect(agent.mcp?.targetId).toBe(agent.id)
  }

  const targetPreferences = Object.fromEntries(
    AGENT_MCP_TARGET_IDS.map((targetId) => [targetId, 'disabled']),
  )
  const validMcp = validateMcpConfig(
    {
      targets: targetPreferences,
      servers: {},
    },
    AGENT_MCP_TARGET_IDS,
  )
  expect(validMcp.ok).toBe(true)

  const invalidMcp = validateMcpConfig(
    {
      targets: { futureHarness: 'enabled' },
      servers: {},
    },
    AGENT_MCP_TARGET_IDS,
  )
  expect(invalidMcp.ok).toBe(false)
  if (!invalidMcp.ok) {
    expect(invalidMcp.errors).toContainEqual({
      path: 'mcp.targets.futureHarness',
      message: 'uses an unsupported MCP target',
    })
  }

  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      harnesses: Object.fromEntries(
        harnessConfigIds.map((harnessConfigId) => [harnessConfigId, false]),
      ),
      mcp: {
        targets: targetPreferences,
        servers: {},
      },
    },
  })

  generateToFs(configPath)

  const schema = JSON.parse(
    fs.readFileSync('/workspace/agentplan.schema.json', 'utf8'),
  )
  expect(Object.keys(schema.properties.harnesses.properties)).toEqual(
    harnessConfigIds,
  )
  expect(
    Object.keys(schema.properties.mcp.properties.targets.properties),
  ).toEqual(AGENT_MCP_TARGET_IDS)
})

test('package MCP metadata stays visible in lock list verify and secret-safe projections', () => {
  const sentinels = [
    'agentplan-invariant-env-secret',
    'agentplan-invariant-header-secret',
    'agentplan-invariant-disabled-secret',
  ]
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      harnesses: { claude: true },
      mcp: {
        targets: { claudeCode: 'enabled' },
        servers: {
          localSecret: {
            type: 'local',
            command: 'node',
            args: ['secret-server.js'],
            env: { TOKEN: 'agentplan-invariant-env-secret' },
          },
          disabledSecret: {
            type: 'remote',
            enabled: false,
            url: 'https://disabled.example.com/agentplan-invariant-disabled-secret',
            headers: {
              Authorization: 'Bearer agentplan-invariant-disabled-secret',
            },
          },
        },
      },
    },
  })

  const result = generateToFs(configPath)
  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )
  const listResult = list({ configPath })
  const verifyResult = verify({ configPath })

  expect(lock.harnesses.claude).toEqual({ active: true, reason: 'config' })
  expect(lock.harnesses.claudeCode).toBeUndefined()

  expect(result.mcpPlan.targets.map((target) => target.targetId)).toEqual(
    AGENT_MCP_TARGET_IDS,
  )
  // The lock ledgers only owned artifacts; unowned targets get no entry and
  // their state is recomputed live by list and verify.
  expect(
    lock.mcp.targets.map((target: { targetId: string }) => target.targetId),
  ).toEqual(['opencode', 'claudeCode'])
  expect(listResult?.mcp.targets.map((target) => target.targetId)).toEqual(
    AGENT_MCP_TARGET_IDS,
  )

  for (const agent of AGENTS) {
    if (!agent.mcp) {
      continue
    }

    // Registry metadata projects through the live list surface; the lock
    // carries only ownership proof.
    const listTarget = listResult?.mcp.targets.find(
      (target) => target.targetId === agent.mcp?.targetId,
    )
    expect(listTarget?.artifactPath).toBe(agent.mcp.artifactPath)
    expect(listTarget?.outputFamily).toBe(agent.mcp.outputFamily)
  }

  expect(
    lock.mcp.targets.find(
      (target: { targetId: string }) => target.targetId === 'opencode',
    )?.contentHash,
  ).toMatch(/^[a-f0-9]{64}$/)
  expect(
    lock.mcp.targets.find(
      (target: { targetId: string }) => target.targetId === 'claudeCode',
    )?.contentHash,
  ).toMatch(/^[a-f0-9]{64}$/)

  expect(
    verifyResult.diagnostics.filter((d) => d.severity === 'error'),
  ).toEqual([])
  expect(
    verifyResult.diagnostics.filter((d) => d.severity === 'warning'),
  ).toEqual([])

  const projectedText = [
    JSON.stringify(lock),
    JSON.stringify(listResult),
    JSON.stringify(verifyResult),
  ].join('\n')
  for (const sentinel of sentinels) {
    expect(projectedText).not.toContain(sentinel)
  }
})

test('each MCP target declares a unique artifact path', () => {
  const artifactPaths = AGENTS.flatMap((agent) =>
    agent.mcp ? [agent.mcp.artifactPath] : [],
  )

  // Existing-artifact and ownership state is keyed by artifact path, so two
  // targets sharing a path would silently collide. Keep paths distinct.
  expect(new Set(artifactPaths).size).toBe(artifactPaths.length)
})
