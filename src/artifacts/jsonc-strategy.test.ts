import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { hashCanonicalValue } from './canonical-value.ts'
import { createJsoncOwnedEntryStrategy } from './jsonc-strategy.ts'
import {
  executeOwnedEntryOperation,
  type OwnedEntryOperation,
} from './owned-entry.ts'

const OPENCODE_SCHEMA = 'https://opencode.ai/config.json'

/** opencode-shaped: container path `['mcp']`, birth writes `$schema`. */
const opencode = createJsoncOwnedEntryStrategy({
  containerPath: ['mcp'],
  birth: { schema: OPENCODE_SCHEMA },
})

/** Gemini-shaped: container path `['mcpServers']`, no birth scaffolding. */
const gemini = createJsoncOwnedEntryStrategy({ containerPath: ['mcpServers'] })

/** Settings-shaped: root container (`[]`), managed entries are top-level keys. */
const settings = createJsoncOwnedEntryStrategy({ containerPath: [] })

test('removes a nested managed server without removing nearby settings or comments', () => {
  const strategy = createJsoncOwnedEntryStrategy({
    containerPath: ['mcp', 'servers'],
  })
  const input = `{
    "mcp": {
      // Keep this startup setting.
      "timeout": { "startup": 5000 },
      "servers": { "docs": { "type": "local", "command": ["docs"] } }
    }
  }`
  const output = strategy.applyEntries(input, [], ['docs'])

  expect(output).toContain('// Keep this startup setting.')
  expect(
    JSON.parse(output.replace('// Keep this startup setting.', '')),
  ).toEqual({
    mcp: { timeout: { startup: 5000 } },
  })
  expect(
    strategy.residueWithoutEntries(strategy.parse(input), ['docs']),
  ).toEqual(strategy.residueWithoutEntries(strategy.parse(output), ['docs']))
})

test('removes empty parents when the last nested managed server is removed', () => {
  const strategy = createJsoncOwnedEntryStrategy({
    containerPath: ['mcp', 'servers'],
  })
  const input = strategy.birthDocument([
    { name: 'docs', value: { command: ['docs'] } },
  ])
  const output = strategy.applyEntries(input, [], ['docs'])

  expect(JSON.parse(output)).toEqual({})
  expect(
    strategy.residueWithoutEntries(strategy.parse(input), ['docs']),
  ).toEqual({})
})

/**
 * Narrows the strategy's opaque parsed document to a plain record so tests can
 * read its top-level keys. `parse` returns `unknown` at the type boundary (the
 * executor treats the document as opaque), but in these tests it is always an
 * object, so this asserts what the test already knows.
 */
function asRecord(doc: unknown): Record<string, unknown> {
  if (doc !== null && typeof doc === 'object') {
    return doc as Record<string, unknown>
  }
  throw new Error('expected a parsed object document')
}

test('parse fails closed on invalid JSON', () => {
  expect(opencode.parse('{ not valid ]')).toBeUndefined()
})

test('parse tolerates comments and trailing commas (user-edited files)', () => {
  const text = `{
    // a leading comment
    "mcp": {
      "linear": { "type": "remote", "url": "https://x" }, /* trailing */
    },
  }`
  const doc = opencode.parse(text)
  expect(doc).toBeDefined()
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({
    type: 'remote',
    url: 'https://x',
  })
})

test('parse rejects a non-object root (array, bare literal)', () => {
  expect(opencode.parse('[1, 2, 3]')).toBeUndefined()
  expect(opencode.parse('42')).toBeUndefined()
  expect(opencode.parse('"a string"')).toBeUndefined()
})

test('parse rejects empty content (no object root to own entries inside)', () => {
  expect(opencode.parse('')).toBeUndefined()
  expect(opencode.parse('   \n  ')).toBeUndefined()
})

test('parse rejects duplicate keys as ambiguous ownership', () => {
  // Top-level duplicate.
  expect(opencode.parse('{ "mcp": {}, "mcp": {} }')).toBeUndefined()
  // Duplicate nested inside the container is equally ambiguous.
  expect(opencode.parse('{ "mcp": { "a": 1, "a": 2 } }')).toBeUndefined()
})

