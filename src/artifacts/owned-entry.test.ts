import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { hashText } from '../validation.ts'
import { createJsoncOwnedEntryStrategy } from './jsonc-strategy.ts'
import {
  buildOwnedEntryLedgerRecord,
  executeOwnedEntryOperation,
  executeOwnedEntryOperationsForFile,
  type OwnedEntryDesire,
  type OwnedEntryFormatStrategy,
  type OwnedEntryOperation,
  type OwnedEntryOutcome,
} from './owned-entry.ts'

/**
 * A plain-JSON test strategy standing in for the real JSONC/TOML strategies.
 * Managed entries live under the top-level `servers` object; any
 * other top-level key is non-managed residue the executor must preserve. The
 * canonical value of an entry is its deeply key-sorted JSON, so a reordered
 * re-serialization hashes identically and never spuriously divorces.
 *
 * This strategy keeps an emptied `servers` container as `{}` after the last
 * removal. That is ITS choice, not executor behavior: real format strategies
 * decide whether to drop the emptied container key (opencode and Gemini leave
 * the file without an `mcp`/`mcpServers` section).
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

function canonicalString(value: unknown): string {
  return JSON.stringify(sortDeep(value))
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
    const servers: Record<string, unknown> = {
      ...(serversOf(doc) as Record<string, unknown>),
    }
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
    return hashText(canonicalString(value))
  },
}

/**
 * A deliberately buggy strategy whose splicer corrupts a non-managed sibling
 * key. The executor's post-edit invariant must catch it and decline the write.
 */
const buggyStrategy: OwnedEntryFormatStrategy = {
  ...jsonStrategy,
  applyEntries(text, upserts, removals) {
    const spliced = jsonStrategy.applyEntries(text, upserts, removals)
    const doc = JSON.parse(spliced) as Record<string, unknown>
    // Corrupt a non-managed sibling: the invariant net must refuse this.
    doc.theme = 'CORRUPTED_BY_SPLICER'
    return `${JSON.stringify(doc, null, 2)}\n`
  },
}

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-owned-entry-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

function entryHash(value: unknown): string {
  return jsonStrategy.hashCanonicalValue(value)
}

function upsert(name: string, value: unknown): OwnedEntryDesire {
  return { name, removed: false, value }
}

function remove(name: string): OwnedEntryDesire {
  return { name, removed: true }
}

function writeFile(relativePath: string, text: string): string {
  const absolutePath = path.join(rootDir, relativePath)
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true })
  fs.writeFileSync(absolutePath, text)
  return absolutePath
}

function run(
  operation: Partial<OwnedEntryOperation> & { rootRelativePath: string },
) {
  return executeOwnedEntryOperation(
    {
      ledgerId: 'mcp-entries:test',
      desiredEntries: [],
      previousHashes: {},
      strategy: jsonStrategy,
      ...operation,
    },
    rootDir,
  )
}

test('updates grouped sibling entries in one write', () => {
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify(
      {
        theme: 'dark',
        servers: { linear: { url: 'old-linear' }, github: { url: 'old-gh' } },
      },
      null,
      2,
    )}\n`,
  )

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [
      upsert('linear', { url: 'new-linear' }),
      upsert('github', { url: 'new-gh' }),
    ],
    previousHashes: {
      linear: entryHash({ url: 'old-linear' }),
      github: entryHash({ url: 'old-gh' }),
    },
  })

  expect(outcome.fileResult).toBe('applied')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'applied' },
    { name: 'github', result: 'applied' },
  ])
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  // Both managed entries updated; the non-managed sibling survived untouched.
  expect(written.theme).toBe('dark')
  expect(written.servers.linear).toEqual({ url: 'new-linear' })
  expect(written.servers.github).toEqual({ url: 'new-gh' })
})

test('declines a drifted entry while its proven siblings still apply', () => {
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify(
      {
        servers: {
          linear: { url: 'user-edited-linear' },
          github: { url: 'old-gh' },
        },
      },
      null,
      2,
    )}\n`,
  )

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [
      upsert('linear', { url: 'new-linear' }),
      upsert('github', { url: 'new-gh' }),
    ],
    // linear's on-disk value no longer matches its recorded hash: it drifted.
    previousHashes: {
      linear: entryHash({ url: 'ORIGINAL-linear' }),
      github: entryHash({ url: 'old-gh' }),
    },
  })

  expect(outcome.fileResult).toBe('applied')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
    { name: 'github', result: 'applied' },
  ])
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  // The drifted entry keeps the user's content; the proven sibling updated.
  expect(written.servers.linear).toEqual({ url: 'user-edited-linear' })
  expect(written.servers.github).toEqual({ url: 'new-gh' })
})

