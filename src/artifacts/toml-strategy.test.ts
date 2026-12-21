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

const toml = createTomlOwnedEntryStrategy({ containerPath: ['mcp_servers'] })

/** Settings-shaped: root container (`[]`), managed entries are top-level keys. */
const settings = createTomlOwnedEntryStrategy({ containerPath: [] })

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
// exactly the fail-closed decisions owned entries require.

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

// The conservative splicer's decline matrix: applyEntries returns the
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
  // the accepted forfeit.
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

// Root container (`containerPath: []`): the managed entries are top-level TOML
// keys (`model = "..."` for a scalar, `[<name>]` for an object) — the shape a
// settings surface owns. The document itself is the user's and is never dropped.

test('root strategy upserts and reads a top-level scalar key, leaving user keys intact', () => {
  const text = ['theme = "dark"', 'model = "old"', ''].join('\n')
  const output = settings.applyEntries(
    text,
    [{ name: 'model', value: 'new' }],
    [],
  )
  const doc = settings.parse(output)
  expect(settings.extractEntryValue(doc, 'model')).toBe('new')
  expect(asRecord(doc).theme).toBe('dark')
})

test('root strategy appends a brand-new top-level key beside the user keys', () => {
  const output = settings.applyEntries(
    'theme = "dark"\n',
    [{ name: 'model', value: 'sonnet' }],
    [],
  )
  const doc = settings.parse(output)
  expect(settings.extractEntryValue(doc, 'model')).toBe('sonnet')
  expect(asRecord(doc).theme).toBe('dark')
})

test('root strategy inserts a new scalar key BEFORE existing tables so it stays top-level', () => {
  // A top-level assignment placed after a `[table]` binds to that table; the
  // splicer must put a new scalar key before the first table header to keep it a
  // top-level key.
  const text = ['theme = "dark"', '', '[tui]', 'color = "blue"', ''].join('\n')
  const output = settings.applyEntries(
    text,
    [{ name: 'model', value: 'sonnet' }],
    [],
  )
  const doc = settings.parse(output)
  // `model` is a ROOT key, not `tui.model`, and the user's table is untouched.
  expect(settings.extractEntryValue(doc, 'model')).toBe('sonnet')
  expect(asRecord(doc).tui).toEqual({ color: 'blue' })
  expect(asRecord(doc).theme).toBe('dark')
})

test('root strategy removes the last owned key without dropping the document or user keys', () => {
  const text = ['theme = "dark"', 'model = "sonnet"', ''].join('\n')
  const output = settings.applyEntries(text, [], ['model'])
  const doc = settings.parse(output)
  expect(settings.extractEntryValue(doc, 'model')).toBeUndefined()
  // The root is never dropped: the user's sibling key survives.
  expect(asRecord(doc).theme).toBe('dark')
})

test('root strategy births a document of only top-level owned keys', () => {
  const text = settings.birthDocument([
    { name: 'model', value: 'sonnet' },
    { name: 'approval', value: 'on' },
  ])
  const doc = settings.parse(text)
  expect(settings.extractEntryValue(doc, 'model')).toBe('sonnet')
  expect(settings.extractEntryValue(doc, 'approval')).toBe('on')
})

test('root strategy residue drops owned keys but reflects a user sibling change (never a container)', () => {
  const a = settings.parse('theme = "dark"\nmodel = "sonnet"')
  const b = settings.parse('theme = "dark"\nmodel = "opus"')
  expect(hashCanonicalValue(settings.residueWithoutEntries(a, ['model']))).toBe(
    hashCanonicalValue(settings.residueWithoutEntries(b, ['model'])),
  )
  const c = settings.parse('theme = "light"\nmodel = "sonnet"')
  expect(
    hashCanonicalValue(settings.residueWithoutEntries(a, ['model'])),
  ).not.toBe(hashCanonicalValue(settings.residueWithoutEntries(c, ['model'])))
})

test('root strategy spans an unowned dotted top-level table ([a.b]) verbatim while owning a scalar', () => {
  // `[profiles.fast]` is a user table agentplan does not own. A root splicer must
  // keep it (and its content) byte-verbatim WHATEVER its dotted arity, and still
  // land the owned top-level `model` key.
  const text = [
    'model = "old"',
    '',
    '[profiles.fast]',
    'speed = 10',
    'model = "not-a-root-key"',
    '',
  ].join('\n')
  const output = settings.applyEntries(
    text,
    [{ name: 'model', value: 'new' }],
    [],
  )
  const doc = settings.parse(output)
  expect(settings.extractEntryValue(doc, 'model')).toBe('new')
  // The unowned dotted table survived intact — its own `model` was NOT hijacked
  // as a root key and its members are unchanged.
  expect(asRecord(doc).profiles).toEqual({
    fast: { speed: 10, model: 'not-a-root-key' },
  })
})