test('a __proto__ member inside an entry changes its hash (no false ownership proof)', () => {
  // On a plain object, assigning key "__proto__" rewrites the prototype instead
  // of creating an own property, so the member would silently vanish from the
  // value tree and the entry would hash identically to the config WITHOUT it —
  // proving ownership of content agentplan never wrote. The null-prototype value
  // model keeps it as data, so the two configs hash apart.
  const withProto = opencode.parse(
    '{"mcp":{"linear":{"url":"u","__proto__":{"x":1}}}}',
  )
  const without = opencode.parse('{"mcp":{"linear":{"url":"u"}}}')
  expect(
    hashCanonicalValue(opencode.extractEntryValue(withProto, 'linear')),
  ).not.toBe(hashCanonicalValue(opencode.extractEntryValue(without, 'linear')))
})

test('inherited names extract as undefined on an empty container', () => {
  // `in`-based lookup would report inherited names (constructor, __proto__,
  // toString) as present entries and hand back prototype junk. Entry existence
  // is own-key existence, nothing else.
  const doc = opencode.parse('{"mcp":{}}')
  expect(opencode.extractEntryValue(doc, '__proto__')).toBeUndefined()
  expect(opencode.extractEntryValue(doc, 'constructor')).toBeUndefined()
  expect(opencode.extractEntryValue(doc, 'toString')).toBeUndefined()
})

test('a server literally named __proto__ round-trips as data', () => {
  const output = opencode.applyEntries(
    '{\n  "mcp": {}\n}\n',
    [{ name: '__proto__', value: { url: 'u' } }],
    [],
  )
  // The entry landed in the text and reads back as an ordinary data member.
  expect(output).toContain('"__proto__"')
  const doc = opencode.parse(output)
  expect(opencode.extractEntryValue(doc, '__proto__')).toEqual({ url: 'u' })
})

test('parse fails closed on an integer literal outside the safe range', () => {
  // 9007199254740992 (2^53) and 9007199254740993 parse to the SAME double:
  // two different source configs would prove identically, so both count as
  // unparseable. The check is per literal, either sign.
  expect(opencode.parse('{"mcp":{"a":{"n":9007199254740992}}}')).toBeUndefined()
  expect(opencode.parse('{"mcp":{"a":{"n":9007199254740993}}}')).toBeUndefined()
  expect(opencode.parse('{"a":-9007199254740993}')).toBeUndefined()
})

test('parse accepts safe integers and non-integer number forms', () => {
  // The safe-range boundary itself is fine…
  expect(opencode.parse('{"a":9007199254740991}')).toBeDefined()
  // …and decimal/exponent forms keep IEEE-754 double semantics: they already
  // declare themselves approximate, so magnitude alone does not fail them.
  expect(opencode.parse('{"a":1e300}')).toBeDefined()
  expect(opencode.parse('{"a":100.5}')).toBeDefined()
})

test('extractEntryValue returns the entry value, or undefined when absent', () => {
  const doc = opencode.parse('{ "mcp": { "linear": { "url": "u" } } }')
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({ url: 'u' })
  expect(opencode.extractEntryValue(doc, 'ghost')).toBeUndefined()
})

test('extractEntryValue reads Gemini from mcpServers, not mcp', () => {
  const doc = gemini.parse('{ "mcpServers": { "gh": { "url": "u" } } }')
  expect(gemini.extractEntryValue(doc, 'gh')).toEqual({ url: 'u' })
})

test('applyEntries upserts an entry while preserving comments before, inside, and after the container', () => {
  const text = `{
  // top-level comment
  "theme": "dark",
  "mcp": {
    // a comment inside the managed container, beside a sibling
    "existing": { "url": "keep" }
  }
  // trailing comment
}
`
  const output = opencode.applyEntries(
    text,
    [{ name: 'linear', value: { type: 'remote', url: 'https://x' } }],
    [],
  )

  // Comments outside the edited entry survive verbatim.
  expect(output).toContain('// top-level comment')
  expect(output).toContain('// a comment inside the managed container')
  expect(output).toContain('// trailing comment')

  // The user's sibling server and non-managed key are intact.
  const doc = opencode.parse(output)
  expect(doc).toBeDefined()
  expect(asRecord(doc).theme).toBe('dark')
  expect(opencode.extractEntryValue(doc, 'existing')).toEqual({ url: 'keep' })
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({
    type: 'remote',
    url: 'https://x',
  })
})

