import { expect, test } from 'vitest'
import { parseReleaseManifestJson } from './release-manifest.ts'

test('parses a well-formed manifest with cli asset and sha256', () => {
  const manifest = parseReleaseManifestJson(
    JSON.stringify({
      version: '1.2.3',
      tag: 'agentplan@1.2.3',
      commit: 'abc123',
      cli: {
        asset: 'agentplan-1.2.3.tgz',
        sha256: 'a'.repeat(64),
        size: 12345,
      },
    }),
  )

  // The manifest's `tag` carries bumpy's full `agentplan@<version>` release
  // tag, but `version` must stay the clean, prefix-free string used in asset
  // names and install paths.
  expect(manifest.version).toBe('1.2.3')
  expect(manifest.tag).toBe('agentplan@1.2.3')
  expect(manifest.commit).toBe('abc123')
  expect(manifest.cli?.asset).toBe('agentplan-1.2.3.tgz')
  expect(manifest.cli?.sha256).toBe('a'.repeat(64))
})

test('accepts a manifest without optional commit or cli fields', () => {
  const manifest = parseReleaseManifestJson(
    JSON.stringify({ version: '0.1.0', tag: 'agentplan@0.1.0' }),
  )

  expect(manifest.version).toBe('0.1.0')
  expect(manifest.commit).toBeUndefined()
  expect(manifest.cli).toBeUndefined()
})

test('rejects a manifest missing the required version', () => {
  expect(() =>
    parseReleaseManifestJson(JSON.stringify({ tag: 'agentplan@1.0.0' })),
  ).toThrow(/version/)
})

test('rejects a non-object manifest', () => {
  expect(() => parseReleaseManifestJson(JSON.stringify([1, 2, 3]))).toThrow(
    /JSON object/,
  )
})

test('rejects an empty cli.asset string', () => {
  expect(() =>
    parseReleaseManifestJson(
      JSON.stringify({
        version: '1.0.0',
        tag: 'agentplan@1.0.0',
        cli: { asset: '' },
      }),
    ),
  ).toThrow(/cli\.asset/)
})