test('root strategy spans a deeper unowned dotted table ([a.b.c]) verbatim', () => {
  // `theme` is a genuine ROOT key (it precedes any table); `[tool.ruff.lint]` is
  // a deep unowned table. Upserting a brand-new owned key must land it and keep
  // the deep table byte-verbatim.
  const text = [
    'theme = "dark"',
    '',
    '[tool.ruff.lint]',
    'select = ["E"]',
  ].join('\n')
  const output = settings.applyEntries(
    text,
    [{ name: 'model', value: 'sonnet' }],
    [],
  )
  const doc = settings.parse(output)
  expect(settings.extractEntryValue(doc, 'model')).toBe('sonnet')
  expect(asRecord(doc).tool).toEqual({ ruff: { lint: { select: ['E'] } } })
  expect(asRecord(doc).theme).toBe('dark')
})

test('root strategy keeps a dotted top-level assignment (a.b = c) verbatim while owning a key', () => {
  const text = ['owner.name = "kai"', 'model = "old"', ''].join('\n')
  const output = settings.applyEntries(
    text,
    [{ name: 'model', value: 'new' }],
    [],
  )
  const doc = settings.parse(output)
  expect(settings.extractEntryValue(doc, 'model')).toBe('new')
  // The unowned dotted assignment is untouched.
  expect(asRecord(doc).owner).toEqual({ name: 'kai' })
})

test('root strategy owns a scalar key even when an unowned dotted table precedes it (the codex blocker)', () => {
  // The exact Blocker-1 shape: an MCP-style dotted table sits in the file, and a
  // settings surface (root container) must still upsert a top-level key past it
  // instead of declining the whole write.
  const text = [
    'model = "old"',
    '',
    '[mcp_servers."linear"]',
    'url = "https://linear.example"',
    '',
  ].join('\n')
  const output = settings.applyEntries(
    text,
    [
      { name: 'model', value: 'gpt-5' },
      { name: 'approval_policy', value: 'on-request' },
    ],
    [],
  )
  // The write is NOT declined: output differs from input and everything survives.
  expect(output).not.toBe(text)
  const doc = settings.parse(output)
  // The pre-existing owned key updated, and a brand-new owned key was inserted as
  // a ROOT key (before the mcp table) rather than the whole write declining.
  expect(settings.extractEntryValue(doc, 'model')).toBe('gpt-5')
  expect(settings.extractEntryValue(doc, 'approval_policy')).toBe('on-request')
  expect(asRecord(doc).mcp_servers).toEqual({
    linear: { url: 'https://linear.example' },
  })
})

test('root strategy owns a recursively nested settings table with mixed scalar leaves', () => {
  const text = [
    '[mcp_servers."linear"]',
    'url = "https://linear.example"',
    '',
  ].join('\n')
  const features = {
    tool_suggest: false,
    multi_agent_v2: {
      usage_hint_text: 'Follow AGENTS.md.',
      multi_agent_mode_hint_text: 'Use subagents when useful.',
      enabled: true,
    },
  }

  const output = settings.applyEntries(
    text,
    [{ name: 'features', value: features }],
    [],
  )

  expect(output).not.toBe(text)
  expect(output).toContain(
    [
      '["features".multi_agent_v2]',
      'enabled = true',
      'multi_agent_mode_hint_text = "Use subagents when useful."',
      'usage_hint_text = "Follow AGENTS.md."',
    ].join('\n'),
  )
  const doc = settings.parse(output)
  expect(settings.extractEntryValue(doc, 'features')).toEqual(features)
  expect(asRecord(doc).mcp_servers).toEqual({
    linear: { url: 'https://linear.example' },
  })
})

