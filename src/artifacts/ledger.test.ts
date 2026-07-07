import { expect, test } from 'vitest'

import {
  parseOwnedArtifacts,
  parseOwnedEntryHashes,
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
      id: 'instructions:claudeCode',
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
