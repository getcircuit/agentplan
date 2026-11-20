import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { applyGenerateOutputs } from '../src/apply.ts'
import { cleanWorkspace } from '../src/clean.ts'
import { buildDoctorReport, doctor } from '../src/doctor.ts'
import type { GenerateResult } from '../src/generate.ts'
import { list } from '../src/list.ts'
import type { Lock } from '../src/lock.ts'
import type { SurfacePlan } from '../src/artifacts/surface-plan.ts'
import type {
  OwnedEntryFormatStrategy,
  OwnedEntryOperation,
} from '../src/artifacts/owned-entry.ts'
import { hashText } from '../src/validation.ts'

/**
 * End-to-end coverage for the owned-entry pipeline plumbing: a surface plan
 * carrying grouped owned-entry operations flows through apply, the lock is built
 * outcome-aware (only applied/unchanged entries claimed), clean splices the
 * managed entries out while preserving the user's file, and doctor/list report
 * per-entry state. No production surface emits owned-entry operations, so these
 * drive the pipeline through an injected plain-JSON strategy on real files.
 */

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep)
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortDeep((value as Record<string, unknown>)[key])
    }
    return sorted
  }
  return value
}

function serversOf(doc: unknown): Record<string, unknown> {
  if (doc !== null && typeof doc === 'object' && 'servers' in doc) {
    const servers = (doc as { servers: unknown }).servers
    if (servers !== null && typeof servers === 'object') {
      return servers as Record<string, unknown>
    }
  }
  return {}
}

const jsonStrategy: OwnedEntryFormatStrategy = {
  containerPath: ['servers'],
  parse(text) {
    if (text.trim() === '') return {}
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  },
  extractEntryValue(doc, name) {
    const servers = serversOf(doc)
    return name in servers ? servers[name] : undefined
  },
  applyEntries(text, upserts, removals) {
    const doc = (text.trim() === '' ? {} : JSON.parse(text)) as Record<
      string,
      unknown
    >
    const servers: Record<string, unknown> = { ...serversOf(doc) }
    for (const { name, value } of upserts) servers[name] = value
    for (const name of removals) delete servers[name]
    return `${JSON.stringify({ ...doc, servers }, null, 2)}\n`
  },
  birthDocument(upserts) {
    const servers: Record<string, unknown> = {}
    for (const { name, value } of upserts) servers[name] = value
    return `${JSON.stringify({ servers }, null, 2)}\n`
  },
  emptyDocument() {
    return {}
  },
  residueWithoutEntries(doc, names) {
    const base = (doc ?? {}) as Record<string, unknown>
    const servers: Record<string, unknown> = { ...serversOf(base) }
    for (const name of names) delete servers[name]
    return { ...base, servers }
  },
  hashCanonicalValue(value) {
    return hashText(JSON.stringify(sortDeep(value)))
  },
}

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-owned-pipeline-'))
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

function entryHash(value: unknown): string {
  return jsonStrategy.hashCanonicalValue(value)
}

/**
 * A minimal non-dry-run GenerateResult carrying one owned-entry surface plan.
 * Every whole-file surface is empty; only the owned-entry operations exercise
 * the new plumbing. The lock starts with no artifacts, so apply's outcome-aware
 * builder is the sole source of the owned-entry records that land.
 */
