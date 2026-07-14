import { expect, test } from 'vitest'

import type { OwnedEntryArtifact } from '../artifacts/ledger.ts'
import { resolveSettingsOwnedEntryStrategy } from './settings-resolver.ts'

function record(id: string, filePath: string): OwnedEntryArtifact {
  return { id, path: filePath, kind: 'owned-entries', entries: { theme: 'h' } }
}

test('resolves an opencode settings record to a JSON root strategy', () => {
  const strategy = resolveSettingsOwnedEntryStrategy(
    record('settings-entries:opencode', 'opencode.json'),
  )
  expect(strategy).toBeDefined()
  expect(strategy?.containerPath).toEqual([])
  // A root strategy reads top-level keys directly.
  const doc = strategy?.parse('{ "theme": "dark" }')
  expect(strategy?.extractEntryValue(doc, 'theme')).toBe('dark')
})

test('resolves a codex settings record to a TOML root strategy', () => {
  const strategy = resolveSettingsOwnedEntryStrategy(
    record('settings-entries:codex', '.codex/config.toml'),
  )
  expect(strategy).toBeDefined()
  const doc = strategy?.parse('model = "gpt-5"\n')
  expect(strategy?.extractEntryValue(doc, 'model')).toBe('gpt-5')
})

test('resolves nothing for an id without the settings-entries prefix', () => {
  expect(
    resolveSettingsOwnedEntryStrategy(
      record('mcp-entries:opencode', 'opencode.json'),
    ),
  ).toBeUndefined()
})

test('resolves nothing for an unregistered surface id', () => {
  expect(
    resolveSettingsOwnedEntryStrategy(
      record('settings-entries:nonexistent', 'nowhere.json'),
    ),
  ).toBeUndefined()
})

test('resolves nothing when the record path disagrees with the known surface path', () => {
  // A tampered or stale lock pointing an opencode settings id at a different file
  // must not resolve: id and path have to agree with a registered surface.
  expect(
    resolveSettingsOwnedEntryStrategy(
      record('settings-entries:opencode', 'somewhere/else.json'),
    ),
  ).toBeUndefined()
})
