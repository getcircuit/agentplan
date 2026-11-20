import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { applyGenerateOutputs } from '../src/apply.ts'
import { cleanWorkspace } from '../src/clean.ts'
import { buildDoctorReport } from '../src/doctor.ts'
import { createJsoncOwnedEntryStrategy } from '../src/artifacts/jsonc-strategy.ts'
import { hashCanonicalValue } from '../src/artifacts/canonical-value.ts'
import type { GenerateResult } from '../src/generate.ts'
import type { Lock } from '../src/lock.ts'
import type { SurfacePlan } from '../src/artifacts/surface-plan.ts'
import type { OwnedEntryOperation } from '../src/artifacts/owned-entry.ts'

/**
 * The ADR-04 matrix rows for JSONC targets (opencode/Gemini), now REACHABLE with
 * the real JSONC strategy through real files on disk. These drive the production
 * strategy and the production owned-entry resolver (the one clean/doctor default
 * to), never an injected test double, so they prove the shipped mechanics:
 *
 * - a user file with settings + comments keeps both through an entry upsert;
 * - a harness-style whole-file re-serialization (reordered keys, stripped
 *   comments) does NOT divorce the managed entry (semantic proof);
 * - a crash between file write and lock write orphans the entry (declined on
 *   rerun: squatter protection over crash recovery, never re-adopted);
 * - clean, with the DEFAULT production resolver, splices managed entries out of a
 *   real opencode.json while preserving the user's content and never deleting the
 *   file.
 *
 * The opencode surface is used throughout: container key `mcp`, `$schema` at
 * birth. Its production strategy is instantiated the same way the resolver does.
 */
const OPENCODE_SCHEMA = 'https://opencode.ai/config.json'

const opencode = createJsoncOwnedEntryStrategy({
  containerPath: ['mcp'],
  birth: { schema: OPENCODE_SCHEMA },
})

/**
 * Narrows the strategy's opaque parsed document to a record so tests can read
 * its top-level keys. `parse` returns `unknown` at the type boundary; here it is
 * always an object.
 */
function asRecord(doc: unknown): Record<string, unknown> {
  if (doc !== null && typeof doc === 'object') {
    return doc as Record<string, unknown>
  }
  throw new Error('expected a parsed object document')
}

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-jsonc-int-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

const configPath = () => path.join(rootDir, 'agentplan.jsonc')