test('applyEntries replaces an existing managed entry in place', () => {
  const text = `{
  "mcp": {
    "linear": { "url": "old" }
  }
}
`
  const output = opencode.applyEntries(
    text,
    [{ name: 'linear', value: { url: 'new' } }],
    [],
  )
  const doc = opencode.parse(output)
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({ url: 'new' })
})

test('applyEntries removes one entry while keeping a cohabiting sibling and the container', () => {
  const text = `{
  "permission": { "edit": "ask" },
  "mcp": {
    "linear": { "url": "managed" },
    "userAdded": { "url": "cohabiting" }
  }
}
`
  const output = opencode.applyEntries(text, [], ['linear'])
  const doc = opencode.parse(output)
  expect(asRecord(doc).permission).toEqual({ edit: 'ask' })
  expect(opencode.extractEntryValue(doc, 'linear')).toBeUndefined()
  // The sibling survives; the container is NOT dropped because it is non-empty.
  expect(opencode.extractEntryValue(doc, 'userAdded')).toEqual({
    url: 'cohabiting',
  })
  expect('mcp' in asRecord(doc)).toBe(true)
})

test('removing the last managed entry drops the emptied container key entirely', () => {
  const text = `{
  "theme": "dark",
  "mcp": {
    "linear": { "url": "managed" }
  }
}
`
  const output = opencode.applyEntries(text, [], ['linear'])
  const doc = opencode.parse(output)
  // The file is left WITHOUT an mcp section, not with an empty {}.
  expect(doc).toBeDefined()
  expect('mcp' in asRecord(doc)).toBe(false)
  // The user's other settings survive.
  expect(asRecord(doc).theme).toBe('dark')
})

