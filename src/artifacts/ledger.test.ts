import { expect, test } from 'vitest'

import {
  parseOwnedArrayEntryPaths,
  parseOwnedArtifacts,
  parseOwnedEntryHashes,
  serializeOwnedArrayEntryRecord,
  serializeOwnedEntryRecord,
} from './ledger.ts'

test('parses an owned-entry record with a server-name to hash proof map', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'mcp-entries:opencode',
      path: 'opencode.json',
      kind: 'owned-entries',
      entries: { linear: 'hash-linear', github: 'hash-github' },
    },
  ])

  expect(records).toEqual([
    {
      id: 'mcp-entries:opencode',
      path: 'opencode.json',
      kind: 'owned-entries',
      entries: { linear: 'hash-linear', github: 'hash-github' },
    },
  ])
})

test('round-trips a serialized owned-entry record back through the parser', () => {
  const serialized = serializeOwnedEntryRecord({
    id: 'mcp-entries:gemini',
    path: '.gemini/settings.json',
    entries: { github: 'hash-github', linear: 'hash-linear' },
  })

  const [parsed] = parseOwnedArtifacts([serialized])

  expect(parsed).toEqual(serialized)
})

test('serializes the proof map with server names sorted for a stable lock diff', () => {
  const serialized = serializeOwnedEntryRecord({
    id: 'mcp-entries:opencode',
    path: 'opencode.json',
    entries: { zeta: 'z', alpha: 'a', mid: 'm' },
  })

  expect(Object.keys(serialized.entries)).toEqual(['alpha', 'mid', 'zeta'])
})

test('drops an owned-entry record whose proof map is empty', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'mcp-entries:opencode',
      path: 'opencode.json',
      kind: 'owned-entries',
      entries: {},
    },
  ])

  expect(records).toEqual([])
})

test('drops an owned-entry record whose proof field is missing', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'mcp-entries:opencode',
      path: 'opencode.json',
      kind: 'owned-entries',
    },
  ])

  expect(records).toEqual([])
})

test('drops an owned-entry record with a non-string hash value', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'mcp-entries:opencode',
      path: 'opencode.json',
      kind: 'owned-entries',
      entries: { linear: 'hash-linear', github: 42 },
    },
  ])

  // A partially-parseable proof map cannot be trusted, so the whole record is
  // declined rather than silently keeping only the valid half.
  expect(records).toEqual([])
})

test('drops an owned-entry record whose path escapes the workspace root', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'mcp-entries:opencode',
      path: '../evil.json',
      kind: 'owned-entries',
      entries: { linear: 'hash-linear' },
    },
  ])

  expect(records).toEqual([])
})

test('parses owned-entry records alongside file and symlink records', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'instructions:claude-code',
      path: 'CLAUDE.md',
      kind: 'file',
      contentHash: 'aaa',
    },
    {
      id: 'mcp-entries:opencode',
      path: 'opencode.json',
      kind: 'owned-entries',
      entries: { linear: 'hash-linear' },
    },
    {
      id: 'skill:example',
      path: '.agents/skills/example',
      kind: 'symlink',
      linkTarget: '../../source/example',
    },
  ])

  expect(records).toHaveLength(3)
  expect(records[1]).toEqual({
    id: 'mcp-entries:opencode',
    path: 'opencode.json',
    kind: 'owned-entries',
    entries: { linear: 'hash-linear' },
  })
})

test('parseOwnedEntryHashes rejects a non-record proof value', () => {
  expect(parseOwnedEntryHashes('not-a-map')).toBeUndefined()
  expect(parseOwnedEntryHashes(['linear'])).toBeUndefined()
  expect(parseOwnedEntryHashes(undefined)).toBeUndefined()
})