test('declines the whole operation when the existing file does not parse', () => {
  const filePath = writeFile('opencode.json', '{ this is not valid json ]')

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [upsert('linear', { url: 'new-linear' })],
    previousHashes: {},
  })

  expect(outcome.fileResult).toBe('declined')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  // Zero writes: the unparseable file is left exactly as found.
  expect(fs.readFileSync(filePath, 'utf8')).toBe('{ this is not valid json ]')
})

test('declines the whole operation when a splicer bug violates the post-edit invariant', () => {
  const original = `${JSON.stringify(
    { theme: 'dark', servers: { linear: { url: 'old-linear' } } },
    null,
    2,
  )}\n`
  const filePath = writeFile('opencode.json', original)

  const outcome = executeOwnedEntryOperation(
    {
      ledgerId: 'mcp-entries:opencode',
      rootRelativePath: 'opencode.json',
      desiredEntries: [upsert('linear', { url: 'new-linear' })],
      previousHashes: { linear: entryHash({ url: 'old-linear' }) },
      strategy: buggyStrategy,
    },
    rootDir,
  )

  expect(outcome.fileResult).toBe('declined')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  // The buggy splice never lands: the file (including its theme) is untouched.
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
})

test('creates the file from a birth document when it is absent and entries are desired', () => {
  const absolutePath = path.join(rootDir, '.gemini/settings.json')
  expect(fs.existsSync(absolutePath)).toBe(false)

  const outcome = run({
    rootRelativePath: '.gemini/settings.json',
    desiredEntries: [upsert('linear', { url: 'new-linear' })],
    previousHashes: {},
  })

  expect(outcome.fileResult).toBe('applied')
  expect(outcome.entries).toMatchObject([{ name: 'linear', result: 'applied' }])
  const born = JSON.parse(fs.readFileSync(absolutePath, 'utf8'))
  expect(born).toEqual({ servers: { linear: { url: 'new-linear' } } })
})

test('reports missing without creating a file when it is absent and only removals are desired', () => {
  const absolutePath = path.join(rootDir, 'opencode.json')

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [remove('linear')],
    previousHashes: { linear: entryHash({ url: 'gone' }) },
  })

  expect(outcome.fileResult).toBe('missing')
  expect(outcome.entries).toMatchObject([{ name: 'linear', result: 'missing' }])
  expect(fs.existsSync(absolutePath)).toBe(false)
})

test('removing the last managed entry leaves the file intact and never deletes it', () => {
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify(
      { theme: 'dark', servers: { linear: { url: 'old-linear' } } },
      null,
      2,
    )}\n`,
  )

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [remove('linear')],
    previousHashes: { linear: entryHash({ url: 'old-linear' }) },
  })

  expect(outcome.fileResult).toBe('applied')
  expect(outcome.entries).toMatchObject([{ name: 'linear', result: 'applied' }])
  // File still exists and the user's non-managed content survives: the
  // executor's guarantees. The empty `servers` container below is the test
  // strategy's own splice shape, not pinned executor behavior — real format
  // strategies decide whether an emptied container key is dropped entirely.
  expect(fs.existsSync(filePath)).toBe(true)
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  expect(written.theme).toBe('dark')
  expect(written.servers).toEqual({})
})

test('reports a byte-identical no-op as unchanged without touching mtime', () => {
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify({ servers: { linear: { url: 'same' } } }, null, 2)}\n`,
  )
  const originalMtime = fs.statSync(filePath).mtimeMs

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [upsert('linear', { url: 'same' })],
    previousHashes: { linear: entryHash({ url: 'same' }) },
  })

  expect(outcome.fileResult).toBe('unchanged')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'unchanged' },
  ])
  // The skipped write preserves the mtime, proving nothing was written.
  expect(fs.statSync(filePath).mtimeMs).toBe(originalMtime)
})