function generateResultWith(
  ownedEntryOperations: OwnedEntryOperation[],
): GenerateResult {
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
      ownedEntryOperations,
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

function ownedEntryRecords(lock: Lock) {
  return lock.artifacts.filter((entry) => entry.kind === 'owned-entries')
}

test('apply claims only proven entries in the lock; a touch-time-declined entry is never claimed', () => {
  writeConfig()

  // On disk at apply time: linear was edited by the user (drifts from the
  // recorded hash), github still matches — the TOCTOU the outcome-aware lock
  // must survive. The plan was built against the ORIGINAL linear.
  fs.writeFileSync(
    path.join(rootDir, 'opencode.json'),
    `${JSON.stringify(
      {
        theme: 'dark',
        servers: {
          linear: { url: 'user-edited-linear' },
          github: { url: 'old-gh' },
        },
      },
      null,
      2,
    )}\n`,
  )

  const operation: OwnedEntryOperation = {
    ledgerId: 'mcp-entries:opencode',
    rootRelativePath: 'opencode.json',
    desiredEntries: [
      { name: 'linear', removed: false, value: { url: 'new-linear' } },
      { name: 'github', removed: false, value: { url: 'new-gh' } },
    ],
    previousHashes: {
      linear: entryHash({ url: 'ORIGINAL-linear' }),
      github: entryHash({ url: 'old-gh' }),
    },
    strategy: jsonStrategy,
  }

  const result = applyGenerateOutputs({
    configPath: configPath(),
    result: generateResultWith([operation]),
    skillOutputs: null,
  })

  expect(result.ownedEntryOutcomes).toHaveLength(1)
  expect(result.ownedEntryOutcomes[0].entries).toMatchObject([
    { name: 'linear', result: 'declined' },
    { name: 'github', result: 'applied' },
  ])

  const records = ownedEntryRecords(readLock())
  expect(records).toHaveLength(1)
  // Only the proven sibling is claimed; the drifted entry stays the user's.
  expect(records[0]).toMatchObject({
    id: 'mcp-entries:opencode',
    path: 'opencode.json',
    kind: 'owned-entries',
    entries: { github: entryHash({ url: 'new-gh' }) },
  })
  expect(
    records[0].kind === 'owned-entries' && 'linear' in records[0].entries,
  ).toBe(false)

  // The file itself: the user's linear and theme survive, github updated.
  const onDisk = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'opencode.json'), 'utf8'),
  )
  expect(onDisk.theme).toBe('dark')
  expect(onDisk.servers.linear).toEqual({ url: 'user-edited-linear' })
  expect(onDisk.servers.github).toEqual({ url: 'new-gh' })
})

test('apply omits the whole owned-entry record when zero entries are claimable', () => {
  writeConfig()

  // Both entries drifted: nothing is claimable, so no record is written.
  fs.writeFileSync(
    path.join(rootDir, 'opencode.json'),
    `${JSON.stringify({ servers: { linear: { url: 'edited' } } }, null, 2)}\n`,
  )

  const operation: OwnedEntryOperation = {
    ledgerId: 'mcp-entries:opencode',
    rootRelativePath: 'opencode.json',
    desiredEntries: [
      { name: 'linear', removed: false, value: { url: 'new-linear' } },
    ],
    previousHashes: { linear: entryHash({ url: 'ORIGINAL' }) },
    strategy: jsonStrategy,
  }

  applyGenerateOutputs({
    configPath: configPath(),
    result: generateResultWith([operation]),
    skillOutputs: null,
  })

  expect(ownedEntryRecords(readLock())).toEqual([])
})

test('apply writes grouped sibling entries into a fresh file in one write', () => {
  writeConfig()

  const operation: OwnedEntryOperation = {
    ledgerId: 'mcp-entries:opencode',
    rootRelativePath: 'opencode.json',
    desiredEntries: [
      { name: 'linear', removed: false, value: { url: 'linear-url' } },
      { name: 'github', removed: false, value: { url: 'github-url' } },
    ],
    previousHashes: {},
    strategy: jsonStrategy,
  }

  applyGenerateOutputs({
    configPath: configPath(),
    result: generateResultWith([operation]),
    skillOutputs: null,
  })

  const born = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'opencode.json'), 'utf8'),
  )
  expect(born.servers).toEqual({
    linear: { url: 'linear-url' },
    github: { url: 'github-url' },
  })

  const records = ownedEntryRecords(readLock())
  expect(records[0]).toMatchObject({
    entries: {
      github: entryHash({ url: 'github-url' }),
      linear: entryHash({ url: 'linear-url' }),
    },
  })
})