test('parses an owned-array-entries record with a path to KIND-tagged hash proof', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'settings-array:claude-code',
      path: '.claude/settings.json',
      kind: 'owned-array-entries',
      paths: {
        '["permissions","allow"]': {
          kind: 'array',
          hashes: ['hash-a', 'hash-b'],
        },
      },
    },
  ])

  expect(records).toEqual([
    {
      id: 'settings-array:claude-code',
      path: '.claude/settings.json',
      kind: 'owned-array-entries',
      paths: {
        '["permissions","allow"]': {
          kind: 'array',
          hashes: ['hash-a', 'hash-b'],
        },
      },
    },
  ])
})

test('parseOwnedArrayEntryPaths declines a non-record, an empty map, and a non-string hash', () => {
  const path = '["permissions","allow"]'
  expect(parseOwnedArrayEntryPaths('not-a-map')).toBeUndefined()
  expect(parseOwnedArrayEntryPaths({})).toBeUndefined()
  // A bare array value (no kind tag), or a hash list with a non-string member,
  // poisons the record.
  expect(parseOwnedArrayEntryPaths({ [path]: ['a', 'b'] })).toBeUndefined()
  expect(
    parseOwnedArrayEntryPaths({ [path]: { kind: 'array', hashes: 'no' } }),
  ).toBeUndefined()
  expect(
    parseOwnedArrayEntryPaths({ [path]: { kind: 'array', hashes: ['ok', 7] } }),
  ).toBeUndefined()
  // A well-formed, canonical, KIND-tagged record parses.
  expect(
    parseOwnedArrayEntryPaths({
      [path]: { kind: 'array', hashes: ['a', 'b'] },
    }),
  ).toEqual({ [path]: { kind: 'array', hashes: ['a', 'b'] } })
  // A scalar path with a single whole-value hash parses.
  expect(
    parseOwnedArrayEntryPaths({ [path]: { kind: 'scalar', hashes: ['a'] } }),
  ).toEqual({ [path]: { kind: 'scalar', hashes: ['a'] } })
})

test('parseOwnedArrayEntryPaths rejects a bad or missing kind, and a scalar with more than one hash', () => {
  const path = '["permissions","allow"]'
  // A missing kind, or a kind that is not exactly `array`/`scalar`, poisons it.
  expect(
    parseOwnedArrayEntryPaths({ [path]: { hashes: ['a'] } }),
  ).toBeUndefined()
  expect(
    parseOwnedArrayEntryPaths({ [path]: { kind: 'object', hashes: ['a'] } }),
  ).toBeUndefined()
  // A scalar proves a WHOLE value, so it must carry exactly one hash; two is a
  // kind/count contradiction and the whole record is declined.
  expect(
    parseOwnedArrayEntryPaths({
      [path]: { kind: 'scalar', hashes: ['a', 'b'] },
    }),
  ).toBeUndefined()
  // The same rejection at the record level (a forged mismatched record).
  expect(
    parseOwnedArtifacts([
      {
        id: 'settings-array:claude-code',
        path: '.claude/settings.json',
        kind: 'owned-array-entries',
        paths: { [path]: { kind: 'scalar', hashes: ['a', 'b'] } },
      },
    ]),
  ).toEqual([])
})

test('parseOwnedArrayEntryPaths rejects an empty-hash path (no authority to delete a key)', () => {
  // The lenient `[].every(...)` used to accept this as authority; an empty hash
  // list proves nothing agentplan owns, so the whole record is declined.
  expect(
    parseOwnedArrayEntryPaths({
      '["permissions","allow"]': { kind: 'array', hashes: [] },
    }),
  ).toBeUndefined()
  // The same at the record level: a forged empty-hash record parses to nothing.
  expect(
    parseOwnedArtifacts([
      {
        id: 'settings-array:claude-code',
        path: '.claude/settings.json',
        kind: 'owned-array-entries',
        paths: { '["permissions","allow"]': { kind: 'array', hashes: [] } },
      },
    ]),
  ).toEqual([])
})