test('root strategy declines EXPLICITLY when an owned object key has a non-contiguous sub-table', () => {
  // `a` is an owned root OBJECT key; its `[a]` opens, but an unowned `[c.d]`
  // intervenes before `[a.b]`, so the entry's sub-table is non-contiguous. A span
  // cannot cover `[a.b]` without swallowing `[c.d]`, so the scanner declines the
  // whole splice (returns the input unchanged) rather than emit a duplicate table
  // or leave stale residue. This mirrors the mcp_servers out-of-order-sub-table
  // decline; it is a known limit (consolidate the table).
  const text = [
    '[a]',
    'mode = "old"',
    '[c.d]',
    'keep = "user"',
    '[a.b]',
    'flag = "old"',
  ].join('\n')
  const output = settings.applyEntries(
    text,
    [{ name: 'a', value: { mode: 'new', b: { flag: 'new' } } }],
    [],
  )
  // Declined: the file is returned byte-for-byte unchanged (the executor's
  // edit-landed net then refuses the write).
  expect(output).toBe(text)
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

test('executor declines a birth whose MCP server value carries a lone surrogate, never throwing', () => {
  // Robustness (fail-closed contract): birthing an absent .codex/config.toml with
  // an unrepresentable value (a lone UTF-16 surrogate has no TOML representation)
  // must DECLINE gracefully, exactly as the EDIT path already does. Before the
  // guard, serializeEntrySpan threw straight out of birthDocument, propagating out
  // of the executor and crashing the whole generate run after AGENTS.md was
  // written but before the lock.
  const outcome = run({
    rootRelativePath: '.codex/config.toml',
    desiredEntries: [
      { name: 'linear', removed: false, value: { command: 'ok\uD800bad' } },
    ],
  })

  expect(outcome.fileResult).toBe('declined')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  // Nothing corrupt written: the birth produced no file at all.
  expect(fs.existsSync(path.join(rootDir, '.codex/config.toml'))).toBe(false)
})

test('root strategy declines a birth whose settings value carries a lone surrogate, never throwing', () => {
  // The same fail-closed guard on the settings-key vector (root container `[]`):
  // a top-level key whose scalar value holds a lone surrogate declines the birth
  // instead of throwing.
  const outcome = run({
    rootRelativePath: '.codex/config.toml',
    strategy: settings,
    desiredEntries: [{ name: 'model', removed: false, value: 'ok\uDC00bad' }],
  })

  expect(outcome.fileResult).toBe('declined')
  expect(outcome.entries).toMatchObject([{ name: 'model', result: 'declined' }])
  expect(fs.existsSync(path.join(rootDir, '.codex/config.toml'))).toBe(false)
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

test('executor declines a semantically-equal on-disk entry with no previous hash: the squatter is preserved, not adopted', () => {
  // With no ledger record agentplan cannot PROVE it wrote the entry, so even a
  // value that hashes identically to the desired one is DECLINED (preserved,
  // unclaimed) rather than adopted — provenance-first ownership. Value-equality
  // proves continued ownership, never initial ownership.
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

  // No other entry needs a write, so the file is left untouched.
  expect(outcome.fileResult).toBe('unchanged')
  expect(outcome.entries).toEqual([
    { name: 'linear', result: 'declined', removed: false },
  ])
  expect(fs.statSync(filePath).mtimeMs).toBe(mtime)
  // The user's entry is preserved exactly as found.
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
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

test('root strategy: executor declines an upsert over a pre-existing user top-level key', () => {
  // The user already authored `model` at the root; agentplan holds no previous
  // hash for it. The touch-time proof fails (present + no prior hash), so the
  // entry is declined and the file is left exactly as the user wrote it.
  const original = 'model = "user-authored"\n'
  const filePath = path.join(rootDir, 'config.toml')
  fs.writeFileSync(filePath, original)

  const outcome = executeOwnedEntryOperation(
    {
      ledgerId: 'settings:test',
      rootRelativePath: 'config.toml',
      desiredEntries: [{ name: 'model', removed: false, value: 'ours' }],
      previousHashes: {},
      strategy: settings,
    },
    rootDir,
  )

  expect(outcome.entries).toMatchObject([{ name: 'model', result: 'declined' }])
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
})

// ── Surgical path-level splice primitives ───────────────────

/**
 * The splice capability of the settings (root-container) strategy. Present on every
 * real strategy; asserted here so the tests fail loud rather than
 * silently skip if it is ever dropped.
 */
function splice() {
  const capability = settings.splice
  if (capability === undefined) throw new Error('expected a splice capability')
  return capability
}

test('splice.setValueAtPath replaces a nested value in place, preserving a sibling and its comment', () => {
  const original = [
    '[policy]',
    '# keep this note',
    'timeout = 30',
    'allow = ["UserRule"]',
    '',
  ].join('\n')

  const next = splice().setValueAtPath(
    original,
    ['policy', 'allow'],
    ['UserRule', 'BaseRule'],
  )

  // Only the `allow` value span changed; the comment and sibling are byte-intact.
  expect(next).toContain('# keep this note')
  expect(next).toContain('timeout = 30')
  expect(next).toContain('allow = ["UserRule", "BaseRule"]')
})

test('splice.setValueAtPath preserves a trailing comment on the edited line', () => {
  const next = splice().setValueAtPath(
    '[policy]\nallow = ["UserRule"] # mine\n',
    ['policy', 'allow'],
    ['UserRule', 'BaseRule'],
  )
  expect(next).toContain('allow = ["UserRule", "BaseRule"] # mine')
})

test('splice.setValueAtPath inserts an absent nested key under its existing table', () => {
  const next = splice().setValueAtPath(
    '[policy]\nexpires = 1\n',
    ['policy', 'allow'],
    ['BaseRule'],
  )
  expect(
    (settings.parse(next) as { policy: { allow: string[]; expires: number } })
      .policy,
  ).toEqual({ expires: 1, allow: ['BaseRule'] })
})

test('splice.setValueAtPath creates the table header when the nested table is absent', () => {
  const next = splice().setValueAtPath(
    'model = "gpt"\n',
    ['policy', 'allow'],
    ['BaseRule'],
  )
  expect(next).toContain('[policy]')
  expect(
    (settings.parse(next) as { policy: { allow: string[] } }).policy.allow,
  ).toEqual(['BaseRule'])
})

test('splice.appendArrayElementAtPath re-renders only the array value span', () => {
  const original =
    '[policy]\nallow = ["UserRule"]\nexpires = 2024-01-02T03:04:05Z\n'
  const next = splice().appendArrayElementAtPath(
    original,
    ['policy', 'allow'],
    'BaseRule',
  )
  expect(next).toContain('allow = ["UserRule", "BaseRule"]')
  // The datetime sibling line is byte-for-byte untouched.
  expect(next).toContain('expires = 2024-01-02T03:04:05Z')
})

test('splice.removeArrayElementAtPath drops one element by index, keeping the empty array', () => {
  const next = splice().removeArrayElementAtPath(
    '[policy]\nallow = ["BaseRule"]\n',
    ['policy', 'allow'],
    0,
  )
  expect(
    (settings.parse(next) as { policy: { allow: string[] } }).policy.allow,
  ).toEqual([])
  // The container key and table survive (never deleted).
  expect(next).toContain('[policy]')
  expect(next).toContain('allow = []')
})

test('splice.removeValueAtPath removes only the assignment line, keeping siblings', () => {
  const next = splice().removeValueAtPath(
    '[policy]\nallow = ["BaseRule"]\ntimeout = 30\n',
    ['policy', 'allow'],
  )
  expect(next).not.toContain('allow')
  expect(next).toContain('timeout = 30')
  expect(next).toContain('[policy]')
})

test('splice.appendArrayElementAtPath throws on a datetime element (declined upstream)', () => {
  expect(() =>
    splice().appendArrayElementAtPath(
      '[policy]\nallow = []\n',
      ['policy', 'allow'],
      new Date(),
    ),
  ).toThrow()
})

test('splice rewrites a multi-line array onto one line and keeps its trailing comment', () => {
  const multiline = '[policy]\nallow = [\n  "a", # first\n] # keep\nnext = 1\n'

  expect(splice().setValueAtPath(multiline, ['policy', 'allow'], ['b'])).toBe(
    '[policy]\nallow = ["b"] # keep\nnext = 1\n',
  )
})

test('splice removes every line of a multi-line array', () => {
  const multiline = '[policy]\nallow = [\n  "a",\n]\nnext = 1\n'

  expect(splice().removeValueAtPath(multiline, ['policy', 'allow'])).toBe(
    '[policy]\nnext = 1\n',
  )
})

test('splice declines a multi-line array with a nested array on its own line', () => {
  const nested = '[policy]\nallow = [\n  ["a"],\n]\n'

  expect(() =>
    splice().setValueAtPath(nested, ['policy', 'allow'], ['b']),
  ).toThrow()
})

test('splicer adds a server to a Codex config that holds a multi-line array elsewhere', () => {
  // The Codex app writes plugin settings like this one.
  const text = [
    '[plugins."codex-app-tools@openai-bundled".mcp_servers.codex_app]',
    'disabled_tools = [',
    '    "create_worktree",',
    '    "attach_worktree",',
    ']',
    '',
    '[mcp_servers.linear]',
    'url = "u"',
    '',
  ].join('\n')

  expect(
    toml.applyEntries(text, [{ name: 'lean', value: { command: 'uvx' } }], []),
  ).toBe(`${text}\n[mcp_servers."lean"]\ncommand = "uvx"\n`)
})

test('splicer removes a server whose args span several lines', () => {
  const text = [
    '[mcp_servers.linear]',
    'args = [',
    '  "a",',
    ']',
    '',
    '[other]',
    'key = "val"',
    '',
  ].join('\n')

  // The same leading blank line as removing a one-line server.
  expect(toml.applyEntries(text, [], ['linear'])).toBe(
    '\n[other]\nkey = "val"\n',
  )
})