test('a sibling surface writing files beside the owned-entry file still passes disjointness', () => {
  writeConfig()

  // The codex custom-agents surface writes .codex/agents/*.toml next to the
  // codex MCP surface's .codex/config.toml. Different paths, so no collision.
  const ownedOperation: OwnedEntryOperation = {
    ledgerId: 'mcp-entries:codex',
    rootRelativePath: '.codex/config.toml',
    desiredEntries: [
      { name: 'linear', removed: false, value: { url: 'linear-url' } },
    ],
    previousHashes: {},
    strategy: jsonStrategy,
  }

  const lock: Lock = {
    schemaVersion: 1,
    instructions: { sources: [] },
    harnesses: {},
    artifacts: [],
  }

  const result: GenerateResult = {
    ...generateResultWith([ownedOperation]),
    lock,
    surfacePlans: [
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
        ownedEntryOperations: [ownedOperation],
      },
      {
        surfaceId: 'customAgents',
        operations: {
          ensureDirs: [],
          writes: [
            {
              rootRelativePath: '.codex/agents/reviewer.toml',
              content: 'name = "reviewer"\n',
            },
          ],
          removals: [],
          linkWrites: [],
          linkRemovals: [],
        },
        ledger: [],
        diagnostics: [],
      },
    ],
  }

  // Must not throw the disjointness assertion: the paths are disjoint.
  expect(() =>
    applyGenerateOutputs({
      configPath: configPath(),
      result,
      skillOutputs: null,
    }),
  ).not.toThrow()

  expect(fs.existsSync(path.join(rootDir, '.codex/config.toml'))).toBe(true)
  expect(fs.existsSync(path.join(rootDir, '.codex/agents/reviewer.toml'))).toBe(
    true,
  )
})

/**
 * Runs a real generate-apply that lands one owned-entry record in the lock, so
 * the clean/doctor/list tests below operate on a genuine on-disk lock rather
 * than a hand-crafted one.
 */
/**
 * Seeds a workspace with one owned-entry record written through the plain-JSON
 * test strategy. `ledgerId` defaults to opencode; a test that exercises the
 * NO-strategy-resolvable path passes a FABRICATED id the production default
 * resolver does not know (`mcp-entries:nonexistent`), so the default resolves
 * nothing and the fail-closed behavior is what is under test. (codex is a real
 * registered TOML surface now, so it can no longer stand in for "unresolvable".)
 */
function seedOwnedEntryWorkspace(ledgerId = 'mcp-entries:opencode'): void {
  writeConfig()
  const operation: OwnedEntryOperation = {
    ledgerId,
    rootRelativePath: 'opencode.json',
    desiredEntries: [
      { name: 'linear', removed: false, value: { url: 'linear-url' } },
      { name: 'github', removed: false, value: { url: 'github-url' } },
    ],
    previousHashes: {},
    strategy: jsonStrategy,
  }
  applyGenerateOutputs({
    configPath: configPath(),
    result: generateResultWith([operation]),
    skillOutputs: null,
  })
}

