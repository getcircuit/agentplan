import { expect, test } from 'vitest'

import { AGENT_MCP_TARGET_IDS, getAgent } from '../agents/index.ts'
import {
  buildMcpMaterializationPlan,
  isMcpTargetId,
  MCP_TARGETS,
} from './targets.ts'
import { buildTestLocalServer } from '#test/utils/agentplan-fixtures.ts'

test('isMcpTargetId accepts real targets and rejects inherited object keys', () => {
  expect(isMcpTargetId('opencode')).toBe(true)
  expect(isMcpTargetId('gemini')).toBe(true)
  // A lock file can carry any string; inherited keys must not pass the guard.
  expect(isMcpTargetId('toString')).toBe(false)
  expect(isMcpTargetId('constructor')).toBe(false)
  expect(isMcpTargetId('nope')).toBe(false)
})

test('represents MCP targets independently from instruction harnesses', () => {
  expect(MCP_TARGETS.opencode).toMatchObject({
    rootRelativePath: 'opencode.json',
    outputFamily: 'opencode',
    supportsDisabledEntries: true,
  })
  expect(MCP_TARGETS.claudeCode).toMatchObject({
    rootRelativePath: '.mcp.json',
    outputFamily: 'mcpServers',
    supportsDisabledEntries: false,
  })
  expect(MCP_TARGETS.codex).toMatchObject({
    rootRelativePath: '.codex/config.toml',
    outputFamily: 'codexToml',
    supportsDisabledEntries: true,
  })
  expect(MCP_TARGETS.cursor).toMatchObject({
    rootRelativePath: '.cursor/mcp.json',
    outputFamily: 'mcpServers',
    supportsDisabledEntries: false,
  })
  expect(MCP_TARGETS.junie).toMatchObject({
    rootRelativePath: '.junie/mcp/mcp.json',
    outputFamily: 'mcpServers',
    supportsDisabledEntries: false,
  })
  expect(MCP_TARGETS.gemini).toMatchObject({
    rootRelativePath: '.gemini/settings.json',
    outputFamily: 'mcpServers',
    supportsDisabledEntries: false,
  })
})

test('projects MCP target metadata from harness packages', () => {
  expect(MCP_TARGETS.opencode?.rootRelativePath).toBe(
    getAgent('opencode').mcp?.artifactPath,
  )
  expect(MCP_TARGETS.claudeCode?.rootRelativePath).toBe(
    getAgent('claudeCode').mcp?.artifactPath,
  )
  expect(MCP_TARGETS.codex?.rootRelativePath).toBe(
    getAgent('codex').mcp?.artifactPath,
  )
  expect(MCP_TARGETS.cursor?.rootRelativePath).toBe(
    getAgent('cursor').mcp?.artifactPath,
  )
  expect(MCP_TARGETS.junie?.rootRelativePath).toBe(
    getAgent('junie').mcp?.artifactPath,
  )
  expect(MCP_TARGETS.gemini?.rootRelativePath).toBe(
    getAgent('gemini').mcp?.artifactPath,
  )
})

test('default-enables only detected targets when servers exist', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: {
        docs: buildTestLocalServer({ args: ['scripts/mcp/docs.js'] }),
      },
    },
    {},
    {
      detectedTargets: new Set(['opencode']),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'opencode'),
  ).toMatchObject({
    preference: 'enabled',
    preferenceSource: 'detected',
    status: 'write',
    reason: 'target-enabled',
  })
  // Derive the undetected set from the registry so a newly added MCP target
  // (e.g. gemini) is covered automatically instead of silently skipped.
  const undetectedTargets = AGENT_MCP_TARGET_IDS.filter(
    (targetId) => targetId !== 'opencode',
  )
  expect(undetectedTargets).toContain('gemini')
  for (const undetected of undetectedTargets) {
    expect(
      plan.targets.find((target) => target.targetId === undetected),
    ).toMatchObject({
      preference: 'disabled',
      preferenceSource: 'default',
      status: 'skip',
      reason: 'target-disabled',
    })
  }
})

test('detection-defaults every installed target uniformly, not just opencode', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: { docs: buildTestLocalServer() },
    },
    {},
    {
      detectedTargets: new Set(['claudeCode', 'codex']),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'claudeCode'),
  ).toMatchObject({ preference: 'enabled', preferenceSource: 'detected' })
  expect(
    plan.targets.find((target) => target.targetId === 'codex'),
  ).toMatchObject({ preference: 'enabled', preferenceSource: 'detected' })
  expect(
    plan.targets.find((target) => target.targetId === 'opencode'),
  ).toMatchObject({ preference: 'disabled', preferenceSource: 'default' })
})

