import { expect, test } from 'vitest'

import {
  isMcpListManagedArtifactState,
  projectMcpGenerateState,
  projectMcpListArtifactState,
  projectMcpDoctorState,
} from './state-projection.ts'
import type { McpTargetPlan } from './targets.ts'

function target(
  overrides: Partial<McpTargetPlan> & Pick<McpTargetPlan, 'reason' | 'status'>,
): McpTargetPlan {
  return {
    outputFamily: 'opencode',
    preference: 'enabled',
    preferenceSource: 'explicit',
    rootRelativePath: 'opencode.json',
    serverPlans: [],
    supportsDisabledEntries: true,
    surfaceId: 'opencode',
    targetId: 'opencode',
    ...overrides,
  }
}

test('projects generate and list states from one source', () => {
  const cases = [
    {
      target: target({ status: 'write', reason: 'target-enabled' }),
      generate: 'created',
      list: 'missing-managed',
    },
    {
      target: target({ status: 'unchanged', reason: 'content-matches' }),
      generate: 'unchanged',
      list: 'managed-in-sync',
    },
    {
      target: target({ status: 'preserve', reason: 'user-owned-artifact' }),
      generate: 'preserved-user-owned',
      list: 'user-owned-preserved',
    },
    {
      target: target({ status: 'preserve', reason: 'content-drifted' }),
      generate: 'preserved-drifted',
      list: 'managed-drifted',
    },
    {
      target: target({ status: 'update', reason: 'content-outdated' }),
      generate: 'updated',
      list: 'stale-managed',
    },
    {
      target: target({ status: 'skip', reason: 'target-disabled' }),
      generate: 'skipped-inactive',
      list: 'inactive-target',
    },
  ] as const

  for (const entry of cases) {
    expect(projectMcpGenerateState(entry.target)).toBe(entry.generate)
    expect(projectMcpListArtifactState(entry.target)).toBe(entry.list)
  }
})

test('only list states backed by managed artifacts count as materialized', () => {
  expect(isMcpListManagedArtifactState('managed-in-sync')).toBe(true)
  expect(isMcpListManagedArtifactState('managed-drifted')).toBe(true)
  expect(isMcpListManagedArtifactState('stale-managed')).toBe(true)
  expect(isMcpListManagedArtifactState('missing-managed')).toBe(false)
  expect(isMcpListManagedArtifactState('user-owned-preserved')).toBe(false)
  expect(isMcpListManagedArtifactState('inactive-target')).toBe(false)
})

test('projects verify severity and copy for key MCP artifact states', () => {
  expect(
    projectMcpDoctorState({
      exists: false,
      relPath: 'opencode.json',
      target: target({ status: 'write', reason: 'target-enabled' }),
    }).messages,
  ).toEqual([
    {
      severity: 'error',
      code: 'artifact-missing',
      message:
        'missing managed MCP artifact opencode.json; rerun agentplan generate',
    },
  ])

  expect(
    projectMcpDoctorState({
      exists: true,
      relPath: 'opencode.json',
      target: target({ status: 'preserve', reason: 'user-owned-artifact' }),
    }),
  ).toEqual({
    userOwned: true,
    messages: [
      {
        severity: 'warning',
        code: 'artifact-user-owned-preserved',
        message:
          'user-owned MCP artifact preserved: opencode.json; Agentplan will leave it untouched; remove it before regenerating if Agentplan should own it',
      },
    ],
  })

  expect(
    projectMcpDoctorState({
      exists: true,
      relPath: 'opencode.json',
      target: target({ status: 'preserve', reason: 'content-drifted' }),
    }).messages,
  ).toEqual([
    {
      severity: 'error',
      code: 'artifact-diverged',
      message:
        'diverged managed MCP artifact opencode.json; Agentplan will not overwrite it automatically; restore the lock-owned content or remove it before regenerating',
    },
  ])
})

test('hashless missing cleanup records remain inactive but hashed ones are missing managed', () => {
  const hashless = target({
    status: 'skip',
    reason: 'locked-artifact-missing',
  })

  const hashed = target({
    previousContentHash: 'abc123',
    status: 'skip',
    reason: 'locked-artifact-missing',
  })

  expect(projectMcpListArtifactState(hashless)).toBe('inactive-target')
  expect(projectMcpListArtifactState(hashed)).toBe('missing-managed')
  expect(
    projectMcpDoctorState({
      exists: false,
      relPath: 'opencode.json',
      target: hashless,
    }).messages,
  ).toEqual([])
  expect(
    projectMcpDoctorState({
      exists: false,
      relPath: 'opencode.json',
      target: hashed,
    }).messages,
  ).toEqual([
    {
      severity: 'error',
      code: 'artifact-missing',
      message:
        'missing managed MCP artifact opencode.json; rerun agentplan generate',
    },
  ])
})

test('a write declined at materialize time reports preserved-drifted, not created', () => {
  expect(
    projectMcpGenerateState(
      target({ status: 'write', reason: 'target-enabled' }),
      {
        rootRelativePath: 'opencode.json',
        operation: 'write',
        result: 'declined',
      },
    ),
  ).toBe('preserved-drifted')
})