test('clean removes managed entries in place, preserves user content, never deletes the file', () => {
  seedOwnedEntryWorkspace()

  // The user added their own server and a settings block; both must survive.
  const filePath = path.join(rootDir, 'opencode.json')
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  doc.theme = 'dark'
  doc.servers.userAdded = { url: 'user-url' }
  fs.writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`)

  const result = cleanWorkspace({
    configPath: configPath(),
    resolveOwnedEntryStrategy: () => jsonStrategy,
  })

  if (result.status !== 'cleaned') throw new Error('expected cleaned')

  // Reported as per-entry removals, never a file deletion.
  expect(result.ownedEntries).toHaveLength(1)
  expect(result.ownedEntries[0].path).toBe('opencode.json')
  expect(
    result.ownedEntries[0].entries.every((entry) => entry.result === 'applied'),
  ).toBe(true)
  expect(result.artifacts.some((row) => row.path === 'opencode.json')).toBe(
    false,
  )

  // The file survives; user content and the cohabiting server are untouched;
  // only agentplan's managed entries were spliced out.
  expect(fs.existsSync(filePath)).toBe(true)
  const after = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  expect(after.theme).toBe('dark')
  expect(after.servers).toEqual({ userAdded: { url: 'user-url' } })

  // Every managed entry gone and nothing else survived, so the lock may be
  // deleted (design-04: records and then the lock may go).
  expect(result.meta.state).toBe('deleted')
  expect(fs.existsSync(path.join(rootDir, 'agentplan.lock.json'))).toBe(false)
})

test('clean preserves a drifted managed entry and reports it, retaining the lock', () => {
  seedOwnedEntryWorkspace()

  // The user edited linear (drift); github is untouched and removable.
  const filePath = path.join(rootDir, 'opencode.json')
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  doc.servers.linear = { url: 'user-edited' }
  fs.writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`)

  const result = cleanWorkspace({
    configPath: configPath(),
    resolveOwnedEntryStrategy: () => jsonStrategy,
  })

  if (result.status !== 'cleaned') throw new Error('expected cleaned')

  const states = Object.fromEntries(
    result.ownedEntries[0].entries.map((entry) => [entry.name, entry.result]),
  )
  expect(states.linear).toBe('declined') // drifted, preserved
  expect(states.github).toBe('applied') // removed

  // A live claim survives (the drifted entry), so the lock is retained.
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(path.join(rootDir, 'agentplan.lock.json'))).toBe(true)

  // The user's edited linear is exactly as they left it.
  const after = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  expect(after.servers.linear).toEqual({ url: 'user-edited' })
})

test('a lock whose only records are owned-entry records survives clean while its claims are live', () => {
  // A record whose surface the production default resolver does not know, so
  // clean cannot splice the entries, fails closed, and MUST retain the lock
  // rather than delete it out from under live claims.
  seedOwnedEntryWorkspace('mcp-entries:nonexistent')

  const result = cleanWorkspace({ configPath: configPath() })

  if (result.status !== 'cleaned') throw new Error('expected cleaned')
  expect(result.ownedEntries[0].unresolvedStrategy).toBe(true)
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(path.join(rootDir, 'agentplan.lock.json'))).toBe(true)
})

test('clean dry-run parity: predicts the same entry removals without touching disk', () => {
  seedOwnedEntryWorkspace()

  const filePath = path.join(rootDir, 'opencode.json')
  const before = fs.readFileSync(filePath, 'utf8')

  const dry = cleanWorkspace({
    configPath: configPath(),
    dryRun: true,
    resolveOwnedEntryStrategy: () => jsonStrategy,
  })

  if (dry.status !== 'cleaned') throw new Error('expected cleaned')
  // The would-be removals match what a real clean does, and nothing changed.
  expect(
    dry.ownedEntries[0].entries.map((entry) => entry.result).sort(),
  ).toEqual(['applied', 'applied'])
  expect(fs.readFileSync(filePath, 'utf8')).toBe(before)
  expect(fs.existsSync(path.join(rootDir, 'agentplan.lock.json'))).toBe(true)
})

test('clean dry-run and real run report the same fates for an existing-but-unparseable file', () => {
  seedOwnedEntryWorkspace()

  // The file EXISTS but is invalid JSON. The executor fails closed and declines
  // the whole operation, so the dry run must predict declined too — never
  // 'missing', which would falsely promise entry removal and lock deletion.
  const filePath = path.join(rootDir, 'opencode.json')
  const corrupted = '{ this is not valid json ]'

  fs.writeFileSync(filePath, corrupted)

  const dry = cleanWorkspace({
    configPath: configPath(),
    dryRun: true,
    resolveOwnedEntryStrategy: () => jsonStrategy,
  })
  const real = cleanWorkspace({
    configPath: configPath(),
    resolveOwnedEntryStrategy: () => jsonStrategy,
  })

  if (dry.status !== 'cleaned') throw new Error('expected cleaned')
  if (real.status !== 'cleaned') throw new Error('expected cleaned')

  // Identical per-entry rows: every entry declined in both runs.
  expect(dry.ownedEntries).toEqual(real.ownedEntries)
  expect(
    real.ownedEntries[0].entries.every((entry) => entry.result === 'declined'),
  ).toBe(true)

  // Identical meta: both retain the lock (live claims survive the decline).
  expect(dry.meta).toEqual(real.meta)
  expect(real.meta.state).toBe('retained')
  expect(fs.existsSync(path.join(rootDir, 'agentplan.lock.json'))).toBe(true)

  // Neither run touched the unparseable file.
  expect(fs.readFileSync(filePath, 'utf8')).toBe(corrupted)
})