test('last-entry removal keeps an emptied container when a user comment remains inside it', () => {
  // User-authored content is never destroyed, and that
  // outranks removing the section. The comment sits inside the container but
  // outside the removed entry, so it survives the entry splice — the container
  // is kept as an empty object around it instead of being dropped with it.
  const text = `{
  "theme": "dark",
  "mcp": {
    "linear": { "url": "managed" }
    // remember: staging server lives in the user config layer
  }
}
`
  const output = opencode.applyEntries(text, [], ['linear'])
  expect(output).toContain(
    '// remember: staging server lives in the user config layer',
  )
  const doc = opencode.parse(output)
  expect(doc).toBeDefined()
  // The container survives, emptied; the entry is gone; settings intact.
  expect('mcp' in asRecord(doc)).toBe(true)
  expect(opencode.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(asRecord(doc).theme).toBe('dark')
})

test('a comment inside a removed entry remains in the emptied container', () => {
  const text = `{
  "theme": "dark",
  "mcp": {
    "linear": {
      // this comment lives inside the managed entry
      "url": "managed"
    }
  }
}
`
  const output = opencode.applyEntries(text, [], ['linear'])
  const doc = opencode.parse(output)
  expect(doc).toBeDefined()
  expect('mcp' in asRecord(doc)).toBe(true)
  expect(opencode.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(output).toContain('// this comment lives inside the managed entry')
  expect(asRecord(doc).theme).toBe('dark')
})

test('updating an entry preserves comments inside its old value', () => {
  const text = '{"mcp":{"linear":{"url":"old",/* keep */"enabled":true}}}'
  const value = { url: 'new', enabled: false }
  const output = opencode.applyEntries(text, [{ name: 'linear', value }], [])
  expect(output).toContain('/* keep */')
  expect(opencode.extractEntryValue(opencode.parse(output), 'linear')).toEqual(
    value,
  )
})

test('only an opted-in harness initializes a blank file with its first entry', () => {
  const strategy = createJsoncOwnedEntryStrategy({
    containerPath: ['mcpServers'],
    birth: { treatBlankFileAsNew: true },
  })
  const blank = ' \n'
  const entries = [{ name: 'docs', value: { command: 'docs' } }]
  expect(gemini.parse(blank)).toBeUndefined()
  expect(strategy.parse(blank)).toBeDefined()
  expect(strategy.applyEntries(blank, entries, [])).toBe(
    strategy.birthDocument(entries),
  )
})

test('birthDocument writes $schema for opencode and only the managed container', () => {
  const text = opencode.birthDocument([{ name: 'linear', value: { url: 'u' } }])
  const doc = opencode.parse(text)
  expect(asRecord(doc).$schema).toBe(OPENCODE_SCHEMA)
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({ url: 'u' })
})

test('birthDocument omits $schema for Gemini (no birth scaffolding)', () => {
  const text = gemini.birthDocument([{ name: 'gh', value: { url: 'u' } }])
  const doc = gemini.parse(text)
  expect(doc).toBeDefined()
  expect('$schema' in asRecord(doc)).toBe(false)
  expect(gemini.extractEntryValue(doc, 'gh')).toEqual({ url: 'u' })
})

test('$schema written at birth survives a later entry update untouched', () => {
  const birth = opencode.birthDocument([
    { name: 'linear', value: { url: 'old' } },
  ])
  const updated = opencode.applyEntries(
    birth,
    [{ name: 'linear', value: { url: 'new' } }],
    [],
  )
  const doc = opencode.parse(updated)
  expect(asRecord(doc).$schema).toBe(OPENCODE_SCHEMA)
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({ url: 'new' })
})

test('residueWithoutEntries is stable across a harness re-serialization (semantic proof)', () => {
  const authored = opencode.parse(`{
  "theme": "dark",
  "mcp": {
    "linear": { "type": "remote", "url": "https://x" }
  }
}
`)
  // The harness reordered keys and stripped comments but kept values.
  const reserialized = opencode.parse(
    '{"mcp":{"linear":{"url":"https://x","type":"remote"}},"theme":"dark"}',
  )

  // Minus the managed entry, the two residues must hash identically: the
  // divorce-proof guarantee. A byte proof would have split them.
  expect(
    hashCanonicalValue(opencode.residueWithoutEntries(authored, ['linear'])),
  ).toBe(
    hashCanonicalValue(
      opencode.residueWithoutEntries(reserialized, ['linear']),
    ),
  )
})

test('residueWithoutEntries reflects a change to a non-managed sibling', () => {
  const a = opencode.parse('{ "theme": "dark", "mcp": { "x": { "u": 1 } } }')
  const b = opencode.parse('{ "theme": "light", "mcp": { "x": { "u": 1 } } }')
  expect(hashCanonicalValue(opencode.residueWithoutEntries(a, ['x']))).not.toBe(
    hashCanonicalValue(opencode.residueWithoutEntries(b, ['x'])),
  )
})

// Root container (`containerPath: []`): the managed entries are the document's
// OWN top-level keys — the shape a settings surface owns. The document itself is
// the user's and is never dropped, however many owned keys are removed.

test('root strategy upserts and reads a top-level key, leaving user siblings intact', () => {
  const text = `{
  "theme": "dark",
  "model": "old"
}
`
  const output = settings.applyEntries(
    text,
    [{ name: 'model', value: 'new' }],
    [],
  )
  const doc = settings.parse(output)
  expect(settings.extractEntryValue(doc, 'model')).toBe('new')
  expect(asRecord(doc).theme).toBe('dark')
})

test('root strategy adds a brand-new top-level key beside the user keys', () => {
  const text = `{
  "theme": "dark"
}
`
  const output = settings.applyEntries(
    text,
    [{ name: 'model', value: 'sonnet' }],
    [],
  )
  const doc = settings.parse(output)
  expect(settings.extractEntryValue(doc, 'model')).toBe('sonnet')
  expect(asRecord(doc).theme).toBe('dark')
})

test('root strategy removes the last owned key without dropping the document or user keys', () => {
  const text = `{
  "theme": "dark",
  "model": "sonnet"
}
`
  const output = settings.applyEntries(text, [], ['model'])
  const doc = settings.parse(output)
  expect(doc).toBeDefined()
  expect(settings.extractEntryValue(doc, 'model')).toBeUndefined()
  // The root is never dropped: the document and the user's sibling both survive.
  expect(asRecord(doc).theme).toBe('dark')
})

test('root strategy removing the ONLY key leaves an empty document, never deletes it', () => {
  const output = settings.applyEntries(
    '{\n  "model": "sonnet"\n}\n',
    [],
    ['model'],
  )
  const doc = settings.parse(output)
  expect(doc).toBeDefined()
  expect(settings.extractEntryValue(doc, 'model')).toBeUndefined()
  expect(Object.keys(asRecord(doc))).toEqual([])
})

test('root strategy births a document of only top-level owned keys', () => {
  const text = settings.birthDocument([{ name: 'model', value: 'sonnet' }])
  const doc = settings.parse(text)
  expect(settings.extractEntryValue(doc, 'model')).toBe('sonnet')
  expect(Object.keys(asRecord(doc))).toEqual(['model'])
})

test('root strategy residue drops owned keys but reflects a user sibling change (never a container)', () => {
  const a = settings.parse('{ "theme": "dark", "model": "sonnet" }')
  const b = settings.parse('{ "theme": "dark", "model": "opus" }')
  // Minus the owned `model`, the two residues hash identically.
  expect(hashCanonicalValue(settings.residueWithoutEntries(a, ['model']))).toBe(
    hashCanonicalValue(settings.residueWithoutEntries(b, ['model'])),
  )
  // A change to the user's sibling still shows up in the residue.
  const c = settings.parse('{ "theme": "light", "model": "sonnet" }')
  expect(
    hashCanonicalValue(settings.residueWithoutEntries(a, ['model'])),
  ).not.toBe(hashCanonicalValue(settings.residueWithoutEntries(c, ['model'])))
})

// Comment-aware array element removal (the array-merge splice primitive). The root
// settings strategy exposes `splice.removeArrayElementAtPath`; it must delete only
// the element and its binding comma, never an adjacent or interior comment.

/** The strategy's splice primitives, asserted present (settings strategies have them). */
function splice(): NonNullable<
  ReturnType<typeof createJsoncOwnedEntryStrategy>['splice']
> {
  const value = settings.splice
  if (value === undefined) throw new Error('expected splice primitives')
  return value
}

test('removeArrayElementAtPath drops the last element but keeps a trailing comment on the neighbor', () => {
  const text = [
    '{',
    '  "permissions": {',
    '    "allow": [',
    '      "UserRule", // keep this note',
    '      "BaseRule"',
    '    ]',
    '  }',
    '}',
    '',
  ].join('\n')
  const output = splice().removeArrayElementAtPath(
    text,
    ['permissions', 'allow'],
    1,
  )
  expect(output).toContain('// keep this note')
  const doc = asRecord(asRecord(settings.parse(output)).permissions)
  expect(doc.allow).toEqual(['UserRule'])
})

test('removeArrayElementAtPath drops the sole element but keeps a comment inside the array', () => {
  const text = [
    '{',
    '  "permissions": {',
    '    "allow": [',
    '      // policy note',
    '      "BaseRule"',
    '    ]',
    '  }',
    '}',
    '',
  ].join('\n')
  const output = splice().removeArrayElementAtPath(
    text,
    ['permissions', 'allow'],
    0,
  )
  expect(output).toContain('// policy note')
  const doc = asRecord(asRecord(settings.parse(output)).permissions)
  expect(doc.allow).toEqual([])
})

test('removeArrayElementAtPath removes a middle element and its trailing comma cleanly', () => {
  const text = '{ "permissions": { "allow": ["a", "b", "c"] } }'
  const output = splice().removeArrayElementAtPath(
    text,
    ['permissions', 'allow'],
    1,
  )
  const doc = asRecord(asRecord(settings.parse(output)).permissions)
  expect(doc.allow).toEqual(['a', 'c'])
})

test('removeArrayElementAtPath drops a trailing comma so the sole-element array stays valid', () => {
  const text = '{ "permissions": { "allow": ["only",] } }'
  const output = splice().removeArrayElementAtPath(
    text,
    ['permissions', 'allow'],
    0,
  )
  const doc = asRecord(asRecord(settings.parse(output)).permissions)
  expect(doc.allow).toEqual([])
})

test('removeArrayElementAtPath declines (throws) when a comment lives INSIDE the element', () => {
  // An annotated composite element cannot be removed without deleting the comment
  // inside its own span, so the primitive declines rather than eat it. The caller
  // nets the throw into a whole-operation decline (file untouched, comment safe).
  const text = '{ "permissions": { "allow": [ [1 /* inner */], "keep" ] } }'
  expect(() =>
    splice().removeArrayElementAtPath(text, ['permissions', 'allow'], 0),
  ).toThrow()
})

// The strategy driven through the REAL executor against real files, mirroring
// the executor's own test scenarios but with the production JSONC strategy.

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-jsonc-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

function run(
  operation: Partial<OwnedEntryOperation> & { rootRelativePath: string },
) {
  return executeOwnedEntryOperation(
    {
      ledgerId: 'mcp-entries:opencode',
      desiredEntries: [],
      previousHashes: {},
      strategy: opencode,
      ...operation,
    },
    rootDir,
  )
}

test('executor upserts into a real opencode.json, preserving settings and comments', () => {
  const original = `{
  // user comment
  "theme": "dark",
  "mcp": {
    "linear": { "url": "old" }
  }
}
`
  const filePath = path.join(rootDir, 'opencode.json')
  fs.writeFileSync(filePath, original)

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [{ name: 'linear', removed: false, value: { url: 'new' } }],
    previousHashes: { linear: hashCanonicalValue({ url: 'old' }) },
  })

  expect(outcome.fileResult).toBe('applied')
  const onDisk = fs.readFileSync(filePath, 'utf8')
  expect(onDisk).toContain('// user comment')
  const doc = opencode.parse(onDisk)
  expect(asRecord(doc).theme).toBe('dark')
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({ url: 'new' })
})

