import { expect, test } from 'vitest'

import { parseOwnedArtifacts } from '../../artifacts/ledger.ts'
import { buildOwnedEntryMcpPlan } from '../../mcp/owned-entry-planner.ts'
import type { McpConfig } from '../../mcp/validator.ts'
import type { HarnessId } from '../contract.ts'

function planCodex(
  mcp: McpConfig,
  lock: { artifacts?: unknown[] },
  enabled: boolean,
) {
  const plan = buildOwnedEntryMcpPlan({
    atHome: false,
    mcp,
    previousArtifacts: parseOwnedArtifacts(lock?.artifacts),
    harnesses: { codex: enabled ? 'enabled' : 'disabled' },
    detectedHarnesses: new Set<HarnessId>(['codex']),
  })

  return plan.operations.find(
    (operation) => operation.rootRelativePath === '.codex/config.toml',
  )
}

test('Codex maps servers through the shared owned-entry planner', () => {
  const operation = planCodex(
    {
      servers: {
        linear: {
          enabled: true,
          type: 'local',
          command: 'run',
          args: ['linear'],
        },
        archived: { enabled: false },
      },
    },
    {},
    true,
  )

  expect(operation?.ledgerId).toBe('mcp-entries:codex')
  expect(operation?.rootRelativePath).toBe('.codex/config.toml')
  expect(operation?.strategy.containerPath).toEqual(['mcp_servers'])
  expect(operation?.desiredEntries).toEqual([
    { name: 'archived', removed: false, value: { enabled: false } },
    {
      name: 'linear',
      removed: false,
      value: {
        command: 'run',
        args: ['linear'],
        enabled: true,
      },
    },
  ])
})

test('Codex removes a previously owned server that is no longer declared', () => {
  const operation = planCodex(
    { servers: {} },
    {
      artifacts: [
        {
          id: 'mcp-entries:codex',
          path: '.codex/config.toml',
          kind: 'owned-entries',
          entries: { stale: 'hash' },
        },
      ],
    },
    true,
  )

  expect(operation?.desiredEntries).toEqual([{ name: 'stale', removed: true }])
})

test('disabling Codex removes its previously owned entries', () => {
  const operation = planCodex(
    {
      servers: {
        linear: {
          enabled: true,
          type: 'local',
          command: 'run',
          args: [],
        },
      },
    },
    {
      artifacts: [
        {
          id: 'mcp-entries:codex',
          path: '.codex/config.toml',
          kind: 'owned-entries',
          entries: { linear: 'hash' },
        },
      ],
    },
    false,
  )

  expect(operation?.desiredEntries).toEqual([{ name: 'linear', removed: true }])
})