test('declines a same-value entry with no previous hash: a squatter is preserved, never adopted', () => {
  // A pre-existing on-disk entry with NO ledger record whose value happens to
  // equal the desired canonical value is the USER'S: agentplan cannot prove it
  // wrote it. Provenance-first ownership (the same squatter-protection choice
  // harness files make) DECLINES it and
  // leaves it exactly as found — never adopts it. Adopting it would silently
  // claim a user key that a later declaration could then REMOVE. This is also
  // the crash-before-lock case: a write that landed before the lock did is
  // indistinguishable from a squatter, and squatter protection wins.
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify({ servers: { linear: { url: 'same' } } }, null, 2)}\n`,
  )
  const originalMtime = fs.statSync(filePath).mtimeMs

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [upsert('linear', { url: 'same' })],
    previousHashes: {},
  })

  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  expect(outcome.fileResult).toBe('unchanged')
  // The user's entry is untouched: no write, mtime preserved, value intact.
  expect(fs.statSync(filePath).mtimeMs).toBe(originalMtime)
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  expect(written.servers.linear).toEqual({ url: 'same' })
})

test('declines an upsert over a user-authored entry with no previous hash and different value', () => {
  // A pre-existing entry with no ledger record whose value differs from ours is
  // the user's: the proof fails on the absent previous hash, so the executor
  // declines rather than clobbering a user-authored server.
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify(
      { servers: { linear: { url: 'user-authored' } } },
      null,
      2,
    )}\n`,
  )

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [upsert('linear', { url: 'ours' })],
    previousHashes: {},
  })

  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  expect(outcome.fileResult).toBe('unchanged')
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  expect(written.servers.linear).toEqual({ url: 'user-authored' })
})

