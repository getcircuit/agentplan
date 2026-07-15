import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { migrateOwnedEntryLock } from './owned-entry-migration.ts'
import { createJsoncOwnedEntryStrategy } from '../artifacts/jsonc-strategy.ts'
import { getMcpSurface } from '../agents/index.ts'
import { hashCanonicalValue } from '../artifacts/canonical-value.ts'
import { parseOwnedArtifacts } from '../artifacts/ledger.ts'
import { validateMcpConfig } from './validator.ts'
import { hashText } from '../validation.ts'
import type { McpConfig } from './validator.ts'
import type { OwnedEntryMcpTarget } from './owned-entry-targets.ts'

const mapOpencodeServerEntry = getMcpSurface('opencode').mapServer

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-migration-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

function config(mcp: Record<string, unknown>): McpConfig {
  const result = validateMcpConfig(mcp)
  if (!result.ok) throw new Error('fixture config failed to validate')
  return result.value
}

/** Writes an opencode.json with the given root value and returns its text. */
function writeOpencode(root: unknown): string {
  const text = `${JSON.stringify(root, null, 2)}\n`
  fs.writeFileSync(path.join(rootDir, 'opencode.json'), text)
  return text
}

/** The migrated `mcp-entries:opencode` record from the migration result, if any. */
function opencodeRecord(lock: unknown) {
  return parseOwnedArtifacts((lock as { artifacts?: unknown }).artifacts).find(
    (entry) => entry.id === 'mcp-entries:opencode',
  )
}

/** A lock whose only artifact is a whole-file opencode claim at the given hash. */
function wholeFileLock(contentHash: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp:opencode',
        path: 'opencode.json',
        kind: 'file',
        contentHash,
      },
    ],
  }
}

test('Case A: an agentplan-authored file adopts every entry at the hash the planner will recompute', () => {
  const mcp = config({ linear: { url: 'https://x' } })
  const entryValue = mapOpencodeServerEntry(mcp.servers.linear, 'linear')
  const text = writeOpencode({ mcp: { linear: entryValue } })

  // The whole-file record hash MATCHES the file: Case A.
  const migration = migrateOwnedEntryLock(
    wholeFileLock(hashText(text)),
    mcp,
    rootDir,
  )

  const record = opencodeRecord(migration.lock)
  expect(record?.kind).toBe('owned-entries')
  if (record?.kind === 'owned-entries') {
    // Adopted at exactly the hash the planner recomputes from mapOpencodeServerEntry.
    expect(record.entries.linear).toBe(hashCanonicalValue(entryValue))
  }
  // The whole-file record is dropped and no deferral diagnostic is raised.
  expect(
    parseOwnedArtifacts(
      (migration.lock as { artifacts: unknown }).artifacts,
    ).some((e) => e.id === 'mcp:opencode'),
  ).toBe(false)
  expect(migration.diagnostics).toEqual([])
  expect(migration.carryForward).toEqual([])
})

test('Case A over drift-authorship still adopts a server the config no longer declares (rename-leak seed)', () => {
  const mcp = config({ new: { url: 'https://new' } })
  // The file agentplan authored still holds the OLD server.
  const oldValue = mapOpencodeServerEntry(
    config({ old: { url: 'https://old' } }).servers.old,
    'old',
  )
  const text = writeOpencode({ mcp: { old: oldValue } })

  const migration = migrateOwnedEntryLock(
    wholeFileLock(hashText(text)),
    mcp,
    rootDir,
  )

  const record = opencodeRecord(migration.lock)
  // `old` is adopted so the planner's removal derivation can splice it out.
  if (record?.kind === 'owned-entries') {
    expect(Object.keys(record.entries)).toEqual(['old'])
  }
})

test('Case A derives an unseen adapter container key instead of consulting a provider list', () => {
  const artifactPath = 'synthetic.json'
  const text = `${JSON.stringify({ tools: { old: { command: 'old-tool' } } }, null, 2)}\n`
  fs.writeFileSync(path.join(rootDir, artifactPath), text)

  const surface: OwnedEntryMcpTarget = {
    surfaceId: 'synthetic',
    targetId: 'pi',
    artifactPath,
    mcpContainerKey: 'tools',
    createStrategy: () =>
      createJsoncOwnedEntryStrategy({ containerPath: ['tools'] }),
    mapServer: (server) => ({ enabled: server.enabled }),
  }
  const lock = {
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp:synthetic',
        path: artifactPath,
        kind: 'file',
        contentHash: hashText(text),
      },
    ],
  }

  const migration = migrateOwnedEntryLock(
    lock,
    config({ new: { url: 'https://new' } }),
    rootDir,
    [surface],
  )
  const artifacts = parseOwnedArtifacts(
    (migration.lock as { artifacts?: unknown }).artifacts,
  )
  const record = artifacts.find((entry) => entry.id === 'mcp-entries:synthetic')

  expect(record?.kind).toBe('owned-entries')
  if (record?.kind === 'owned-entries') {
    expect(Object.keys(record.entries)).toEqual(['old'])
  }
  expect(artifacts.some((entry) => entry.id === 'mcp:synthetic')).toBe(false)
})