test('skips all targets when no harness is detected even with servers declared', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: { docs: buildTestLocalServer() },
    },
    {},
    {
      detectedTargets: new Set(),
    },
  )

  for (const target of plan.targets) {
    expect(target).toMatchObject({
      preference: 'disabled',
      preferenceSource: 'default',
      status: 'skip',
    })
  }
})

test('explicit disabled beats detection', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: { docs: buildTestLocalServer() },
    },
    { opencode: 'disabled' },
    {
      detectedTargets: new Set(['opencode']),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'opencode'),
  ).toMatchObject({
    preference: 'disabled',
    preferenceSource: 'explicit',
    status: 'skip',
    reason: 'target-disabled',
  })
})

test('explicit enabled beats a missing detection', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: { docs: buildTestLocalServer() },
    },
    { junie: 'enabled' },
    {
      detectedTargets: new Set(),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'junie'),
  ).toMatchObject({
    preference: 'enabled',
    preferenceSource: 'explicit',
    status: 'write',
    reason: 'target-enabled',
  })
})

test('degrades a detection-defaulted target to a skip with the unsupported-server-shape reason', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: { docs: buildTestLocalServer() },
    },
    {},
    {
      detectedTargets: new Set(['claudeCode']),
      degradedTargets: new Set(['claudeCode']),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'claudeCode'),
  ).toMatchObject({
    preference: 'enabled',
    preferenceSource: 'detected',
    status: 'skip',
    reason: 'unsupported-server-shape',
  })
})

test('an explicitly enabled target with no servers declared skips its mcp artifact', () => {
  // Constraint A: gate(agent) = "enabled" forces the agent's gate on, but the
  // MCP surface still ANDs its own intrinsic precondition (servers declared).
  // With an empty server map there is nothing to launch, so no .mcp.json is
  // written; the target is a no-mcp-servers skip, not a write of an empty file.
  const plan = buildMcpMaterializationPlan(
    { servers: {} },
    { junie: 'enabled' },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'junie'),
  ).toMatchObject({
    preference: 'enabled',
    preferenceSource: 'explicit',
    status: 'skip',
    reason: 'no-mcp-servers',
  })
})

test('plans an explicitly enabled junie target as a write', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: {
        docs: buildTestLocalServer(),
      },
    },
    { junie: 'enabled' },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'junie'),
  ).toMatchObject({
    preference: 'enabled',
    preferenceSource: 'explicit',
    status: 'write',
    reason: 'target-enabled',
  })
})

test('plans disabled servers as emitted only for targets with disabled-entry support', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: {
        github: { enabled: false },
      },
    },
    { claudeCode: 'enabled' },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'opencode')?.serverPlans,
  ).toEqual([
    {
      serverName: 'github',
      enabled: false,
      status: 'emit',
      reason: 'server-disabled',
    },
  ])
  expect(
    plan.targets.find((target) => target.targetId === 'claudeCode')
      ?.serverPlans,
  ).toEqual([
    {
      serverName: 'github',
      enabled: false,
      status: 'omit-disabled',
      reason: 'server-disabled-not-supported',
    },
  ])
  expect(
    plan.targets.find((target) => target.targetId === 'codex')?.serverPlans,
  ).toEqual([
    {
      serverName: 'github',
      enabled: false,
      status: 'emit',
      reason: 'server-disabled',
    },
  ])
  expect(
    plan.targets.find((target) => target.targetId === 'cursor')?.serverPlans,
  ).toEqual([
    {
      serverName: 'github',
      enabled: false,
      status: 'omit-disabled',
      reason: 'server-disabled-not-supported',
    },
  ])
  expect(
    plan.targets.find((target) => target.targetId === 'junie')?.serverPlans,
  ).toEqual([
    {
      serverName: 'github',
      enabled: false,
      status: 'omit-disabled',
      reason: 'server-disabled-not-supported',
    },
  ])
})