test('declines the whole operation when the path escapes the root', () => {
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-outside-'),
  )
  const victimPath = path.join(outsideDir, 'opencode.json')
  const victimContent = `${JSON.stringify(
    { servers: { linear: { url: 'do-not-touch' } } },
    null,
    2,
  )}\n`
  fs.writeFileSync(victimPath, victimContent)
  const escape = path.join('..', path.basename(outsideDir), 'opencode.json')

  try {
    const outcome = run({
      rootRelativePath: escape,
      desiredEntries: [upsert('linear', { url: 'new' })],
      previousHashes: { linear: entryHash({ url: 'do-not-touch' }) },
    })

    expect(outcome.fileResult).toBe('declined')
    // The outside file survives untouched.
    expect(fs.readFileSync(victimPath, 'utf8')).toBe(victimContent)
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('declines the whole operation when a symlinked ancestor redirects outside the root', () => {
  // A symlinked ancestor lexically under the root but resolving OUTSIDE it must
  // never let the write land on the outside target (parentRealpathWithinRoot).
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-outside-'),
  )
  const victimPath = path.join(outsideDir, 'opencode.json')
  const victimContent = `${JSON.stringify(
    { servers: { linear: { url: 'do-not-touch' } } },
    null,
    2,
  )}\n`
  fs.writeFileSync(victimPath, victimContent)
  // `.config` under the root points at the outside directory.
  fs.symlinkSync(outsideDir, path.join(rootDir, '.config'))

  try {
    const outcome = run({
      rootRelativePath: '.config/opencode.json',
      desiredEntries: [upsert('linear', { url: 'new' })],
      previousHashes: { linear: entryHash({ url: 'do-not-touch' }) },
    })

    expect(outcome.fileResult).toBe('declined')
    expect(fs.readFileSync(victimPath, 'utf8')).toBe(victimContent)
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('declines the whole operation when a squatter occupies the path', () => {
  // A directory (or symlink) sitting where the config should be is the user's.
  fs.mkdirSync(path.join(rootDir, 'opencode.json'))

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [upsert('linear', { url: 'new' })],
    previousHashes: {},
  })

  expect(outcome.fileResult).toBe('declined')
  expect(fs.statSync(path.join(rootDir, 'opencode.json')).isDirectory()).toBe(
    true,
  )
})

test('splices one entry out while leaving a proven sibling and user content intact', () => {
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify(
      {
        permission: { edit: 'ask' },
        servers: {
          linear: { url: 'old-linear' },
          userAdded: { url: 'user-server' },
        },
      },
      null,
      2,
    )}\n`,
  )

  const outcome = run({
    rootRelativePath: 'opencode.json',
    // linear removed; userAdded is not in the desired set at all, so it is a
    // cohabiting user server the executor must never touch.
    desiredEntries: [remove('linear')],
    previousHashes: { linear: entryHash({ url: 'old-linear' }) },
  })

  expect(outcome.fileResult).toBe('applied')
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  expect(written.permission).toEqual({ edit: 'ask' })
  expect(written.servers).toEqual({ userAdded: { url: 'user-server' } })
})

test('declines the whole operation when a no-op splicer never lands the scheduled edits', () => {
  // A splicer that silently returns its input unchanged must not produce
  // 'applied' outcomes: the edit-landed postcondition catches that the upsert
  // never reached the output, declines everything, and keeps the entry out of
  // the lock (which claims from these outcomes).
  const noopStrategy: OwnedEntryFormatStrategy = {
    ...jsonStrategy,
    applyEntries(text) {
      return text
    },
  }
  const original = `${JSON.stringify({ servers: {} }, null, 2)}\n`
  const filePath = writeFile('opencode.json', original)

  const outcome = executeOwnedEntryOperation(
    {
      ledgerId: 'mcp-entries:opencode',
      rootRelativePath: 'opencode.json',
      desiredEntries: [upsert('linear', { url: 'new-linear' })],
      previousHashes: {},
      strategy: noopStrategy,
    },
    rootDir,
  )

  expect(outcome.fileResult).toBe('declined')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
})

test('declines the whole operation when a splicer bug corrupts a DECLINED sibling entry', () => {
  // linear drifted (its write declines, promising its content stays), github is
  // proven. A buggy splicer that also drops linear must be caught: declined
  // entries are part of the invariant-protected residue, not subtracted from
  // it, so the whole operation declines and the user's linear survives.
  const dropsDeclinedStrategy: OwnedEntryFormatStrategy = {
    ...jsonStrategy,
    applyEntries(text, upserts, removals) {
      const spliced = jsonStrategy.applyEntries(text, upserts, [
        ...removals,
        'linear', // The bug: removing an entry that was never scheduled.
      ])
      return spliced
    },
  }
  const original = `${JSON.stringify(
    {
      servers: {
        linear: { url: 'user-edited-linear' },
        github: { url: 'old-gh' },
      },
    },
    null,
    2,
  )}\n`
  const filePath = writeFile('opencode.json', original)

  const outcome = executeOwnedEntryOperation(
    {
      rootRelativePath: 'opencode.json',
      desiredEntries: [
        upsert('linear', { url: 'new-linear' }),
        upsert('github', { url: 'new-gh' }),
      ],
      previousHashes: {
        linear: entryHash({ url: 'ORIGINAL-linear' }),
        github: entryHash({ url: 'old-gh' }),
      },
      ledgerId: 'mcp-entries:opencode',
      strategy: dropsDeclinedStrategy,
    },
    rootDir,
  )

  expect(outcome.fileResult).toBe('declined')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
    { name: 'github', result: 'declined' },
  ])
  // The user's drifted entry is exactly as found; nothing was written.
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
})

test('declines birth instead of throwing when a regular file squats on the parent directory', () => {
  // `.gemini` is a regular file, so `.gemini/settings.json` can have no home.
  // The squatter is the user's: birth declines rather than throwing from mkdir.
  writeFile('.gemini', 'not a directory\n')

  const outcome = run({
    rootRelativePath: '.gemini/settings.json',
    desiredEntries: [upsert('linear', { url: 'new-linear' })],
    previousHashes: {},
  })

  expect(outcome.fileResult).toBe('declined')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  expect(fs.readFileSync(path.join(rootDir, '.gemini'), 'utf8')).toBe(
    'not a directory\n',
  )
})

test('declines birth instead of throwing when a regular file squats on a grandparent directory', () => {
  writeFile('.gemini', 'not a directory\n')

  const outcome = run({
    rootRelativePath: '.gemini/nested/settings.json',
    desiredEntries: [upsert('linear', { url: 'new-linear' })],
    previousHashes: {},
  })

  expect(outcome.fileResult).toBe('declined')
  expect(fs.readFileSync(path.join(rootDir, '.gemini'), 'utf8')).toBe(
    'not a directory\n',
  )
})

test('declines birth instead of throwing when an ancestor is a dangling symlink', () => {
  fs.symlinkSync('missing-target', path.join(rootDir, '.gemini'))

  const outcome = run({
    rootRelativePath: '.gemini/settings.json',
    desiredEntries: [upsert('linear', { url: 'new-linear' })],
    previousHashes: {},
  })

  expect(outcome.fileResult).toBe('declined')
  expect(fs.readlinkSync(path.join(rootDir, '.gemini'))).toBe('missing-target')
})

test('declines birth when the birth builder omits a desired entry', () => {
  // The edit-landed postcondition also nets a buggy birth builder: a document
  // missing one of its entries must not be created with 'applied' outcomes the
  // lock would then claim.
  const forgetfulBirthStrategy: OwnedEntryFormatStrategy = {
    ...jsonStrategy,
    birthDocument(upserts) {
      return jsonStrategy.birthDocument(upserts.slice(1))
    },
  }

  const outcome = executeOwnedEntryOperation(
    {
      rootRelativePath: 'opencode.json',
      desiredEntries: [
        upsert('linear', { url: 'new-linear' }),
        upsert('github', { url: 'new-gh' }),
      ],
      previousHashes: {},
      ledgerId: 'mcp-entries:opencode',
      strategy: forgetfulBirthStrategy,
    },
    rootDir,
  )

  expect(outcome.fileResult).toBe('declined')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
    { name: 'github', result: 'declined' },
  ])
  expect(fs.existsSync(path.join(rootDir, 'opencode.json'))).toBe(false)
})

function operationWith(
  desiredEntries: OwnedEntryDesire[],
): OwnedEntryOperation {
  return {
    ledgerId: 'mcp-entries:opencode',
    rootRelativePath: 'opencode.json',
    desiredEntries,
    previousHashes: {},
    strategy: jsonStrategy,
  }
}

/** Builds one owned-entry operation over `opencode.json` with explicit hashes. */
function operationFor(
  ledgerId: string,
  desiredEntries: OwnedEntryDesire[],
  previousHashes: Record<string, string> = {},
): OwnedEntryOperation {
  return {
    ledgerId,
    rootRelativePath: 'opencode.json',
    desiredEntries,
    previousHashes,
    strategy: jsonStrategy,
  }
}

/** Runs `body` with a renameSync spy installed and returns how many atomic writes
 * writeAtomic made to `filePath` (one renameSync onto the target per write). The
 * spy is always restored, and the count is captured BEFORE restore so the recorded
 * calls are still present. */
function countWritesTo(filePath: string, body: () => void): number {
  const spy = vi.spyOn(fs, 'renameSync')
  try {
    body()
    return spy.mock.calls.filter(([, destination]) => destination === filePath)
      .length
  } finally {
    spy.mockRestore()
  }
}

test('co-hosted file: two operations on one file write it exactly ONCE', () => {
  // The transactional guarantee: two owned-entry operations (an MCP-like op and a
  // settings-like op) sharing one file are folded in memory and written a single
  // time, not once per operation. Both edits still land.
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify({ servers: {} }, null, 2)}\n`,
  )

  let outcomes: OwnedEntryOutcome[] = []
  const writeCount = countWritesTo(filePath, () => {
    outcomes = executeOwnedEntryOperationsForFile(
      [
        operationFor('mcp-entries:opencode', [upsert('linear', { url: 'l' })]),
        operationFor('settings-entries:opencode', [
          upsert('github', { url: 'g' }),
        ]),
      ],
      rootDir,
    )
  })

  // Exactly one containing-file write for the whole group.
  expect(writeCount).toBe(1)
  expect(outcomes.map((outcome) => outcome.fileResult)).toEqual([
    'applied',
    'applied',
  ])
  // Both operations' edits are present in the single written result.
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  expect(written.servers).toEqual({
    linear: { url: 'l' },
    github: { url: 'g' },
  })
})

