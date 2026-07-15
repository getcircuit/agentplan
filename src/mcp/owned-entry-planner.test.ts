import { expect, test } from 'vitest'

import { buildOwnedEntryMcpPlan } from './owned-entry-planner.ts'
import type { OwnedEntryMcpTarget } from './owned-entry-targets.ts'
import { validateMcpConfig } from './validator.ts'
import { createJsoncOwnedEntryStrategy } from '../artifacts/jsonc-strategy.ts'
import { hashCanonicalValue } from '../artifacts/canonical-value.ts'
import type { AgentId } from '../agents/contract.ts'
import type { McpConfig } from './validator.ts'

function config(mcp: Record<string, unknown>): McpConfig {
  const result = validateMcpConfig(mcp)
  if (!result.ok) throw new Error('fixture config failed to validate')
  return result.value
}

const bothEnabled: Record<string, 'enabled' | 'disabled'> = {
  opencode: 'enabled',
  gemini: 'enabled',
}
const detected = new Set<AgentId>(['opencode', 'gemini'])

function opencodeOp(mcp: McpConfig, lock: unknown = null) {
  const plan = buildOwnedEntryMcpPlan({
    mcp,
    targets: bothEnabled,
    detectedTargets: detected,
    lock,
  })
  return {
    plan,
    op: plan.operations.find((o) => o.rootRelativePath === 'opencode.json'),
  }
}

test('enabled surface with servers upserts each desired server', () => {
  const { op } = opencodeOp(config({ linear: { url: 'https://x' } }))
  expect(op?.ledgerId).toBe('mcp-entries:opencode')
  expect(op?.desiredEntries).toEqual([
    { name: 'linear', removed: false, value: expect.anything() },
  ])
})

test('a server dropped from config becomes an explicit removal of the previously-claimed entry', () => {
  const lock = {
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp-entries:opencode',
        path: 'opencode.json',
        kind: 'owned-entries',
        entries: { linear: 'oldhash', notion: 'oldhash2' },
      },
    ],
  }
  // Config keeps only linear; notion must be removed.
  const { op } = opencodeOp(config({ linear: { url: 'https://x' } }), lock)
  const removed = op?.desiredEntries.filter((e) => e.removed).map((e) => e.name)
  expect(removed).toEqual(['notion'])
})

test('zero desired servers with a prior record emits removals only (no upserts), file stays', () => {
  const lock = {
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp-entries:opencode',
        path: 'opencode.json',
        kind: 'owned-entries',
        entries: { linear: 'oldhash' },
      },
    ],
  }
  const { op } = opencodeOp(config({}), lock)
  expect(op?.desiredEntries).toEqual([{ name: 'linear', removed: true }])
})

test('zero desired servers and no prior record emits no operation at all', () => {
  const { op } = opencodeOp(config({}), null)
  expect(op).toBeUndefined()
})

test('a disabled surface removes its previously-claimed entries and upserts none', () => {
  const lock = {
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp-entries:opencode',
        path: 'opencode.json',
        kind: 'owned-entries',
        entries: { linear: 'oldhash' },
      },
    ],
  }
  const plan = buildOwnedEntryMcpPlan({
    mcp: config({ linear: { url: 'https://x' } }),
    targets: { opencode: 'disabled', gemini: 'enabled' },
    detectedTargets: detected,
    lock,
  })
  const op = plan.operations.find((o) => o.rootRelativePath === 'opencode.json')
  expect(op?.desiredEntries).toEqual([{ name: 'linear', removed: true }])
})

test('a raw whole-file mcp:opencode record no longer blocks the surface (migration runs pre-plan)', () => {
  // The planner reads an ALREADY-MIGRATED lock. A raw whole-file `mcp:opencode`
  // record carries no per-entry claim the planner recognizes, so the surface
  // plans normally against empty previousHashes rather than being suppressed by a
  // guard. Converting the whole-file record is the pre-plan migration's job.
  const lock = {
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp:opencode',
        path: 'opencode.json',
        kind: 'file',
        contentHash: 'deadbeef',
      },
    ],
  }
  const { plan, op } = opencodeOp(
    config({ linear: { url: 'https://x' } }),
    lock,
  )

  expect(op?.rootRelativePath).toBe('opencode.json')
  expect(op?.previousHashes).toEqual({})
  expect(op?.desiredEntries).toEqual([
    { name: 'linear', removed: false, value: expect.anything() },
  ])
  // Gemini also plans normally.
  expect(
    plan.operations.some((o) => o.rootRelativePath === '.gemini/settings.json'),
  ).toBe(true)
})