test('executor declines the whole surface on an unparseable file (fail closed)', () => {
  const filePath = path.join(rootDir, 'opencode.json')
  fs.writeFileSync(filePath, '{ broken ]')

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [{ name: 'linear', removed: false, value: { url: 'x' } }],
  })

  expect(outcome.fileResult).toBe('declined')
  expect(fs.readFileSync(filePath, 'utf8')).toBe('{ broken ]')
})

test('executor declines the whole surface on a duplicate-key file (fail closed)', () => {
  const filePath = path.join(rootDir, 'opencode.json')
  const original =
    '{ "mcp": { "linear": { "url": "a" }, "linear": { "url": "b" } } }'
  fs.writeFileSync(filePath, original)

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [{ name: 'linear', removed: false, value: { url: 'x' } }],
  })

  expect(outcome.fileResult).toBe('declined')
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
})

test('executor births a real opencode.json with $schema when the file is absent', () => {
  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [{ name: 'linear', removed: false, value: { url: 'u' } }],
  })

  expect(outcome.fileResult).toBe('applied')
  const doc = opencode.parse(
    fs.readFileSync(path.join(rootDir, 'opencode.json'), 'utf8'),
  )
  expect(asRecord(doc).$schema).toBe(OPENCODE_SCHEMA)
  expect(opencode.extractEntryValue(doc, 'linear')).toEqual({ url: 'u' })
})

