import { expect, test } from 'vitest'

import type { HarnessId } from '../agents/contract.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { buildSettingsPlan } from './settings-plan.ts'
import type { ResolvedSetting } from './settings-resolve.ts'

function setting(
  to: string,
  key: string,
  value: unknown,
  format: 'json' | 'toml' = 'json',
): ResolvedSetting {
  return { to, key, value, format, from: `base/${key}.json` }
}

function priorRecord(
  surfaceId: string,
  path: string,
  entries: Record<string, string>,
): OwnedArtifact {
  return {
    id: `settings-entries:${surfaceId}`,
    path,
    kind: 'owned-entries',
    entries,
  }
}

const ALL_ENABLED = new Set<HarnessId>([
  'opencode',
  'codex',
  'claude-code',
  'gemini',
  'copilot',
])

test('groups bindings per target into one operation with sorted upserts', () => {
  const { operations, diagnostics } = buildSettingsPlan({
    effective: [
      setting('opencode.json', 'theme', 'dark'),
      setting('opencode.json', 'model', 'gpt-5'),
    ],
    enabledHarnesses: ALL_ENABLED,
    previousArtifacts: [],
  })

  expect(diagnostics).toHaveLength(0)
  expect(operations).toHaveLength(1)
  const op = operations[0]
  expect(op.ledgerId).toBe('settings-entries:opencode')
  expect(op.rootRelativePath).toBe('opencode.json')
  expect(op.strategy.containerPath).toEqual([])
  // Sorted by key for a deterministic operation.
  expect(op.desiredEntries).toEqual([
    { name: 'model', removed: false, value: 'gpt-5' },
    { name: 'theme', removed: false, value: 'dark' },
  ])
})

test('a disabled target removes every previously-owned key (uniform disable lifecycle)', () => {
  // A disabled target's owned keys are REMOVED, the same
  // disable lifecycle MCP and harness files honor. So it emits an all-removal
  // operation against its prior claim (upserting nothing), dropping ownership. The
  // executor proof-checks each removal at apply, so a user-edited key is preserved
  // there; here the plan just schedules the removal. Any current binding for a
  // disabled target is ignored — nothing is upserted while off.
  const prior = priorRecord('opencode', 'opencode.json', { theme: 'h' })
  const { operations } = buildSettingsPlan({
    effective: [setting('opencode.json', 'theme', 'dark')],
    enabledHarnesses: new Set<HarnessId>(),
    previousArtifacts: [prior],
  })

  expect(operations).toHaveLength(1)
  expect(operations[0].ledgerId).toBe('settings-entries:opencode')
  expect(operations[0].rootRelativePath).toBe('opencode.json')
  // The previously-owned key is a removal; nothing is upserted while disabled.
  expect(operations[0].desiredEntries).toEqual([
    { name: 'theme', removed: true },
  ])
  // The prior hashes ride the operation for the touch-time removal proof.
  expect(operations[0].previousHashes).toEqual({ theme: 'h' })
})

test('a disabled target with no prior claim emits no operation', () => {
  // Nothing was ever owned, so there is nothing to remove: a disabled target
  // without a prior record contributes no operation (no empty write is born).
  const { operations } = buildSettingsPlan({
    effective: [setting('opencode.json', 'theme', 'dark')],
    enabledHarnesses: new Set<HarnessId>(),
    previousArtifacts: [],
  })

  expect(operations).toEqual([])
})

test('a key dropped from config becomes a removal against the prior claim', () => {
  const { operations } = buildSettingsPlan({
    effective: [setting('opencode.json', 'theme', 'dark')],
    enabledHarnesses: ALL_ENABLED,
    previousArtifacts: [
      priorRecord('opencode', 'opencode.json', { theme: 'h', model: 'h2' }),
    ],
  })

  expect(operations).toHaveLength(1)
  expect(operations[0].desiredEntries).toEqual([
    { name: 'theme', removed: false, value: 'dark' },
    { name: 'model', removed: true },
  ])
})

test('a prior claim with no current bindings splices its keys out', () => {
  const { operations } = buildSettingsPlan({
    effective: [],
    enabledHarnesses: ALL_ENABLED,
    previousArtifacts: [
      priorRecord('opencode', 'opencode.json', { theme: 'h' }),
    ],
  })

  expect(operations).toHaveLength(1)
  expect(operations[0].desiredEntries).toEqual([
    { name: 'theme', removed: true },
  ])
})

test('no bindings and no prior claim yields no operation', () => {
  const { operations, diagnostics } = buildSettingsPlan({
    effective: [],
    enabledHarnesses: ALL_ENABLED,
    previousArtifacts: [],
  })

  expect(operations).toHaveLength(0)
  expect(diagnostics).toHaveLength(0)
})

test('two spellings of one target file are a hard collision, no operation built', () => {
  const { operations, diagnostics } = buildSettingsPlan({
    effective: [
      setting('opencode.json', 'theme', 'dark'),
      setting('./opencode.json', 'model', 'gpt-5'),
    ],
    enabledHarnesses: ALL_ENABLED,
    previousArtifacts: [],
  })

  expect(operations).toHaveLength(0)
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0].code).toBe('settings-target-collision')
  expect(diagnostics[0].severity).toBe('error')
})

test('the TOML target gets a TOML root strategy', () => {
  const { operations } = buildSettingsPlan({
    effective: [setting('.codex/config.toml', 'model', 'gpt-5', 'toml')],
    enabledHarnesses: ALL_ENABLED,
    previousArtifacts: [],
  })

  expect(operations).toHaveLength(1)
  expect(operations[0].rootRelativePath).toBe('.codex/config.toml')
  // The TOML strategy round-trips a `[table]`; the JSONC one would not parse it.
  expect(operations[0].strategy.parse('[a]\nb = 1\n')).toBeDefined()
})

test('previousHashes carry into the operation for the touch-time proof', () => {
  const { operations } = buildSettingsPlan({
    effective: [setting('opencode.json', 'theme', 'dark')],
    enabledHarnesses: ALL_ENABLED,
    previousArtifacts: [
      priorRecord('opencode', 'opencode.json', { theme: 'prior-hash' }),
    ],
  })

  expect(operations[0].previousHashes).toEqual({ theme: 'prior-hash' })
})