test('coordinator throws when its operations target different files', () => {
  // The coordinator folds every op against operations[0]'s file and writes that
  // one file. A mixed-file group would silently edit the first file with the
  // second's content and never touch the second — a programming error the guard
  // must catch loudly rather than corrupt config.
  expect(() =>
    executeOwnedEntryOperationsForFile(
      [
        operationFor('mcp-entries:opencode', [upsert('linear', { url: 'l' })]),
        {
          ledgerId: 'settings-entries:other',
          rootRelativePath: 'other.json',
          desiredEntries: [upsert('model', 'x')],
          previousHashes: {},
          strategy: jsonStrategy,
        },
      ],
      rootDir,
    ),
  ).toThrow(/target.*one file/i)
})

test('co-hosted file: a real MCP strategy and a real settings strategy write it exactly ONCE', () => {
  // A FAITHFUL co-host, not two ops sharing one container: a REAL MCP strategy
  // owning members of the `mcp` container and a REAL settings strategy owning a
  // root-level key, both real JSONC strategies, on one file. They must fold into
  // a single physical write and land in disjoint regions.
  const mcpStrategy = createJsoncOwnedEntryStrategy({ containerPath: ['mcp'] })
  const settingsStrategy = createJsoncOwnedEntryStrategy({ containerPath: [] })

  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify({}, null, 2)}\n`,
  )

  let outcomes: OwnedEntryOutcome[] = []
  const writeCount = countWritesTo(filePath, () => {
    outcomes = executeOwnedEntryOperationsForFile(
      [
        {
          ledgerId: 'mcp-entries:opencode',
          rootRelativePath: 'opencode.json',
          desiredEntries: [upsert('linear', { url: 'l' })],
          previousHashes: {},
          strategy: mcpStrategy,
        },
        {
          ledgerId: 'settings-entries:opencode',
          rootRelativePath: 'opencode.json',
          desiredEntries: [upsert('model', 'claude-opus')],
          previousHashes: {},
          strategy: settingsStrategy,
        },
      ],
      rootDir,
    )
  })

  // Exactly one containing-file write for the whole group.
  expect(writeCount).toBe(1)
  expect(outcomes.map((outcome) => outcome.fileResult)).toEqual([
    'applied',
    'applied',
  ])
  // Both regions land disjointly and the file parses with BOTH present: the MCP
  // op's member sits under `mcp`, the settings op's key at the root.
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  expect(written).toEqual({
    mcp: { linear: { url: 'l' } },
    model: 'claude-opus',
  })
})

test('co-hosted file: a single-op group writes exactly once and matches the wrapper', () => {
  // The overwhelming majority of files carry ONE operation. A one-element group
  // must write exactly once, and byte-for-byte what the single-op wrapper writes.
  const groupPath = writeFile(
    'opencode.json',
    `${JSON.stringify({ servers: {} }, null, 2)}\n`,
  )
  const writeCount = countWritesTo(groupPath, () => {
    executeOwnedEntryOperationsForFile(
      [operationFor('mcp-entries:opencode', [upsert('linear', { url: 'l' })])],
      rootDir,
    )
  })
  expect(writeCount).toBe(1)
  const viaGroup = fs.readFileSync(groupPath, 'utf8')

  // Same operation through the single-op wrapper, in a fresh dir, must be identical.
  const wrapperRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-wrap-'))
  try {
    const wrapperPath = path.join(wrapperRoot, 'opencode.json')
    fs.writeFileSync(
      wrapperPath,
      `${JSON.stringify({ servers: {} }, null, 2)}\n`,
    )
    executeOwnedEntryOperation(
      {
        ledgerId: 'mcp-entries:opencode',
        rootRelativePath: 'opencode.json',
        desiredEntries: [upsert('linear', { url: 'l' })],
        previousHashes: {},
        strategy: jsonStrategy,
      },
      wrapperRoot,
    )
    expect(fs.readFileSync(wrapperPath, 'utf8')).toBe(viaGroup)
  } finally {
    fs.rmSync(wrapperRoot, { force: true, recursive: true })
  }
})

test('co-hosted decline: op2 declines, op1 STILL lands, in one write', () => {
  // A drift decline of the second op must not roll back the first op's edit — the
  // exact same outcome the old two-write path produced (op2 declined its entry, so
  // it wrote nothing, and op1's write stayed).
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify(
      { servers: { github: { url: 'user-edited' } } },
      null,
      2,
    )}\n`,
  )

  let outcomes: OwnedEntryOutcome[] = []
  const writeCount = countWritesTo(filePath, () => {
    outcomes = executeOwnedEntryOperationsForFile(
      [
        operationFor('mcp-entries:opencode', [upsert('linear', { url: 'l' })]),
        // github is present but drifted from its recorded hash: it declines.
        operationFor(
          'settings-entries:opencode',
          [upsert('github', { url: 'ours' })],
          { github: entryHash({ url: 'ORIGINAL' }) },
        ),
      ],
      rootDir,
    )
  })

  expect(writeCount).toBe(1)
  expect(outcomes[0].fileResult).toBe('applied')
  expect(outcomes[1].fileResult).toBe('unchanged')
  expect(outcomes[1].entries[0].result).toBe('declined')
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  // op1 landed; op2's drifted entry is preserved as the user's.
  expect(written.servers.linear).toEqual({ url: 'l' })
  expect(written.servers.github).toEqual({ url: 'user-edited' })
})