test('executor declines a semantically-equal on-disk entry with no previous hash: the squatter is preserved, not adopted', () => {
  // The entry is on disk, key-reordered relative to the desired value, with no
  // ledger record. Even though canonicalization makes the two hash identically,
  // agentplan cannot PROVE it wrote the entry, so provenance-first ownership
  // DECLINES it (preserved, unclaimed) rather than adopting it. Value-equality
  // proves continued ownership, never initial ownership — adopting here would
  // claim a user entry a later declaration could then remove.
  const filePath = path.join(rootDir, 'opencode.json')
  const original = `{
  "mcp": {
    "linear": { "url": "u", "type": "remote" }
  }
}
`
  fs.writeFileSync(filePath, original)
  const mtime = fs.statSync(filePath).mtimeMs

  const outcome = run({
    rootRelativePath: 'opencode.json',
    desiredEntries: [
      { name: 'linear', removed: false, value: { type: 'remote', url: 'u' } },
    ],
    previousHashes: {},
  })

  // Nothing else in this operation needs a write, so the file is left untouched.
  expect(outcome.fileResult).toBe('unchanged')
  expect(outcome.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  expect(fs.statSync(filePath).mtimeMs).toBe(mtime)
  // The user's entry is preserved exactly as found.
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
})

test('root strategy: executor declines an upsert over a pre-existing user top-level key', () => {
  // The user already authored `model` at the root; agentplan holds no previous
  // hash for it. The touch-time proof fails (present + no prior hash), so the
  // entry is declined and the file is left exactly as the user wrote it.
  const filePath = path.join(rootDir, 'settings.json')
  const original = `{
  "model": "user-authored"
}
`
  fs.writeFileSync(filePath, original)

  const outcome = executeOwnedEntryOperation(
    {
      ledgerId: 'settings:test',
      rootRelativePath: 'settings.json',
      desiredEntries: [{ name: 'model', removed: false, value: 'ours' }],
      previousHashes: {},
      strategy: settings,
    },
    rootDir,
  )

  expect(outcome.entries).toMatchObject([{ name: 'model', result: 'declined' }])
  expect(fs.readFileSync(filePath, 'utf8')).toBe(original)
})
