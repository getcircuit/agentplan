import { expect, test } from 'vitest'

import { parseOwnedArtifacts } from '../artifacts/ledger.ts'
import { buildOwnedEntryMcpPlan } from './owned-entry-planner.ts'
import type { OwnedEntryMcpTarget } from './owned-entry-targets.ts'
import { validateMcpConfig } from './validator.ts'
import { createJsoncOwnedEntryStrategy } from '../artifacts/jsonc-strategy.ts'
import { hashCanonicalValue } from '../artifacts/canonical-value.ts'
import type { HarnessId } from '../agents/contract.ts'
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
const detected = new Set<HarnessId>(['opencode', 'gemini'])

function opencodeOp(
  mcp: McpConfig,
  lock: { artifacts: unknown[] } | null = null,
) {
  const plan = buildOwnedEntryMcpPlan({
    atHome: false,
    mcp,
    harnesses: bothEnabled,
    detectedHarnesses: detected,
    previousArtifacts: parseOwnedArtifacts(lock?.artifacts),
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
    schemaVersion: 2,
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
    schemaVersion: 2,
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
    schemaVersion: 2,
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
    atHome: false,
    mcp: config({ linear: { url: 'https://x' } }),
    harnesses: { opencode: 'disabled', gemini: 'enabled' },
    detectedHarnesses: detected,
    previousArtifacts: parseOwnedArtifacts(lock?.artifacts),
  })
  const op = plan.operations.find((o) => o.rootRelativePath === 'opencode.json')
  expect(op?.desiredEntries).toEqual([{ name: 'linear', removed: true }])
})

test('a forged whole-file mcp:opencode record does not block the surface', () => {
  // A whole-file `mcp:opencode` record carries no per-entry claim the planner
  // recognizes, so the surface plans normally against empty previousHashes
  // rather than being suppressed by a guard.
  const lock = {
    schemaVersion: 2,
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
    atHome: false,
    mcp,
    harnesses: bothEnabled,
    detectedHarnesses: detected,
    previousArtifacts: [],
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

// The planner gates each surface on its `targetId` (the
// `harnesses.<harnessId>` key), NEVER on its `surfaceId` (which keys the lock
// record). Every real MCP surface has `surfaceId === targetId`, so a
// `surfaceId as HarnessId` gate would behave identically yet be latent-wrong: a
// surface whose identity differs from its gate would be controlled by the
// wrong key. This synthetic surface has `surfaceId !== targetId` to lock the
// decoupling in.
const decoupledSurface: OwnedEntryMcpTarget = {
  homeOnly: false,
  surfaceId: 'lockRecordId',
  // Gate on opencode; the surface's identity ('lockRecordId') is deliberately
  // NOT an agent id.
  targetId: 'opencode' as HarnessId,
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
    atHome: false,
    mcp: config({ linear: { url: 'https://x' } }),
    harnesses: { opencode: 'enabled', lockRecordId: 'disabled' },
    detectedHarnesses: new Set<HarnessId>(),
    previousArtifacts: [],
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
    schemaVersion: 2,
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
    atHome: false,
    mcp: config({ linear: { url: 'https://x' } }),
    harnesses: { opencode: 'disabled', lockRecordId: 'enabled' },
    detectedHarnesses: new Set<HarnessId>(),
    previousArtifacts: parseOwnedArtifacts(lock?.artifacts),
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
    schemaVersion: 2,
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