test('co-hosted decline: op1 declines, op2 STILL lands, in one write', () => {
  // The mirror case: the first op declines (its entry drifted) and the second op
  // applies. op2 must fold onto the ORIGINAL text (op1 left it untouched) and land.
  const filePath = writeFile(
    'opencode.json',
    `${JSON.stringify(
      { servers: { linear: { url: 'user-edited' } } },
      null,
      2,
    )}\n`,
  )

  let outcomes: OwnedEntryOutcome[] = []
  const writeCount = countWritesTo(filePath, () => {
    outcomes = executeOwnedEntryOperationsForFile(
      [
        // linear is present but drifted from its recorded hash: it declines.
        operationFor(
          'mcp-entries:opencode',
          [upsert('linear', { url: 'ours' })],
          { linear: entryHash({ url: 'ORIGINAL' }) },
        ),
        operationFor('settings-entries:opencode', [
          upsert('github', { url: 'g' }),
        ]),
      ],
      rootDir,
    )
  })

  expect(writeCount).toBe(1)
  expect(outcomes[0].fileResult).toBe('unchanged')
  expect(outcomes[0].entries[0].result).toBe('declined')
  expect(outcomes[1].fileResult).toBe('applied')
  const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  // op1's drifted entry is preserved as the user's; op2 landed.
  expect(written.servers.linear).toEqual({ url: 'user-edited' })
  expect(written.servers.github).toEqual({ url: 'g' })
})

