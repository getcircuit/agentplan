import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { serializeOwnedEntryRecord } from '../src/artifacts/ledger.ts'
import { executeOwnedEntryOperation } from '../src/artifacts/owned-entry.ts'
import type {
  OwnedEntryFormatStrategy,
  OwnedEntryOutcome,
} from '../src/artifacts/owned-entry.ts'
import { hashText } from '../src/validation.ts'

/**
 * Integration coverage for the owned-entry executor's cross-module contract: the
 * per-entry outcomes it returns are what the next bead's outcome-aware lock is
 * built from. This test drives the real executor against real files on disk and
 * then constructs the ledger record the way the lock will — claiming ONLY the
 * entries whose outcome permits it (applied or unchanged) — proving a
 * touch-time-declined entry never reaches the lock. Nothing wires the executor
 * into generate/apply yet, so this stands in for the CLI-level test that lands
 * with the wiring bead.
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

/**
 * The claim rule the outcome-aware lock will apply: an entry may be recorded in
 * the ledger only when its write was applied or already matched (unchanged). A
 * touch-time-declined entry is the user's and must never be claimed; a removed
 * or missing entry is not present, so it is not claimed either.
 */
function claimableEntryHashes(
  outcome: OwnedEntryOutcome,
  desiredHashes: Record<string, string>,
): Record<string, string> {
  const claimed: Record<string, string> = {}
  for (const change of outcome.entries) {
    if (change.result === 'applied' || change.result === 'unchanged') {
      // A removal reports 'applied' too; only a still-present entry has a hash.
      if (desiredHashes[change.name] !== undefined) {
        claimed[change.name] = desiredHashes[change.name]
      }
    }
  }
  return claimed
}

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-owned-entry-int-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

test('a touch-time-declined entry is never claimed in the lock, its proven sibling is', () => {
  const filePath = path.join(rootDir, 'opencode.json')
  fs.writeFileSync(
    filePath,
    `${JSON.stringify(
      {
        servers: {
          linear: { url: 'user-edited' },
          github: { url: 'old-gh' },
        },
      },
      null,
      2,
    )}\n`,
  )

  const desiredLinear = { url: 'new-linear' }
  const desiredGithub = { url: 'new-gh' }
  const desiredHashes = {
    linear: jsonStrategy.hashCanonicalValue(desiredLinear),
    github: jsonStrategy.hashCanonicalValue(desiredGithub),
  }

  const outcome = executeOwnedEntryOperation(
    {
      ledgerId: 'mcp-entries:opencode',
      rootRelativePath: 'opencode.json',
      desiredEntries: [
        { name: 'linear', removed: false, value: desiredLinear },
        { name: 'github', removed: false, value: desiredGithub },
      ],
      // linear drifted (recorded hash does not match user-edited on disk).
      previousHashes: {
        linear: jsonStrategy.hashCanonicalValue({ url: 'ORIGINAL' }),
        github: jsonStrategy.hashCanonicalValue({ url: 'old-gh' }),
      },
      strategy: jsonStrategy,
    },
    rootDir,
  )

  const record = serializeOwnedEntryRecord({
    id: 'mcp-entries:opencode',
    path: 'opencode.json',
    entries: claimableEntryHashes(outcome, desiredHashes),
  })

  // Only the proven sibling is claimed; the declined entry stays the user's and
  // is absent from the ledger, exactly what the outcome-aware lock requires.
  expect(record.entries).toEqual({ github: desiredHashes.github })
})

test('a removed entry drops out of the claimed lock record', () => {
  const filePath = path.join(rootDir, 'opencode.json')
  fs.writeFileSync(
    filePath,
    `${JSON.stringify(
      { servers: { linear: { url: 'old' }, github: { url: 'gh' } } },
      null,
      2,
    )}\n`,
  )

  const desiredGithub = { url: 'gh' }
  const desiredHashes = {
    github: jsonStrategy.hashCanonicalValue(desiredGithub),
  }

  const outcome = executeOwnedEntryOperation(
    {
      ledgerId: 'mcp-entries:opencode',
      rootRelativePath: 'opencode.json',
      desiredEntries: [
        { name: 'linear', removed: true },
        { name: 'github', removed: false, value: desiredGithub },
      ],
      previousHashes: {
        linear: jsonStrategy.hashCanonicalValue({ url: 'old' }),
        github: jsonStrategy.hashCanonicalValue({ url: 'gh' }),
      },
      strategy: jsonStrategy,
    },
    rootDir,
  )

  const record = serializeOwnedEntryRecord({
    id: 'mcp-entries:opencode',
    path: 'opencode.json',
    entries: claimableEntryHashes(outcome, desiredHashes),
  })

  // linear was spliced out and is not claimed; github (unchanged) is claimed.
  expect(record.entries).toEqual({ github: desiredHashes.github })
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  expect(written.servers).toEqual({ github: { url: 'gh' } })
})
