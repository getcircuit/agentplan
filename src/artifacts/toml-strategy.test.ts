import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { hashCanonicalValue } from './canonical-value.ts'
import { createTomlOwnedEntryStrategy } from './toml-strategy.ts'
import {
  executeOwnedEntryOperation,
  type OwnedEntryOperation,
} from './owned-entry.ts'

const toml = createTomlOwnedEntryStrategy()

/**
 * Narrows the strategy's opaque parsed document to a plain record so tests can
 * read its top-level keys. `parse` returns `unknown` at the type boundary; in
 * these tests it is always an object, so this asserts what the test already knows.
 */
function asRecord(doc: unknown): Record<string, unknown> {
  if (doc !== null && typeof doc === 'object')
    return doc as Record<string, unknown>
  throw new Error('expected a parsed object document')
}

test('parse fails closed on invalid TOML', () => {
  expect(toml.parse('x = [')).toBeUndefined()
  expect(toml.parse('[unterminated')).toBeUndefined()
})

test('parse accepts a valid document and reads mcp_servers tables', () => {
  const doc = toml.parse(
    '[mcp_servers.linear]\nurl = "https://x"\nenabled = true\n',
  )
  expect(doc).toBeDefined()
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({
    url: 'https://x',
    enabled: true,
  })
})

test('parse reads nested env / http_headers sub-tables into the entry value', () => {
  const doc = toml.parse(
    [
      '[mcp_servers.gh]',
      'command = "gh"',
      'args = ["mcp"]',
      '[mcp_servers.gh.env]',
      'TOKEN = "t"',
    ].join('\n'),
  )
  expect(toml.extractEntryValue(doc, 'gh')).toEqual({
    command: 'gh',
    args: ['mcp'],
    env: { TOKEN: 't' },
  })
})

// Probe evidence, asserted through the strategy: smol-toml's native behaviors are
// exactly the fail-closed decisions design-04 requires.

test('parse fails closed on a duplicate table (smol-toml rejects natively)', () => {
  // Two `[mcp_servers.foo]` headers redefine the table; smol-toml throws a
  // TomlError, the TOML analogue of the JSONC duplicate-key fail-closed.
  expect(
    toml.parse(
      '[mcp_servers.foo]\ncommand = "a"\n[mcp_servers.foo]\ncommand = "b"',
    ),
  ).toBeUndefined()
})

test('parse fails closed on a duplicate key within a table', () => {
  expect(
    toml.parse('[mcp_servers.foo]\ncommand = "a"\ncommand = "b"'),
  ).toBeUndefined()
})

test('parse fails closed on an integer literal outside the safe range', () => {
  // smol-toml parses TOML int64 as `number` and rejects a lossy one ("integer
  // value cannot be represented losslessly"), so two distinct out-of-range
  // literals can never collapse to one double and prove identically.
  expect(toml.parse('x = 9007199254740993')).toBeUndefined()
  expect(toml.parse('x = 9223372036854775807')).toBeUndefined()
  expect(toml.parse('x = -9007199254740993')).toBeUndefined()
})

test('parse accepts safe integers and float forms', () => {
  expect(toml.parse('x = 9007199254740991')).toBeDefined()
  expect(toml.parse('x = 1.5')).toBeDefined()
  expect(toml.parse('x = 42')).toBeDefined()
})

test('a __proto__ table key is real own data, not prototype pollution', () => {
  // smol-toml materializes a `__proto__` table key as an OWN data property (no
  // global pollution), so the entry reads back and canonicalizes as data — and a
  // config WITH it hashes apart from one without it (no false ownership proof).
  const withProto = toml.parse(
    '[mcp_servers.linear]\nurl = "u"\n[mcp_servers.linear.env]\n__proto__ = "x"',
  )
  const without = toml.parse('[mcp_servers.linear]\nurl = "u"')
  expect(({} as Record<string, unknown>).x).toBeUndefined() // no global pollution
  expect(
    hashCanonicalValue(toml.extractEntryValue(withProto, 'linear')),
  ).not.toBe(hashCanonicalValue(toml.extractEntryValue(without, 'linear')))
})