test('parseOwnedArrayEntryPaths rejects a non-canonical or non-array path key', () => {
  const proof = { kind: 'array', hashes: ['h'] }
  // A bare string that is not a JSON array (would throw on JSON.parse).
  expect(parseOwnedArrayEntryPaths({ p: proof })).toBeUndefined()
  // A JSON scalar, not an array.
  expect(parseOwnedArrayEntryPaths({ '"permissions"': proof })).toBeUndefined()
  // A JSON array with a non-string segment.
  expect(parseOwnedArrayEntryPaths({ '["a",1]': proof })).toBeUndefined()
  // A non-canonical encoding of the same array (extra spaces) is rejected even
  // though it parses, so a second spelling can never alias one path.
  expect(
    parseOwnedArrayEntryPaths({ '["permissions", "allow"]': proof }),
  ).toBeUndefined()
  // An empty path array names no key.
  expect(parseOwnedArrayEntryPaths({ '[]': proof })).toBeUndefined()
})

test('parseOwnedArrayEntryPaths rejects a duplicate or empty-string hash', () => {
  expect(
    parseOwnedArrayEntryPaths({
      '["permissions","allow"]': { kind: 'array', hashes: ['h', 'h'] },
    }),
  ).toBeUndefined()
  expect(
    parseOwnedArrayEntryPaths({
      '["permissions","allow"]': { kind: 'array', hashes: ['h', ''] },
    }),
  ).toBeUndefined()
})

test('a valid owned-array-entries record round-trips through the parser', () => {
  const record = serializeOwnedArrayEntryRecord({
    id: 'settings-array:claude-code',
    path: '.claude/settings.json',
    paths: {
      '["permissions","allow"]': {
        kind: 'array',
        hashes: ['hash-b', 'hash-a'],
      },
    },
  })
  const [parsed] = parseOwnedArtifacts([record])
  expect(parsed).toEqual(record)
})

test('serializeOwnedArrayEntryRecord sorts path keys and each element-hash set', () => {
  const record = serializeOwnedArrayEntryRecord({
    id: 'settings-array:claude-code',
    path: '.claude/settings.json',
    paths: {
      '["permissions","deny"]': { kind: 'array', hashes: ['z', 'a'] },
      '["permissions","allow"]': { kind: 'array', hashes: ['m', 'b'] },
    },
  })

  expect(record).toEqual({
    id: 'settings-array:claude-code',
    path: '.claude/settings.json',
    kind: 'owned-array-entries',
    paths: {
      '["permissions","allow"]': { kind: 'array', hashes: ['b', 'm'] },
      '["permissions","deny"]': { kind: 'array', hashes: ['a', 'z'] },
    },
  })
  // Object key order is deterministic (paths sorted).
  expect(Object.keys(record.paths)).toEqual([
    '["permissions","allow"]',
    '["permissions","deny"]',
  ])
})

test('round-trips a harness-file record carrying its exec flag', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'harness-file:.claude/statusline.sh',
      path: '.claude/statusline.sh',
      kind: 'harness-file',
      contentHash: 'hash-statusline',
      executable: true,
    },
  ])

  expect(records).toEqual([
    {
      id: 'harness-file:.claude/statusline.sh',
      path: '.claude/statusline.sh',
      kind: 'harness-file',
      contentHash: 'hash-statusline',
      executable: true,
    },
  ])
})

test('drops a harness-file record missing its executable flag', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'harness-file:.cursor/sandbox.json',
      path: '.cursor/sandbox.json',
      kind: 'harness-file',
      contentHash: 'hash-sandbox',
    },
  ])

  // A harness-file record needs both proofs (content hash + exec bit); a missing
  // exec flag drops it, the same authority-or-nothing discipline as other kinds.
  expect(records).toEqual([])
})

test('drops a harness-file record whose contentHash is not a string', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'harness-file:.cursor/sandbox.json',
      path: '.cursor/sandbox.json',
      kind: 'harness-file',
      contentHash: 42,
      executable: false,
    },
  ])

  expect(records).toEqual([])
})

test('still drops a record whose kind this reader does not know', () => {
  const records = parseOwnedArtifacts([
    {
      id: 'mystery:thing',
      path: 'thing.bin',
      kind: 'future-kind',
      whatever: true,
    },
  ])

  expect(records).toEqual([])
})
