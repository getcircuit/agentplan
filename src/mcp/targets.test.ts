import { expect, test } from 'vitest'

import {
  AGENT_MCP_TARGET_IDS,
  agentMcpSurfaces,
  getAgent,
} from '../agents/index.ts'
import {
  buildMcpMaterializationPlan,
  MCP_TARGETS,
  readUnifiedMcpOwnership,
  splitMcpOwnership,
} from './targets.ts'

/** The artifact path of an agent's single mcp surface, for the projection tests. */
function mcpArtifactPath(agentId: Parameters<typeof getAgent>[0]): string {
  return agentMcpSurfaces(getAgent(agentId))[0].artifactPath
}

import { buildTestLocalServer } from '#test/utils/agentplan-fixtures.ts'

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
    mcpArtifactPath('opencode'),
  )
  expect(MCP_TARGETS.claudeCode?.rootRelativePath).toBe(
    mcpArtifactPath('claudeCode'),
  )
  expect(MCP_TARGETS.codex?.rootRelativePath).toBe(mcpArtifactPath('codex'))
  expect(MCP_TARGETS.cursor?.rootRelativePath).toBe(mcpArtifactPath('cursor'))
  expect(MCP_TARGETS.junie?.rootRelativePath).toBe(mcpArtifactPath('junie'))
  expect(MCP_TARGETS.gemini?.rootRelativePath).toBe(mcpArtifactPath('gemini'))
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

test('readUnifiedMcpOwnership reads a unified-only lock', () => {
  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: [
      {
        id: 'instructions:claudeCode',
        path: 'CLAUDE.md',
        kind: 'file',
        contentHash: 'aaa',
      },
      {
        id: 'mcp:opencode',
        path: 'opencode.json',
        kind: 'file',
        contentHash: 'oc',
      },
      {
        id: 'mcp:claudeCode',
        path: '.mcp.json',
        kind: 'file',
        contentHash: 'cc',
      },
    ],
  })

  expect(records).toEqual([
    { targetId: 'opencode', artifactPath: 'opencode.json', contentHash: 'oc' },
    { targetId: 'claudeCode', artifactPath: '.mcp.json', contentHash: 'cc' },
  ])
})

test('readUnifiedMcpOwnership migrates a legacy-only lock', () => {
  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: [],
    mcp: {
      targets: [
        {
          targetId: 'opencode',
          artifactPath: 'opencode.json',
          contentHash: 'oc',
        },
        {
          targetId: 'claudeCode',
          artifactPath: '.mcp.json',
          contentHash: 'cc',
        },
      ],
    },
  })

  expect(records).toEqual([
    { targetId: 'opencode', artifactPath: 'opencode.json', contentHash: 'oc' },
    { targetId: 'claudeCode', artifactPath: '.mcp.json', contentHash: 'cc' },
  ])
})

test('readUnifiedMcpOwnership unions a mixed lock without dropping either half', () => {
  // One surface migrated to the unified ledger, the other still only legacy:
  // a partially-migrated lock must keep both surfaces' ownership.
  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp:opencode',
        path: 'opencode.json',
        kind: 'file',
        contentHash: 'oc-unified',
      },
    ],
    mcp: {
      targets: [
        // Same surface in the legacy section must NOT override the unified entry.
        {
          targetId: 'opencode',
          artifactPath: 'opencode.json',
          contentHash: 'oc-legacy',
        },
        {
          targetId: 'claudeCode',
          artifactPath: '.mcp.json',
          contentHash: 'cc-legacy',
        },
      ],
    },
  })

  expect(records).toEqual([
    {
      targetId: 'opencode',
      artifactPath: 'opencode.json',
      contentHash: 'oc-unified',
    },
    {
      targetId: 'claudeCode',
      artifactPath: '.mcp.json',
      contentHash: 'cc-legacy',
    },
  ])
})

test('readUnifiedMcpOwnership drops hashless and path-escaping records', () => {
  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: [
      // No contentHash: parseOwnedArtifacts drops it (reporting residue).
      { id: 'mcp:opencode', path: 'opencode.json', kind: 'file' },
    ],
    mcp: {
      targets: [
        // Escapes the root: refused before it can drive an unlink.
        {
          targetId: 'claudeCode',
          artifactPath: '../evil.json',
          contentHash: 'cc',
        },
        // Hashless legacy entry: reporting residue with no authority.
        { targetId: 'codex', artifactPath: '.codex/config.toml' },
      ],
    },
  })

  expect(records).toEqual([])
})

test('splitMcpOwnership separates relocated and unknown surfaces from current ones', () => {
  const { current, orphaned } = splitMcpOwnership([
    { targetId: 'opencode', artifactPath: 'opencode.json', contentHash: 'oc' },
    // Relocated: a real surface whose recorded path no longer matches.
    { targetId: 'claudeCode', artifactPath: 'old-mcp.json', contentHash: 'cc' },
    // Unknown surface id: no registry entry, so it is cleanup, not current.
    { targetId: 'ghost', artifactPath: 'ghost.json', contentHash: 'g' },
  ])

  expect(current).toEqual([
    { targetId: 'opencode', artifactPath: 'opencode.json', contentHash: 'oc' },
  ])
  expect(orphaned).toEqual([
    { targetId: 'claudeCode', artifactPath: 'old-mcp.json', contentHash: 'cc' },
    { targetId: 'ghost', artifactPath: 'ghost.json', contentHash: 'g' },
  ])
})