test('Gemini omits a disabled server while opencode persists it as an entry', () => {
  const mcp = config({
    linear: { url: 'https://x' },
    off: { enabled: false, command: 'node', args: [] },
  })
  const plan = buildOwnedEntryMcpPlan({
    mcp,
    targets: bothEnabled,
    detectedTargets: detected,
    lock: null,
  })
  const gemini = plan.operations.find(
    (o) => o.rootRelativePath === '.gemini/settings.json',
  )
  const opencode = plan.operations.find(
    (o) => o.rootRelativePath === 'opencode.json',
  )
  // Gemini upserts only linear (the disabled server is omitted, not persisted).
  expect(gemini?.desiredEntries.map((e) => e.name)).toEqual(['linear'])
  // opencode upserts BOTH: the disabled server persists as an entry.
  expect(opencode?.desiredEntries.map((e) => e.name).sort()).toEqual([
    'linear',
    'off',
  ])
})

// design-07 `.8`: the planner gates each surface on its `targetId` (the
// `targets.<agentId>` key), NEVER on its `surfaceId` (which keys the lock
// record). Every real MCP surface has `surfaceId === targetId`, so the prior
// `surfaceId as AgentId` gate was byte-identical yet latent-wrong: a surface
// whose identity differs from its gate would have been controlled by the wrong
// key. This synthetic surface has `surfaceId !== targetId` to lock the
// decoupling in and prevent regression.
const decoupledSurface: OwnedEntryMcpTarget = {
  surfaceId: 'lockRecordId',
  // Gate on opencode; the surface's identity ('lockRecordId') is deliberately
  // NOT an agent id.
  targetId: 'opencode' as AgentId,
  artifactPath: 'decoupled.json',
  mcpContainerKey: 'mcp',
  createStrategy: () =>
    createJsoncOwnedEntryStrategy({ containerPath: ['mcp'] }),
  mapServer: (server) => server,
}

test('gate keys on targetId: targets[targetId] enables a surface whose surfaceId differs', () => {
  // targetId enabled, surfaceId explicitly "disabled". Gating on targetId means
  // ENABLED, so the desired server is upserted; the surfaceId key is ignored.
  const plan = buildOwnedEntryMcpPlan({
    mcp: config({ linear: { url: 'https://x' } }),
    targets: { opencode: 'enabled', lockRecordId: 'disabled' },
    detectedTargets: new Set<AgentId>(),
    lock: null,
    surfaces: [decoupledSurface],
  })
  const op = plan.operations.find(
    (o) => o.rootRelativePath === 'decoupled.json',
  )
  // The lock record still keys on surfaceId (ledger id unchanged).
  expect(op?.ledgerId).toBe('mcp-entries:lockRecordId')
  expect(op?.desiredEntries).toEqual([
    { name: 'linear', removed: false, value: expect.anything() },
  ])
})

test('gate ignores surfaceId: targets[surfaceId] does NOT control the surface', () => {
  // targetId disabled, surfaceId enabled, with a prior claim. Gating on targetId
  // means DISABLED, so the previously-claimed entry is removed and nothing is
  // upserted. A gate wrongly keyed on surfaceId would have upserted instead.
  const lock = {
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp-entries:lockRecordId',
        path: 'decoupled.json',
        kind: 'owned-entries',
        entries: { linear: 'oldhash' },
      },
    ],
  }
  const plan = buildOwnedEntryMcpPlan({
    mcp: config({ linear: { url: 'https://x' } }),
    targets: { opencode: 'disabled', lockRecordId: 'enabled' },
    detectedTargets: new Set<AgentId>(),
    lock,
    surfaces: [decoupledSurface],
  })
  const op = plan.operations.find(
    (o) => o.rootRelativePath === 'decoupled.json',
  )
  expect(op?.desiredEntries).toEqual([{ name: 'linear', removed: true }])
})

test('previousHashes carries the prior lock hashes for touch-time proofs', () => {
  const priorHash = hashCanonicalValue({ type: 'remote', url: 'https://x' })
  const lock = {
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp-entries:opencode',
        path: 'opencode.json',
        kind: 'owned-entries',
        entries: { linear: priorHash },
      },
    ],
  }
  const { op } = opencodeOp(config({ linear: { url: 'https://x' } }), lock)
  expect(op?.previousHashes).toEqual({ linear: priorHash })
})