function writeConfig(): void {
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify({ sources: { instructions: [] } }, null, 2)}\n`,
  )
}

const opencodePath = () => path.join(rootDir, 'opencode.json')

/** A GenerateResult carrying exactly one owned-entry operation on the opencode file. */
function generateResultWith(operation: OwnedEntryOperation): GenerateResult {
  const lock: Lock = {
    schemaVersion: 1,
    instructions: { sources: [] },
    harnesses: {},
    artifacts: [],
  }

  const surfacePlans: SurfacePlan[] = [
    {
      surfaceId: 'mcp',
      operations: {
        ensureDirs: [],
        writes: [],
        removals: [],
        linkWrites: [],
        linkRemovals: [],
      },
      ledger: [],
      diagnostics: [],
      ownedEntryOperations: [operation],
    },
  ]

  return {
    dryRun: false,
    diagnostics: [],
    instructionOwnership: { prior: [], desired: [] },
    lock,
    schema: null,
    harnesses: {},
    surfacePlans,
    mcp: { servers: {} },
    orphanedMcpArtifacts: [],
    configCreated: false,
    defaultConfigContent: null,
    detectedTargets: new Set(),
    disabledTargets: new Set(),
    enabledTargets: new Set(),
  }
}

function readLock(): Lock {
  return JSON.parse(
    fs.readFileSync(path.join(rootDir, 'agentplan.lock.json'), 'utf8'),
  ) as Lock
}

function upsert(
  name: string,
  value: unknown,
): OwnedEntryOperation['desiredEntries'][number] {
  return { name, removed: false, value }
}

test('a user file with settings + comments keeps both through an entry upsert', () => {
  writeConfig()
  const original = `{
  // my opencode config
  "theme": "tokyonight",
  "permission": { "edit": "ask" },
  "mcp": {
    "linear": { "type": "remote", "url": "https://old" }
  }
}
`
  fs.writeFileSync(opencodePath(), original)

  applyGenerateOutputs({
    configPath: configPath(),
    result: generateResultWith({
      ledgerId: 'mcp-entries:opencode',
      rootRelativePath: 'opencode.json',
      desiredEntries: [
        upsert('linear', { type: 'remote', url: 'https://new' }),
      ],
      previousHashes: {
        linear: hashCanonicalValue({ type: 'remote', url: 'https://old' }),
      },
      strategy: opencode,
    }),
    skillOutputs: null,
  })

  const onDisk = fs.readFileSync(opencodePath(), 'utf8')
  // The user's comment and settings survive; only the managed entry moved.
  expect(onDisk).toContain('// my opencode config')
  const doc = opencode.parse(onDisk)
  expect(asRecord(doc).theme).toBe('tokyonight')
  expect(asRecord(doc).permission).toEqual({ edit: 'ask' })
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({
    type: 'remote',
    url: 'https://new',
  })

  // The lock claims the managed entry by its canonical hash.
  const record = readLock().artifacts.find(
    (entry) => entry.kind === 'owned-entries',
  )
  expect(record).toMatchObject({
    id: 'mcp-entries:opencode',
    path: 'opencode.json',
    entries: {
      linear: hashCanonicalValue({ type: 'remote', url: 'https://new' }),
    },
  })
})

test('a harness re-serialization (reordered keys, stripped comments) does NOT divorce the managed entry', () => {
  writeConfig()

  // First generate owns the entry and records the lock. agentplan legitimately
  // owns `linear` here: the on-disk value hashes to the previous hash, so the
  // proof passes (provenance), not the removed adopt-by-value-equality path.
  fs.writeFileSync(
    opencodePath(),
    `{
  "theme": "dark",
  "mcp": { "linear": { "type": "remote", "url": "https://x" } }
}
`,
  )
  applyGenerateOutputs({
    configPath: configPath(),
    result: generateResultWith({
      ledgerId: 'mcp-entries:opencode',
      rootRelativePath: 'opencode.json',
      desiredEntries: [upsert('linear', { type: 'remote', url: 'https://x' })],
      previousHashes: {
        linear: hashCanonicalValue({ type: 'remote', url: 'https://x' }),
      },
      strategy: opencode,
    }),
    skillOutputs: null,
  })

  // A harness (e.g. `opencode` itself) rewrites the whole file: keys reordered
  // inside the managed entry, comments gone, indentation different. Values equal.
  fs.writeFileSync(
    opencodePath(),
    '{"mcp":{"linear":{"url":"https://x","type":"remote"}},"theme":"dark"}\n',
  )

  // doctor uses the DEFAULT production resolver — no strategy injected here.
  const report = buildDoctorReport(configPath(), [])
  const linearRow = report.ownedEntries.find((row) =>
    row.path.endsWith('linear'),
  )
  // Semantic proof: the entry is still `managed`, not `drifted`, despite the
  // byte-level rewrite. A byte proof would have divorced it here.
  expect(linearRow?.state).toBe('managed')
})

test('crash between file write and lock write orphans the entry (declined on rerun, never clobbered)', () => {
  writeConfig()

  // Simulate the crash: the entry is on disk (key-reordered vs desired) but the
  // lock has NO record for it. On rerun the entry is indistinguishable from a
  // user-authored squatter that coincidentally equals the desired value — no
  // provenance. Provenance-first ownership DECLINES it, the accepted design-05
  // squatter-protection-over-crash-recovery tradeoff: the entry is orphaned (left
  // on disk, unclaimed), never re-adopted by value-equality.
  fs.writeFileSync(
    opencodePath(),
    `{
  "mcp": { "linear": { "url": "https://x", "type": "remote" } }
}
`,
  )
  const survived = fs.readFileSync(opencodePath(), 'utf8')
  const mtimeBefore = fs.statSync(opencodePath()).mtimeMs

  const result = applyGenerateOutputs({
    configPath: configPath(),
    result: generateResultWith({
      ledgerId: 'mcp-entries:opencode',
      rootRelativePath: 'opencode.json',
      desiredEntries: [upsert('linear', { type: 'remote', url: 'https://x' })],
      previousHashes: {},
      strategy: opencode,
    }),
    skillOutputs: null,
  })

  expect(result.ownedEntryOutcomes[0].entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  // The file was not rewritten (mtime preserved) and the orphan is preserved.
  expect(fs.statSync(opencodePath()).mtimeMs).toBe(mtimeBefore)
  expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(survived)
  // Nothing is claimed: the outcome-aware lock records no entry for the orphan.
  const record = readLock().artifacts.find(
    (entry) => entry.kind === 'owned-entries',
  )
  expect(record?.kind === 'owned-entries' && 'linear' in record.entries).toBe(
    false,
  )
})

test('clean, with the default production resolver, splices managed entries out of a real opencode.json and preserves user content', () => {
  writeConfig()

  // A real opencode.json with the user's own settings, a cohabiting user server,
  // and a managed server.
  const original = `{
  "$schema": "${OPENCODE_SCHEMA}",
  "theme": "dark",
  "mcp": {
    "linear": { "type": "remote", "url": "https://x" },
    "userAdded": { "type": "remote", "url": "https://user" }
  }
}
`
  fs.writeFileSync(opencodePath(), original)

  // Write the lock as generate would have: one owned-entry record claiming only
  // the managed `linear` entry by its canonical hash.
  const lock: Lock = {
    schemaVersion: 1,
    instructions: { sources: [] },
    harnesses: {},
    artifacts: [
      {
        id: 'mcp-entries:opencode',
        path: 'opencode.json',
        kind: 'owned-entries',
        entries: {
          linear: hashCanonicalValue({ type: 'remote', url: 'https://x' }),
        },
      },
    ],
  }
  fs.writeFileSync(
    path.join(rootDir, 'agentplan.lock.json'),
    `${JSON.stringify(lock, null, 2)}\n`,
  )

  // No resolver injected: clean uses the production default (opencode -> JSONC).
  const result = cleanWorkspace({ configPath: configPath() })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.ownedEntries).toHaveLength(1)
  expect(result.ownedEntries[0].unresolvedStrategy).toBe(false)
  expect(result.ownedEntries[0].entries).toMatchObject([
    { name: 'linear', result: 'applied' },
  ])

  // The file is NOT deleted; the user's content and cohabiting server survive.
  expect(fs.existsSync(opencodePath())).toBe(true)
  const doc = opencode.parse(fs.readFileSync(opencodePath(), 'utf8'))
  expect(asRecord(doc).theme).toBe('dark')
  expect(asRecord(doc).$schema).toBe(OPENCODE_SCHEMA)
  expect(opencode.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(opencode.extractEntryValue(doc, 'userAdded')).toEqual({
    type: 'remote',
    url: 'https://user',
  })
})

test('clean preserves a drifted managed entry (user edited it) and retains the lock', () => {
  writeConfig()

  fs.writeFileSync(
    opencodePath(),
    `{
  "mcp": {
    "linear": { "type": "remote", "url": "https://USER-EDITED" }
  }
}
`,
  )
  const lock: Lock = {
    schemaVersion: 1,
    instructions: { sources: [] },
    harnesses: {},
    artifacts: [
      {
        id: 'mcp-entries:opencode',
        path: 'opencode.json',
        kind: 'owned-entries',
        entries: {
          linear: hashCanonicalValue({ type: 'remote', url: 'https://x' }),
        },
      },
    ],
  }
  fs.writeFileSync(
    path.join(rootDir, 'agentplan.lock.json'),
    `${JSON.stringify(lock, null, 2)}\n`,
  )

  const result = cleanWorkspace({ configPath: configPath() })
  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  // Drifted entry declines its proof (stays the user's) and the lock is retained
  // so the claim survives. `declined` is the executor vocabulary the clean report
  // carries; it counts as a preserved survivor for the lock-retention decision.
  expect(result.ownedEntries[0].entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(path.join(rootDir, 'agentplan.lock.json'))).toBe(true)
  // The user's edited entry is exactly as found.
  const doc = opencode.parse(fs.readFileSync(opencodePath(), 'utf8'))
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({
    type: 'remote',
    url: 'https://USER-EDITED',
  })
})
