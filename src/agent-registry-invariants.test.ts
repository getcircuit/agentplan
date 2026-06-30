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
  AGENT_MCP_SURFACE_IDS,
  AGENT_MCP_TARGET_IDS,
  agentMcpSurfaces,
  agentNeedsBridge,
  customAgentsSurfaces,
  instructionSurfaces,
  mcpSurfaces,
  reservedInstructionBasenames,
  skillsSurface,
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

/**
 * The MCP ownership entries from a lock's unified `artifacts[]`, normalized to
 * `{ targetId, artifactPath, contentHash }` (targetId == surface id). MCP
 * ownership lives under `mcp:<surfaceId>` ids; there is no separate mcp section.
 */
function mcpLockEntries(lock: {
  artifacts?: Array<{ id?: unknown; path?: unknown; contentHash?: unknown }>
}): Array<{ targetId: string; artifactPath: unknown; contentHash: unknown }> {
  return (lock.artifacts ?? [])
    .filter(
      (entry) => typeof entry.id === 'string' && entry.id.startsWith('mcp:'),
    )
    .map((entry) => ({
      targetId: (entry.id as string).slice('mcp:'.length),
      artifactPath: entry.path,
      contentHash: entry.contentHash,
    }))
}

test('package registry projects to bridge keys MCP targets schema keys and runtime validation', () => {
  // The bridge registry keys by AgentId for every agent owning a bridge surface
  // (a non-canonical instruction copy or a skills bridge).
  const bridgeAgentIds = AGENTS.flatMap((agent) =>
    agentNeedsBridge(agent) ? [agent.id] : [],
  )

  expect(Object.keys(HARNESSES)).toEqual(bridgeAgentIds)
  // MCP_TARGETS keys by surface id, the stable identity each materializing
  // surface owns. An agent may own several mcp surfaces, so the consumer view
  // enumerates surface ids, not agent ids.
  expect(Object.keys(MCP_TARGETS)).toEqual(AGENT_MCP_SURFACE_IDS)

  // The generalized projection invariant: every mcp surface in the registry
  // projects into the MCP consumer view under its own surface id, and its
  // coarse gate names a real agent id. surfaceId is decoupled from agentId
  // (an agent may own multiple mcp surfaces), so this no longer asserts
  // surfaceId === agentId. The two coincide for every harness today.
  for (const { agent, surface } of mcpSurfaces()) {
    const meta = MCP_TARGETS[surface.surfaceId]

    expect(meta).toBeDefined()
    expect(meta?.targetId).toBe(surface.targetId)
    expect(AGENT_IDS).toContain(surface.targetId)
    // The gate id is the owning agent (each agent owns at most one mcp surface
    // today), keeping `targets.<agentId>` the coarse switch over its surfaces.
    expect(surface.targetId).toBe(agent.id)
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

test('every surface of a kind projects into that kind consumer view', () => {
  // The generalized single-source invariant: filtering the registry by surface
  // kind yields the consumer projection for that kind, with no parallel list to
  // sync. An agent may own multiple surfaces of one kind; each projects, none
  // is dropped. Replaces the old "no more than one bridge instruction" pin,
  // which exists only because the planner could keep one nullable bridge.
  for (const agent of AGENTS) {
    const harness = HARNESSES[agent.id]

    // Each non-canonical instruction surface becomes a bridge row under the
    // agent's harness entry, in registry order.
    const bridgePaths = instructionSurfaces(agent)
      .filter((surface) => surface.path !== 'AGENTS.md')
      .map((surface) => surface.path)

    if (bridgePaths.length === 0) {
      if (harness) expect(harness.instructions).toEqual([])
    } else {
      expect(harness).toBeDefined()
      expect(harness?.instructions.map((bridge) => bridge.path)).toEqual(
        bridgePaths,
      )
    }

    // The skills surface, when present, becomes a single bridge row.
    const skills = skillsSurface(agent)

    if (skills) {
      expect(harness?.skills.map((bridge) => bridge.path)).toEqual([
        skills.path,
      ])
    } else if (harness) {
      expect(harness.skills).toEqual([])
    }

    // Each mcp surface projects into MCP_TARGETS under its own surface id.
    for (const surface of agentMcpSurfaces(agent)) {
      expect(MCP_TARGETS[surface.surfaceId]?.rootRelativePath).toBe(
        surface.artifactPath,
      )
    }
  }
})

test('reserved instruction basenames derive from the registry ambient surfaces', () => {
  // The skill-package guard must cover every ambient instruction file the
  // registry knows about, with no separate hardcoded list. Recompute the set
  // independently here so a new ambient harness that is not picked up fails.
  const expected = [
    ...new Set(
      AGENTS.flatMap((agent) =>
        instructionSurfaces(agent)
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

test('filename-identity custom-agent surfaces never list the dead name field', () => {
  // A filename-identity harness derives the agent name from the file basename, so
  // the renderer never emits `name` in frontmatter. Listing `name` in
  // allowedFields is therefore dead: it can never be the field that is emitted or
  // the field a capability skip would point at. Lock that out so a new
  // filename-identity surface does not reintroduce the dead entry.
  for (const { surface } of customAgentsSurfaces()) {
    if (surface.identity !== 'filename') continue
    expect(surface.allowedFields).not.toContain('name')
  }
})

test('package MCP metadata stays visible in lock list doctor and secret-safe projections', () => {
  const sentinels = [
    'agentplan-invariant-env-secret',
    'agentplan-invariant-header-secret',
    'agentplan-invariant-disabled-secret',
    // Copilot's vscodeServers family (`.vscode/mcp.json`) is a new MCP output
    // family. A secret in one of its servers must stay out of lock/list/doctor
    // exactly like the mcpServers families, so it gets its own sentinels here.
    'agentplan-invariant-copilot-env-secret',
    'agentplan-invariant-copilot-header-secret',
  ]

  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      // Enable copilot too so the vscodeServers surface materializes and its
      // server secrets pass through the same lock/list/doctor projections.
      targets: { claudeCode: 'enabled', copilot: 'enabled' },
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
        copilotLocalSecret: {
          command: 'node',
          args: ['copilot-server.js'],
          env: { COPILOT_TOKEN: 'agentplan-invariant-copilot-env-secret' },
        },
        copilotRemoteSecret: {
          url: 'https://copilot.example.com/mcp',
          headers: {
            Authorization: 'Bearer agentplan-invariant-copilot-header-secret',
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

  // The vscodeServers artifact was actually written under its `servers` root
  // key, proving the surface materialized and so its secrets really did flow
  // through the projections asserted secret-free below (a surface that never
  // wrote would make the secret-safety claim vacuous).
  const vscodeConfig = JSON.parse(
    fs.readFileSync('/workspace/.vscode/mcp.json', 'utf8'),
  )

  expect(Object.keys(vscodeConfig)).toEqual(['servers'])
  expect(JSON.stringify(vscodeConfig)).not.toContain('mcpServers')

  expect(result.mcpPlan.targets.map((target) => target.targetId)).toEqual(
    AGENT_MCP_TARGET_IDS,
  )
  // The lock ledgers only owned artifacts; unowned targets get no entry and
  // their state is recomputed live by list and doctor. opencode (detected by
  // the fake home marker), claudeCode, and copilot (both gated enabled) own
  // their artifacts.
  expect(mcpLockEntries(lock).map((target) => target.targetId)).toEqual([
    'opencode',
    'claudeCode',
    'copilot',
  ])
  expect(listResult?.mcp.targets.map((target) => target.targetId)).toEqual(
    AGENT_MCP_TARGET_IDS,
  )

  for (const { surface } of mcpSurfaces()) {
    // Registry metadata projects through the live list surface (keyed by
    // surface id); the lock carries only ownership proof.
    const listTarget = listResult?.mcp.targets.find(
      (target) => target.surfaceId === surface.surfaceId,
    )

    expect(listTarget?.artifactPath).toBe(surface.artifactPath)
    expect(listTarget?.outputFamily).toBe(surface.outputFamily)
  }

  expect(
    mcpLockEntries(lock).find((target) => target.targetId === 'opencode')
      ?.contentHash,
  ).toMatch(/^[a-f0-9]{64}$/)
  expect(
    mcpLockEntries(lock).find((target) => target.targetId === 'claudeCode')
      ?.contentHash,
  ).toMatch(/^[a-f0-9]{64}$/)
  expect(
    mcpLockEntries(lock).find((target) => target.targetId === 'copilot')
      ?.contentHash,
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

test('each MCP surface declares a unique artifact path and surface id', () => {
  const artifactPaths = mcpSurfaces().map(({ surface }) => surface.artifactPath)
  const surfaceIds = mcpSurfaces().map(({ surface }) => surface.surfaceId)

  // Existing-artifact and ownership state is keyed by artifact path, so two
  // surfaces sharing a path would silently collide. Keep paths distinct.
  expect(new Set(artifactPaths).size).toBe(artifactPaths.length)
  // Surface ids key the plan, lock, and materialize; they must be unique.
  expect(new Set(surfaceIds).size).toBe(surfaceIds.length)
})

test('no surface surfaceId contains a colon', () => {
  // Custom-agent lock keys parse on colons (`custom-agent:${surfaceId}:${agentName}`),
  // so a colon in any surfaceId would corrupt id parsing. Instruction and skills
  // bridge ledger ids also embed surfaceId (`instructions:${surfaceId}`,
  // `skills-bridge:${surfaceId}`), so a colon there would produce ambiguous ids.
  for (const agent of AGENTS) {
    for (const surface of agent.surfaces) {
      if (surface.kind === 'mcp' || surface.kind === 'customAgents') {
        expect(surface.surfaceId).not.toContain(':')
      }

      if (surface.kind === 'instruction' || surface.kind === 'skills') {
        expect(surface.surfaceId).not.toContain(':')
      }
    }
  }
})
