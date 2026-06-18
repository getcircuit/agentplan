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
import {
  AGENTS,
  AGENT_IDS,
  AGENT_MCP_TARGET_IDS,
  CANONICAL_AGENTS_FILENAME,
  agentNeedsBridge,
  reservedInstructionBasenames,
} from './agents/index.ts'
import { HARNESSES } from './harnesses.ts'
import { list } from './list.ts'
import { MCP_TARGETS } from './mcp/targets.ts'
import { validateMcpConfig } from './mcp/validator.ts'
import { doctor } from './doctor.ts'
import {
  createAgentplanWorkspace,
  executeGenerateResult,
} from '#test/utils/agentplan-fixtures.ts'

function generateToFs(configPath: string) {
  const result = generate({ configPath })
  executeGenerateResult(configPath, result)
  return result
}

test('package registry projects to bridge keys MCP targets schema keys and runtime validation', () => {
  // The bridge registry keys by AgentId for every agent owning a bridge surface
  // (a non-canonical instruction copy or a skills bridge).
  const bridgeAgentIds = AGENTS.flatMap((agent) =>
    agentNeedsBridge(agent) ? [agent.id] : [],
  )

  expect(Object.keys(HARNESSES)).toEqual(bridgeAgentIds)
  expect(Object.keys(MCP_TARGETS)).toEqual(AGENT_MCP_TARGET_IDS)

  // An mcp surface is optional in the type (MCP_TARGETS is Partial over
  // AgentId); when present, its targetId must equal the agent id so the
  // registries stay keyed consistently. MCP target ids are a subset of all
  // agent ids.
  for (const agent of AGENTS) {
    if (agent.mcp) {
      expect(agent.mcp.targetId).toBe(agent.id)
    }
  }
  expect(AGENT_MCP_TARGET_IDS.every((id) => AGENT_IDS.includes(id))).toBe(true)

  const targetPreferences = Object.fromEntries(
    AGENT_MCP_TARGET_IDS.map((targetId) => [targetId, 'disabled']),
  )
  // The flat `mcp` map is the server registry; an empty one is valid.
  const validMcp = validateMcpConfig({})
  expect(validMcp.ok).toBe(true)

  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      targets: targetPreferences,
      mcp: {},
    },
  })

  generateToFs(configPath)

  const schema = JSON.parse(
    fs.readFileSync('/workspace/agentplan.schema.json', 'utf8'),
  )
  // The gate spans every surface an agent owns, so the schema enumerates all
  // agent ids, not just the MCP-target subset.
  expect(Object.keys(schema.properties.targets.properties)).toEqual(AGENT_IDS)
  // mcp is now a bare server map: no nested targets/servers properties.
  expect(schema.properties.mcp.additionalProperties).toBeDefined()
})

test('no agent declares more than one bridge instruction surface', () => {
  // agentBridgeInstructionPath returns the FIRST non-canonical instruction, and
  // the harness planner writes exactly one bridge per agent. The instructions[]
  // shape structurally permits a second non-canonical surface, which would be
  // silently dropped. Pin the assumption so a future second surface fails here
  // loudly instead of leaking a missing bridge.
  for (const agent of AGENTS) {
    const bridgeSurfaces = agent.instructions.filter(
      (surface) => surface.path !== CANONICAL_AGENTS_FILENAME,
    )
    expect(bridgeSurfaces.length).toBeLessThanOrEqual(1)
  }
})

test('reserved instruction basenames derive from the registry ambient surfaces', () => {
  // The skill-package guard must cover every ambient instruction file the
  // registry knows about, with no separate hardcoded list. Recompute the set
  // independently here so a new ambient harness that is not picked up fails.
  const expected = [
    ...new Set(
      AGENTS.flatMap((agent) =>
        agent.instructions
          .filter((surface) => surface.ambient)
          .map((surface) => surface.path.split('/').pop()),
      ),
    ),
  ].sort()

  expect(reservedInstructionBasenames()).toEqual(expected)
  // The three AGENTS-convention basenames are the live coverage today.
  expect(reservedInstructionBasenames()).toEqual([
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
  ])
})

test('package MCP metadata stays visible in lock list doctor and secret-safe projections', () => {
  const sentinels = [
    'agentplan-invariant-env-secret',
    'agentplan-invariant-header-secret',
    'agentplan-invariant-disabled-secret',
  ]
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      targets: { claudeCode: 'enabled' },
      mcp: {
        localSecret: {
          command: 'node',
          args: ['secret-server.js'],
          env: { TOKEN: 'agentplan-invariant-env-secret' },
        },
        disabledSecret: {
          enabled: false,
          url: 'https://disabled.example.com/agentplan-invariant-disabled-secret',
          headers: {
            Authorization: 'Bearer agentplan-invariant-disabled-secret',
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
  const doctorResult = doctor({ configPath })

  expect(lock.harnesses.claudeCode).toEqual({ active: true, reason: 'config' })
  expect(lock.harnesses.claude).toBeUndefined()

  expect(result.mcpPlan.targets.map((target) => target.targetId)).toEqual(
    AGENT_MCP_TARGET_IDS,
  )
  // The lock ledgers only owned artifacts; unowned targets get no entry and
  // their state is recomputed live by list and doctor.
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
    doctorResult.diagnostics.filter((d) => d.severity === 'error'),
  ).toEqual([])
  expect(
    doctorResult.diagnostics
      .filter((d) => d.severity === 'warning')
      .filter((d) => d.code !== 'no-instruction-sources'),
  ).toEqual([])

  const projectedText = [
    JSON.stringify(lock),
    JSON.stringify(listResult),
    JSON.stringify(doctorResult),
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