test('doctor distinguishes a missing strategy from an unreadable file', () => {
  // A record whose surface the production default resolver cannot read. The file
  // is healthy, so the verdict must be strategy-unresolvable, never "missing or
  // does not parse".
  seedOwnedEntryWorkspace('mcp-entries:nonexistent')

  const withoutResolver = doctor({ configPath: configPath() })

  expect(
    withoutResolver.diagnostics.some(
      (diagnostic) => diagnostic.code === 'owned-entry-strategy-unresolvable',
    ),
  ).toBe(true)
  expect(
    withoutResolver.diagnostics.some(
      (diagnostic) => diagnostic.code === 'owned-entry-unreadable',
    ),
  ).toBe(false)

  const unresolvedReport = buildDoctorReport(
    configPath(),
    withoutResolver.diagnostics,
  )

  expect(
    unresolvedReport.ownedEntries.every(
      (row) => row.state === 'strategy-unresolvable',
    ),
  ).toBe(true)

  // With the resolver but a corrupted file, the verdict flips to the disk
  // problem: file-unreadable, reported as "missing or does not parse".
  fs.writeFileSync(path.join(rootDir, 'opencode.json'), '{ nope ]')

  const withResolver = doctor({
    configPath: configPath(),
    resolveOwnedEntryStrategy: () => jsonStrategy,
  })

  expect(
    withResolver.diagnostics.some(
      (diagnostic) => diagnostic.code === 'owned-entry-unreadable',
    ),
  ).toBe(true)
  expect(
    withResolver.diagnostics.some(
      (diagnostic) => diagnostic.code === 'owned-entry-strategy-unresolvable',
    ),
  ).toBe(false)

  const unreadableReport = buildDoctorReport(
    configPath(),
    withResolver.diagnostics,
    () => jsonStrategy,
  )

  expect(
    unreadableReport.ownedEntries.every(
      (row) => row.state === 'file-unreadable',
    ),
  ).toBe(true)
})

test('doctor reports per-entry drift for a managed entry the user edited', () => {
  seedOwnedEntryWorkspace()

  const filePath = path.join(rootDir, 'opencode.json')
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  doc.servers.linear = { url: 'user-edited' }
  fs.writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`)

  const result = doctor({
    configPath: configPath(),
    resolveOwnedEntryStrategy: () => jsonStrategy,
  })

  const drift = result.diagnostics.find(
    (diagnostic) => diagnostic.code === 'owned-entry-drifted',
  )
  expect(drift).toBeDefined()
  expect(drift?.summary).toContain('opencode.json :: linear')

  // buildDoctorReport surfaces the per-entry rows for the --json payload.
  const report = buildDoctorReport(
    configPath(),
    result.diagnostics,
    () => jsonStrategy,
  )
  const rows = Object.fromEntries(
    report.ownedEntries.map((row) => [row.path, row.state]),
  )
  expect(rows['opencode.json :: linear']).toBe('drifted')
  expect(rows['opencode.json :: github']).toBe('managed')
})

test('list surfaces managed entries from the lock, sorted by file then name', () => {
  seedOwnedEntryWorkspace()

  const result = list({ configPath: configPath() })
  expect(result?.managedEntries).toEqual([
    { file: 'opencode.json', name: 'github' },
    { file: 'opencode.json', name: 'linear' },
  ])
})