test('preserves existing artifacts as user-owned when no previous lock proves ownership', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: {
        docs: buildTestLocalServer(),
      },
    },
    {},
    {
      desiredArtifacts: { opencode: { contentHash: 'desired-hash' } },
      existingArtifacts: { 'opencode.json': { contentHash: 'existing-hash' } },
      detectedTargets: new Set(['opencode']),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'opencode'),
  ).toMatchObject({
    contentHash: 'desired-hash',
    status: 'preserve',
    reason: 'user-owned-artifact',
  })
})

test('preserves locked artifacts when current content has drifted', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: {
        docs: buildTestLocalServer(),
      },
    },
    {},
    {
      desiredArtifacts: { opencode: { contentHash: 'desired-hash' } },
      existingArtifacts: { 'opencode.json': { contentHash: 'user-edit-hash' } },
      previousTargets: [
        {
          targetId: 'opencode',
          artifactPath: 'opencode.json',
          contentHash: 'previous-agentplan-hash',
        },
      ],
      detectedTargets: new Set(['opencode']),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'opencode'),
  ).toMatchObject({ status: 'preserve', reason: 'content-drifted' })
})

test('adopts byte-identical existing artifacts even without a lock record', () => {
  // A lock rewritten by another agentplan version (branch switch) loses the
  // ownership record while the artifact stays on disk. Identical content is
  // safe to claim, and claiming it re-records ownership in the next lock.
  const plan = buildMcpMaterializationPlan(
    {
      servers: {
        docs: buildTestLocalServer(),
      },
    },
    {},
    {
      desiredArtifacts: { opencode: { contentHash: 'desired-hash' } },
      existingArtifacts: { 'opencode.json': { contentHash: 'desired-hash' } },
      detectedTargets: new Set(['opencode']),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'opencode'),
  ).toMatchObject({ status: 'unchanged', reason: 'content-matches' })
})

test('adopts byte-identical existing artifacts when the lock hash is stale', () => {
  // A crash between the artifact write and the lock write leaves the lock
  // remembering the previous content. The on-disk file equals what this run
  // would write, so it is unchanged, not drifted.
  const plan = buildMcpMaterializationPlan(
    {
      servers: {
        docs: buildTestLocalServer(),
      },
    },
    {},
    {
      desiredArtifacts: { opencode: { contentHash: 'desired-hash' } },
      existingArtifacts: { 'opencode.json': { contentHash: 'desired-hash' } },
      previousTargets: [
        {
          targetId: 'opencode',
          artifactPath: 'opencode.json',
          contentHash: 'stale-pre-crash-hash',
        },
      ],
      detectedTargets: new Set(['opencode']),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'opencode'),
  ).toMatchObject({ status: 'unchanged', reason: 'content-matches' })
})

test('updates locked artifacts when only desired content changed', () => {
  const plan = buildMcpMaterializationPlan(
    {
      servers: {
        docs: buildTestLocalServer(),
      },
    },
    {},
    {
      desiredArtifacts: { opencode: { contentHash: 'desired-hash' } },
      existingArtifacts: { 'opencode.json': { contentHash: 'previous-hash' } },
      previousTargets: [
        {
          targetId: 'opencode',
          artifactPath: 'opencode.json',
          contentHash: 'previous-hash',
        },
      ],
      detectedTargets: new Set(['opencode']),
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'opencode'),
  ).toMatchObject({ status: 'update', reason: 'content-outdated' })
})

test('skips user-owned artifacts at disabled targets even when a hashless lock entry exists', () => {
  // Lock entries without a contentHash are reporting records written for
  // skip/preserve/remove statuses; they must not be read back as ownership.
  const plan = buildMcpMaterializationPlan(
    { servers: {} },
    {},
    {
      existingArtifacts: {
        '.cursor/mcp.json': { contentHash: 'user-content-hash' },
      },
      previousTargets: [
        { targetId: 'cursor', artifactPath: '.cursor/mcp.json' },
      ],
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'cursor'),
  ).toMatchObject({ status: 'skip', reason: 'no-mcp-servers' })
})

test('removes stale locked artifacts when servers or targets are removed', () => {
  const plan = buildMcpMaterializationPlan(
    { servers: {} },
    {},
    {
      existingArtifacts: { 'opencode.json': { contentHash: 'previous-hash' } },
      previousTargets: [
        {
          targetId: 'opencode',
          artifactPath: 'opencode.json',
          contentHash: 'previous-hash',
        },
      ],
    },
  )

  expect(
    plan.targets.find((target) => target.targetId === 'opencode'),
  ).toMatchObject({ status: 'remove', reason: 'no-mcp-servers' })
})