test('Case B: a drifted file adopts only entries matching what the surface would generate', () => {
  const mcp = config({ linear: { url: 'https://x' } })
  const managed = mapOpencodeServerEntry(mcp.servers.linear, 'linear')
  // The file no longer matches the recorded whole-file hash, and holds a matching
  // `linear`, a user-added `mine`, and a `linear`-shaped-but-different entry is absent.
  writeOpencode({
    theme: 'dark',
    mcp: { linear: managed, mine: { type: 'local', command: 'my-tool' } },
  })

  const migration = migrateOwnedEntryLock(
    wholeFileLock('a-stale-hash-that-does-not-match'),
    mcp,
    rootDir,
  )

  const record = opencodeRecord(migration.lock)
  if (record?.kind === 'owned-entries') {
    // Only `linear` is adopted; the user-added `mine` stays user-owned.
    expect(Object.keys(record.entries)).toEqual(['linear'])
  }
})

test('Case B with nothing recognizable: no record, whole-file claim still dropped', () => {
  const mcp = config({ linear: { url: 'https://x' } })
  // The file holds only a user-edited `linear` (different value) — nothing matches.
  writeOpencode({
    mcp: { linear: { type: 'remote', url: 'https://user-edited' } },
  })

  const migration = migrateOwnedEntryLock(
    wholeFileLock('stale-hash'),
    mcp,
    rootDir,
  )

  expect(opencodeRecord(migration.lock)).toBeUndefined()
  // The stale whole-file claim is gone: the file is plainly the user's now.
  expect(
    parseOwnedArtifacts(
      (migration.lock as { artifacts: unknown }).artifacts,
    ).some((e) => e.id === 'mcp:opencode'),
  ).toBe(false)
})

test('Case C: an unparseable file defers migration, keeps the whole-file claim, and carries it forward', () => {
  const mcp = config({ linear: { url: 'https://x' } })
  fs.writeFileSync(path.join(rootDir, 'opencode.json'), '{ not valid json ]')

  const migration = migrateOwnedEntryLock(
    wholeFileLock('any-hash'),
    mcp,
    rootDir,
  )

  // No per-entry record; the whole-file claim survives in the lock AND is carried
  // forward so the rebuilt lock keeps it.
  expect(opencodeRecord(migration.lock)).toBeUndefined()
  expect(
    parseOwnedArtifacts(
      (migration.lock as { artifacts: unknown }).artifacts,
    ).some((e) => e.id === 'mcp:opencode'),
  ).toBe(true)
  expect(migration.carryForward).toEqual([
    {
      id: 'mcp:opencode',
      path: 'opencode.json',
      kind: 'file',
      contentHash: 'any-hash',
    },
  ])
  expect(
    migration.diagnostics.some(
      (d) => d.code === 'mcp-owned-entry-migration-deferred',
    ),
  ).toBe(true)
})

test('a missing file drops the whole-file claim without recreating anything', () => {
  const mcp = config({ linear: { url: 'https://x' } })
  // No opencode.json on disk.
  const migration = migrateOwnedEntryLock(
    wholeFileLock('any-hash'),
    mcp,
    rootDir,
  )

  expect(opencodeRecord(migration.lock)).toBeUndefined()
  expect(
    parseOwnedArtifacts(
      (migration.lock as { artifacts: unknown }).artifacts,
    ).some((e) => e.id === 'mcp:opencode'),
  ).toBe(false)
  expect(fs.existsSync(path.join(rootDir, 'opencode.json'))).toBe(false)
})

test('no whole-file claim leaves the lock untouched', () => {
  const mcp = config({ linear: { url: 'https://x' } })
  const lock = { schemaVersion: 1, artifacts: [] }
  const migration = migrateOwnedEntryLock(lock, mcp, rootDir)
  expect(migration.lock).toBe(lock)
  expect(migration.carryForward).toEqual([])
  expect(migration.diagnostics).toEqual([])
})