test('buildOwnedEntryLedgerRecord claims only applied and unchanged upserts', () => {
  const operation = operationWith([
    upsert('applied', { url: 'a' }),
    upsert('unchanged', { url: 'u' }),
    upsert('declined', { url: 'd' }),
  ])
  const outcome: OwnedEntryOutcome = {
    rootRelativePath: 'opencode.json',
    fileResult: 'applied',
    entries: [
      { name: 'applied', result: 'applied', removed: false },
      { name: 'unchanged', result: 'unchanged', removed: false },
      { name: 'declined', result: 'declined', removed: false },
    ],
  }

  const record = buildOwnedEntryLedgerRecord(operation, outcome)
  // Declined is the user's and never claimed; applied/unchanged carry the
  // DESIRED canonical hash, so the record matches next run's touch-time proof.
  expect(record).toEqual({
    id: 'mcp-entries:opencode',
    path: 'opencode.json',
    kind: 'owned-entries',
    entries: {
      applied: entryHash({ url: 'a' }),
      unchanged: entryHash({ url: 'u' }),
    },
  })
})

test('buildOwnedEntryLedgerRecord never claims a removed entry, even when applied', () => {
  const operation = operationWith([
    remove('gone'),
    upsert('kept', { url: 'k' }),
  ])
  const outcome: OwnedEntryOutcome = {
    rootRelativePath: 'opencode.json',
    fileResult: 'applied',
    entries: [
      { name: 'gone', result: 'applied', removed: true }, // spliced out — nothing on disk to claim
      { name: 'kept', result: 'unchanged', removed: false },
    ],
  }

  const record = buildOwnedEntryLedgerRecord(operation, outcome)
  expect(record?.entries).toEqual({ kept: entryHash({ url: 'k' }) })
})

test('buildOwnedEntryLedgerRecord omits the whole record when nothing is claimable', () => {
  const operation = operationWith([upsert('linear', { url: 'x' })])
  const outcome: OwnedEntryOutcome = {
    rootRelativePath: 'opencode.json',
    fileResult: 'declined',
    entries: [{ name: 'linear', result: 'declined', removed: false }],
  }

  expect(buildOwnedEntryLedgerRecord(operation, outcome)).toBeUndefined()
})