test('a server literally named __proto__ extracts as its own data', () => {
  const doc = toml.parse('[mcp_servers.__proto__]\ncommand = "x"')
  expect(toml.extractEntryValue(doc, '__proto__')).toEqual({ command: 'x' })
})

test('inherited names extract as undefined on an empty container', () => {
  const doc = toml.parse('other = 1')
  expect(toml.extractEntryValue(doc, '__proto__')).toBeUndefined()
  expect(toml.extractEntryValue(doc, 'constructor')).toBeUndefined()
  expect(toml.extractEntryValue(doc, 'toString')).toBeUndefined()
})

test('extractEntryValue returns the entry value, or undefined when absent', () => {
  const doc = toml.parse('[mcp_servers.linear]\nurl = "u"')
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({ url: 'u' })
  expect(toml.extractEntryValue(doc, 'ghost')).toBeUndefined()
})

test('applyEntries upserts an entry, preserving comments and other tables', () => {
  const text = [
    '# top comment',
    'model = "gpt"',
    '',
    '[mcp_servers.linear]',
    'url = "old"',
    '',
    '[other]',
    'key = "val"',
    '',
  ].join('\n')

  const output = toml.applyEntries(
    text,
    [{ name: 'linear', value: { url: 'new', enabled: true } }],
    [],
  )

  expect(output).toContain('# top comment')
  expect(output).toContain('[other]')
  const doc = toml.parse(output)
  expect(asRecord(doc).model).toBe('gpt')
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({
    url: 'new',
    enabled: true,
  })
  expect(asRecord(doc).other).toEqual({ key: 'val' })
})

