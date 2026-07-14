import { expect, test } from 'vitest'

import type { OwnedEntryArtifact } from '../artifacts/ledger.ts'
import { resolveMcpOwnedEntryStrategy } from './owned-entry-resolver.ts'

function record(id: string, filePath: string): OwnedEntryArtifact {
  return { id, path: filePath, kind: 'owned-entries', entries: { a: 'h' } }
}

test('resolves the opencode record to a strategy keyed on the mcp container', () => {
  const strategy = resolveMcpOwnedEntryStrategy(
    record('mcp-entries:opencode', 'opencode.json'),
  )
  expect(strategy).toBeDefined()
  // The resolved strategy reads entries out of opencode's `mcp` container.
  const doc = strategy?.parse('{ "mcp": { "linear": { "url": "u" } } }')
  expect(strategy?.extractEntryValue(doc, 'linear')).toEqual({ url: 'u' })
})

test('resolves the gemini record to a strategy keyed on the mcpServers container', () => {
  const strategy = resolveMcpOwnedEntryStrategy(
    record('mcp-entries:gemini', '.gemini/settings.json'),
  )
  expect(strategy).toBeDefined()
  const doc = strategy?.parse('{ "mcpServers": { "gh": { "url": "u" } } }')
  expect(strategy?.extractEntryValue(doc, 'gh')).toEqual({ url: 'u' })
  // It is NOT the opencode container: reading `mcp` finds nothing.
  const wrong = strategy?.parse('{ "mcp": { "gh": { "url": "u" } } }')
  expect(strategy?.extractEntryValue(wrong, 'gh')).toBeUndefined()
})

test('resolves the codex record to a TOML strategy keyed on mcp_servers', () => {
  const strategy = resolveMcpOwnedEntryStrategy(
    record('mcp-entries:codex', '.codex/config.toml'),
  )
  expect(strategy).toBeDefined()
  // The resolved strategy reads entries out of Codex's `mcp_servers` tables.
  const doc = strategy?.parse('[mcp_servers.linear]\nurl = "u"\n')
  expect(strategy?.extractEntryValue(doc, 'linear')).toEqual({ url: 'u' })
})

test('resolves nothing for an unregistered surface id', () => {
  // A fabricated surface id no known surface claims: the fail-closed example the
  // pipeline tests use now that codex is a real TOML surface.
  expect(
    resolveMcpOwnedEntryStrategy(
      record('mcp-entries:nonexistent', 'nowhere.json'),
    ),
  ).toBeUndefined()
})

test('resolves nothing for an id without the mcp-entries prefix', () => {
  expect(
    resolveMcpOwnedEntryStrategy(record('mcp:opencode', 'opencode.json')),
  ).toBeUndefined()
})

test('resolves nothing when the record path disagrees with the known surface path', () => {
  // A tampered or stale lock pointing an opencode id at a different file must
  // not resolve: the id and path have to agree with a registered surface.
  expect(
    resolveMcpOwnedEntryStrategy(
      record('mcp-entries:opencode', 'somewhere/else.json'),
    ),
  ).toBeUndefined()
})
