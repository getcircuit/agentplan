import { expect, test } from 'vitest'

import type { McpConfig } from '../../mcp/validator.ts'
import { planCodexOwnedEntrySurface } from './owned-entry.ts'

function localServer(
  overrides: Partial<
    Extract<McpConfig['servers'][string], { type: 'local' }>
  > = {},
): McpConfig['servers'][string] {
  return {
    enabled: true,
    type: 'local',
    command: 'run',
    args: [],
    ...overrides,
  }
}

test('emits one grouped operation with an upsert per declared server', () => {
  const mcp: McpConfig = {
    servers: { linear: localServer(), gh: localServer({ command: 'gh' }) },
  }
  const plan = planCodexOwnedEntrySurface(mcp, {}, true)

  expect(plan.operation).not.toBeNull()
  expect(plan.operation?.ledgerId).toBe('mcp-entries:codex')
  expect(plan.operation?.rootRelativePath).toBe('.codex/config.toml')
  const names = plan.operation?.desiredEntries.map((entry) => entry.name).sort()
  expect(names).toEqual(['gh', 'linear'])
  expect(
    plan.operation?.desiredEntries.every((entry) => entry.removed === false),
  ).toBe(true)
})

test('emits a removal for a previously-claimed server the config dropped', () => {
  const mcp: McpConfig = { servers: { linear: localServer() } }
  const lock = {
    artifacts: [
      {
        id: 'mcp-entries:codex',
        path: '.codex/config.toml',
        kind: 'owned-entries',
        entries: { linear: 'h1', staleServer: 'h2' },
      },
    ],
  }
  const plan = planCodexOwnedEntrySurface(mcp, lock, true)

  const removals = plan.operation?.desiredEntries.filter((e) => e.removed)
  expect(removals).toHaveLength(1)
  expect(removals?.[0]?.name).toBe('staleServer')
  // The previous hashes flow through for the touch-time proof.
  expect(plan.operation?.previousHashes).toEqual({
    linear: 'h1',
    staleServer: 'h2',
  })
})

test('no servers and no prior claim yields a null operation (nothing to do)', () => {
  const plan = planCodexOwnedEntrySurface({ servers: {} }, {}, true)
  expect(plan.operation).toBeNull()
})

test('no servers but a prior claim emits removals to splice out the stale entries', () => {
  const lock = {
    artifacts: [
      {
        id: 'mcp-entries:codex',
        path: '.codex/config.toml',
        kind: 'owned-entries',
        entries: { linear: 'h1' },
      },
    ],
  }
  const plan = planCodexOwnedEntrySurface({ servers: {} }, lock, true)
  expect(plan.operation?.desiredEntries).toEqual([
    { name: 'linear', removed: true },
  ])
})

test('a whole-file mcp:codex record no longer suppresses emission (migration runs pre-plan)', () => {
  // The planner reads an ALREADY-MIGRATED lock, so a raw whole-file `mcp:codex`
  // record carries no per-entry claim it recognizes: it emits normally, treating
  // the surface as having no prior owned entries. The pre-plan migration
  // (owned-entry-migration.ts) is what converts the whole-file record.
  const lock = {
    artifacts: [
      {
        id: 'mcp:codex',
        path: '.codex/config.toml',
        kind: 'file',
        contentHash: 'whole-file-hash',
      },
    ],
  }
  const plan = planCodexOwnedEntrySurface(
    { servers: { linear: localServer() } },
    lock,
    true,
  )
  expect(plan.operation).not.toBeNull()
  expect(plan.operation?.previousHashes).toEqual({})
  expect(plan.operation?.desiredEntries).toEqual([
    { name: 'linear', removed: false, value: expect.anything() },
  ])
})

test('a DISABLED surface upserts nothing and removes every previously-claimed entry', () => {
  // Codex is disabled but the lock still claims `linear` and `gh`. The planner
  // must emit an operation that upserts NOTHING and removes both, so their
  // `[mcp_servers.*]` tables are spliced out rather than orphaned in the file.
  const lock = {
    artifacts: [
      {
        id: 'mcp-entries:codex',
        path: '.codex/config.toml',
        kind: 'owned-entries',
        entries: { linear: 'h1', gh: 'h2' },
      },
    ],
  }
  const plan = planCodexOwnedEntrySurface(
    { servers: { linear: localServer(), gh: localServer({ command: 'gh' }) } },
    lock,
    false,
  )

  expect(plan.operation).not.toBeNull()
  expect(plan.operation?.desiredEntries.every((e) => e.removed)).toBe(true)
  expect(plan.operation?.desiredEntries.map((e) => e.name).sort()).toEqual([
    'gh',
    'linear',
  ])
})

test('a disabled surface with no prior claim is a no-op (nothing to remove)', () => {
  const plan = planCodexOwnedEntrySurface(
    { servers: { linear: localServer() } },
    {},
    false,
  )
  expect(plan.operation).toBeNull()
})