test('applyEntries removes one entry while keeping a cohabiting sibling', () => {
  const text = [
    '[mcp_servers.userAdded]',
    'command = "mine"',
    '',
    '[mcp_servers.linear]',
    'url = "managed"',
    '',
    '[other]',
    'key = "val"',
    '',
  ].join('\n')

  const output = toml.applyEntries(text, [], ['linear'])
  const doc = toml.parse(output)
  expect(toml.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(toml.extractEntryValue(doc, 'userAdded')).toEqual({ command: 'mine' })
  expect(asRecord(doc).other).toEqual({ key: 'val' })
})

test('applyEntries appends a brand-new entry after existing content', () => {
  const text = 'model = "gpt"\n\n[mcp_servers.linear]\nurl = "u"\n'
  const output = toml.applyEntries(
    text,
    [{ name: 'github', value: { command: 'gh' } }],
    [],
  )
  const doc = toml.parse(output)
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({ url: 'u' })
  expect(toml.extractEntryValue(doc, 'github')).toEqual({ command: 'gh' })
})

test('birthDocument composes only the managed tables (no scaffolding)', () => {
  const text = toml.birthDocument([
    { name: 'linear', value: { url: 'u', enabled: true } },
    { name: 'gh', value: { command: 'g', env: { K: 'v' } } },
  ])
  const doc = toml.parse(text)
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({
    url: 'u',
    enabled: true,
  })
  expect(toml.extractEntryValue(doc, 'gh')).toEqual({
    command: 'g',
    env: { K: 'v' },
  })
  // No top-level keys other than the managed container.
  expect(Object.keys(asRecord(doc))).toEqual(['mcp_servers'])
})

test('residueWithoutEntries is stable across a Codex re-serialization', () => {
  const authored = toml.parse(
    'model = "gpt"\n[mcp_servers.linear]\nurl = "https://x"\ntype = "remote"',
  )
  // Codex rewrote the file: reordered the entry's keys, kept values.
  const reserialized = toml.parse(
    'model = "gpt"\n[mcp_servers.linear]\ntype = "remote"\nurl = "https://x"',
  )
  expect(
    hashCanonicalValue(toml.residueWithoutEntries(authored, ['linear'])),
  ).toBe(
    hashCanonicalValue(toml.residueWithoutEntries(reserialized, ['linear'])),
  )
})

test('residueWithoutEntries reflects a change to a non-managed sibling', () => {
  const a = toml.parse('model = "gpt"\n[mcp_servers.x]\nu = 1')
  const b = toml.parse('model = "claude"\n[mcp_servers.x]\nu = 1')
  expect(hashCanonicalValue(toml.residueWithoutEntries(a, ['x']))).not.toBe(
    hashCanonicalValue(toml.residueWithoutEntries(b, ['x'])),
  )
})

test('residueWithoutEntries reflects a change to a user datetime value', () => {
  // TOML datetimes parse to smol-toml's TomlDate (a Date subclass). Dates
  // canonicalize by their instant, so a residue carrying a user datetime must
  // change when the datetime changes — the invariant is not blind to dates.
  const a = toml.parse('expires = 2024-01-02T00:00:00Z\n[mcp_servers.x]\nu = 1')
  const b = toml.parse('expires = 2025-02-03T00:00:00Z\n[mcp_servers.x]\nu = 1')
  expect(hashCanonicalValue(toml.residueWithoutEntries(a, ['x']))).not.toBe(
    hashCanonicalValue(toml.residueWithoutEntries(b, ['x'])),
  )
  // And the same instant still hashes together.
  const aAgain = toml.parse(
    'expires = 2024-01-02T00:00:00.000Z\n[mcp_servers.x]\nu = 1',
  )
  expect(hashCanonicalValue(toml.residueWithoutEntries(a, ['x']))).toBe(
    hashCanonicalValue(toml.residueWithoutEntries(aAgain, ['x'])),
  )
})

// The conservative splicer's decline matrix (design-04): applyEntries returns the
// input UNCHANGED for any shape it cannot confidently span. The executor turns
// that into a declined write.

test('splicer declines a multi-line string with a header-lookalike inside', () => {
  const text = [
    '[mcp_servers.linear]',
    'desc = """',
    '[mcp_servers.fake]',
    '"""',
    'url = "u"',
    '',
  ].join('\n')
  expect(
    toml.applyEntries(text, [{ name: 'linear', value: { url: 'z' } }], []),
  ).toBe(text)
})

test('splicer declines a dotted mcp_servers assignment outside a header', () => {
  const text = 'mcp_servers.linear.url = "u"\n'
  expect(
    toml.applyEntries(text, [{ name: 'linear', value: { url: 'z' } }], []),
  ).toBe(text)
})

test('splicer declines a plain [mcp_servers] table with inline entries', () => {
  const text = '[mcp_servers]\nlinear = { url = "u" }\n'
  expect(
    toml.applyEntries(text, [{ name: 'linear', value: { url: 'z' } }], []),
  ).toBe(text)
})

test('splicer declines an array-of-tables [[mcp_servers...]]', () => {
  const text = '[[mcp_servers.linear]]\nurl = "u"\n'
  expect(
    toml.applyEntries(text, [{ name: 'linear', value: { url: 'z' } }], []),
  ).toBe(text)
})

test('a user comment BETWEEN a managed table and the next header survives an upsert', () => {
  // The span must end at the entry's last content line: a trailing comment-only
  // line before the next header is a SEPARATOR (user content), not part of the
  // managed entry. The residue invariant cannot see comments, so the splicer
  // itself must keep them out of the span.
  const text = [
    '[mcp_servers.linear]',
    'url = "old"',
    '# user note: gateway credentials rotate monthly',
    '',
    '[other]',
    'key = "val"',
    '',
  ].join('\n')

  const output = toml.applyEntries(
    text,
    [{ name: 'linear', value: { url: 'new' } }],
    [],
  )

  expect(output).toContain('# user note: gateway credentials rotate monthly')
  const doc = toml.parse(output)
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({ url: 'new' })
  expect(asRecord(doc).other).toEqual({ key: 'val' })
})

test('a trailing user comment before the next header survives a removal', () => {
  const text = [
    '[mcp_servers.linear]',
    'url = "managed"',
    '',
    '# do not delete: notes for the next section',
    '[other]',
    'key = "val"',
    '',
  ].join('\n')

  const output = toml.applyEntries(text, [], ['linear'])
  expect(output).toContain('# do not delete: notes for the next section')
  const doc = toml.parse(output)
  expect(toml.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(asRecord(doc).other).toEqual({ key: 'val' })
})

test('a trailing comment after the FINAL managed table survives its removal', () => {
  const text = [
    'model = "gpt"',
    '',
    '[mcp_servers.linear]',
    'url = "managed"',
    '',
    '# end-of-file note',
    '',
  ].join('\n')

  const output = toml.applyEntries(text, [], ['linear'])
  expect(output).toContain('# end-of-file note')
  const doc = toml.parse(output)
  expect(toml.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(asRecord(doc).model).toBe('gpt')
})

test('a comment BETWEEN an entry’s own assignments stays inside the span (forfeit on edit)', () => {
  // Interior comments are part of the managed entry: a later content line
  // advances the span past them, so replacing the entry replaces them too —
  // the documented design-04 forfeit.
  const text = [
    '[mcp_servers.linear]',
    'url = "old"',
    '# interior note between fields',
    'enabled = true',
    '',
  ].join('\n')

  const output = toml.applyEntries(
    text,
    [{ name: 'linear', value: { url: 'new', enabled: true } }],
    [],
  )
  expect(output).not.toContain('# interior note between fields')
  const doc = toml.parse(output)
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({
    url: 'new',
    enabled: true,
  })
})

test('splicer declines a sub-table of an earlier server appearing after another table', () => {
  // Valid TOML: `[mcp_servers.a.env]` may appear after `[mcp_servers.b]`. But
  // that would make a's span non-contiguous (removing `a` would swallow `b`), so
  // the scanner refuses the whole splice.
  const text = [
    '[mcp_servers.a]',
    'x = 1',
    '',
    '[mcp_servers.b]',
    'y = 2',
    '',
    '[mcp_servers.a.env]',
    'K = "v"',
    '',
  ].join('\n')
  expect(toml.applyEntries(text, [{ name: 'a', value: { x: 9 } }], [])).toBe(
    text,
  )
  expect(toml.applyEntries(text, [], ['a'])).toBe(text)
})

test("a user's own cohabiting [mcp_servers.foo] is preserved on a confident file", () => {
  const text = [
    '[mcp_servers.foo]',
    'command = "user-tool"',
    'args = ["--flag"]',
    '',
    '[mcp_servers.linear]',
    'url = "managed"',
    '',
  ].join('\n')
  const output = toml.applyEntries(
    text,
    [{ name: 'linear', value: { url: 'updated' } }],
    [],
  )
  const doc = toml.parse(output)
  expect(toml.extractEntryValue(doc, 'foo')).toEqual({
    command: 'user-tool',
    args: ['--flag'],
  })
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({ url: 'updated' })
})

// The strategy driven through the REAL executor against real files.

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-toml-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

function run(
  operation: Partial<OwnedEntryOperation> & { rootRelativePath: string },
) {
  return executeOwnedEntryOperation(
    {
      ledgerId: 'mcp-entries:codex',
      desiredEntries: [],
      previousHashes: {},
      strategy: toml,
      ...operation,
    },
    rootDir,
  )
}

test('executor upserts into a real .codex/config.toml, preserving user content', () => {
  const original = [
    '# user comment',
    'model = "gpt"',
    '',
    '[mcp_servers.linear]',
    'url = "old"',
    '',
  ].join('\n')
  const filePath = path.join(rootDir, 'config.toml')
  fs.writeFileSync(filePath, original)

  const outcome = run({
    rootRelativePath: 'config.toml',
    desiredEntries: [{ name: 'linear', removed: false, value: { url: 'new' } }],
    previousHashes: { linear: hashCanonicalValue({ url: 'old' }) },
  })

  expect(outcome.fileResult).toBe('applied')
  const onDisk = fs.readFileSync(filePath, 'utf8')
  expect(onDisk).toContain('# user comment')
  const doc = toml.parse(onDisk)
  expect(asRecord(doc).model).toBe('gpt')
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({ url: 'new' })
})

test('executor births a real .codex/config.toml when the file is absent', () => {
  const outcome = run({
    rootRelativePath: '.codex/config.toml',
    desiredEntries: [
      { name: 'linear', removed: false, value: { url: 'u', enabled: true } },
    ],
  })
  expect(outcome.fileResult).toBe('applied')
  const doc = toml.parse(
    fs.readFileSync(path.join(rootDir, '.codex/config.toml'), 'utf8'),
  )
  expect(toml.extractEntryValue(doc, 'linear')).toEqual({
    url: 'u',
    enabled: true,
  })
})

test('executor declines the whole surface on an unparseable file (fail closed)', () => {
  const filePath = path.join(rootDir, 'config.toml')
  fs.writeFileSync(filePath, 'x = [')
  const outcome = run({
    rootRelativePath: 'config.toml',
    desiredEntries: [{ name: 'linear', removed: false, value: { url: 'x' } }],
  })
  expect(outcome.fileResult).toBe('declined')
  expect(fs.readFileSync(filePath, 'utf8')).toBe('x = [')
})

test('executor declines the whole surface on a duplicate-table file (fail closed)', () => {
  const original =
    '[mcp_servers.linear]\nurl = "a"\n[mcp_servers.linear]\nurl = "b"\n'
  const filePath = path.join(rootDir, 'config.toml')
  fs.writeFileSync(filePath, original)
  const outcome = run({
    rootRelativePath: 'config.toml',
    desiredEntries: [{ name: 'linear', removed: false, value: { url: 'x' } }],
  })
  expect(outcome.fileResult).toBe('declined')
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
})

test('executor declines the write when the splicer cannot span the file', () => {
  // A dotted mcp_servers assignment: parseable by smol-toml (so the entry
  // extracts and its proof PASSES against the recorded hash), but the splicer
  // cannot span it. applyEntries returns the input unchanged, so the executor's
  // edit-landed postcondition declines the write and the file stays byte-intact.
  const original = 'mcp_servers.linear.url = "u"\n'
  const filePath = path.join(rootDir, 'config.toml')
  fs.writeFileSync(filePath, original)
  const outcome = run({
    rootRelativePath: 'config.toml',
    desiredEntries: [{ name: 'linear', removed: false, value: { url: 'x' } }],
    // A previous hash that matches the on-disk value, so the proof passes and the
    // splicer actually runs (and then declines on the un-spannable shape).
    previousHashes: { linear: hashCanonicalValue({ url: 'u' }) },
  })
  expect(outcome.fileResult).toBe('declined')
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
})

test('executor adopts a semantically-equal on-disk entry with no previous hash', () => {
  const original = '[mcp_servers.linear]\nurl = "u"\ntype = "remote"\n'
  const filePath = path.join(rootDir, 'config.toml')
  fs.writeFileSync(filePath, original)
  const mtime = fs.statSync(filePath).mtimeMs

  const outcome = run({
    rootRelativePath: 'config.toml',
    desiredEntries: [
      { name: 'linear', removed: false, value: { type: 'remote', url: 'u' } },
    ],
    previousHashes: {},
  })

  expect(outcome.fileResult).toBe('unchanged')
  expect(outcome.entries).toEqual([
    { name: 'linear', result: 'unchanged', removed: false },
  ])
  expect(fs.statSync(filePath).mtimeMs).toBe(mtime)
})

test('executor removes the last managed entry without deleting the file', () => {
  const original = 'model = "gpt"\n\n[mcp_servers.linear]\nurl = "u"\n'
  const filePath = path.join(rootDir, 'config.toml')
  fs.writeFileSync(filePath, original)

  const outcome = run({
    rootRelativePath: 'config.toml',
    desiredEntries: [{ name: 'linear', removed: true }],
    previousHashes: { linear: hashCanonicalValue({ url: 'u' }) },
  })

  expect(outcome.fileResult).toBe('applied')
  expect(fs.existsSync(filePath)).toBe(true)
  const doc = toml.parse(fs.readFileSync(filePath, 'utf8'))
  expect(toml.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(asRecord(doc).model).toBe('gpt')
})
