import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

import type { Diagnostic } from './diagnostics.ts'
import { configLayer, loadInheritedConfig } from './declared-config.ts'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-declared-'))
}

test('configLayer extracts the declared sections, ignoring noise', () => {
  const layer = configLayer({
    sources: {
      instructions: ['AGENTS.md', 42, 'docs/*.md'],
      skills: { global: ['g'], scoped: ['s'], junk: 1 },
    },
    mcp: { knip: { command: 'npx' } },
    targets: { cursor: 'disabled' },
  })

  expect(layer).toEqual({
    instructions: ['AGENTS.md', 'docs/*.md'],
    skillSources: { global: ['g'], scoped: ['s'] },
    customAgentSources: [],
    skills: {},
    mcp: { knip: { command: 'npx' } },
    targets: { cursor: 'disabled' },
  })
})

test('configLayer extracts customAgents sources (flat, global-only)', () => {
  const layer = configLayer({
    sources: {
      // A flat string[] like sources.instructions; non-string members are dropped.
      customAgents: ['.agents/agents', 42, '*/.agents/agents'],
    },
  })

  expect(layer.customAgentSources).toEqual([
    '.agents/agents',
    '*/.agents/agents',
  ])
})

test('configLayer extracts the skill preference map', () => {
  const layer = configLayer({
    skills: { '*': 'enabled', 'frontend:*': 'disabled' },
  })

  expect(layer.skills).toEqual({ '*': 'enabled', 'frontend:*': 'disabled' })
})

test('configLayer degrades to empty sections for a non-object', () => {
  expect(configLayer(null)).toEqual({
    instructions: [],
    skillSources: { global: [], scoped: [] },
    customAgentSources: [],
    skills: {},
    mcp: {},
    targets: {},
  })
})

test('loadInheritedConfig reads and merges the extends chain', () => {
  const dir = tempDir()

  fs.writeFileSync(
    path.join(dir, 'a.json'),
    JSON.stringify({
      sources: { instructions: ['A.md'], skills: { global: ['ga'] } },
      mcp: { one: { url: 'https://a' } },
    }),
  )
  fs.writeFileSync(
    path.join(dir, 'b.json'),
    JSON.stringify({
      sources: { instructions: ['B.md'] },
      mcp: { two: { url: 'https://b' } },
    }),
  )

  const merged = loadInheritedConfig(dir, ['a.json', 'b.json'])

  expect(merged.instructions).toEqual(['A.md', 'B.md'])
  expect(merged.skillSources.global).toEqual(['ga'])
  expect(merged.mcp).toEqual({
    one: { url: 'https://a' },
    two: { url: 'https://b' },
  })
})

test('loadInheritedConfig tolerates a missing or string extends', () => {
  const dir = tempDir()

  // No file on disk: empty layer, no throw.
  expect(loadInheritedConfig(dir, 'missing.json').instructions).toEqual([])
  // No extends at all: empty layer.
  expect(loadInheritedConfig(dir, undefined).mcp).toEqual({})

  fs.writeFileSync(
    path.join(dir, 'base.json'),
    JSON.stringify({ sources: { instructions: ['Base.md'] } }),
  )
  // A bare string extends resolves the single base.
  expect(loadInheritedConfig(dir, 'base.json').instructions).toEqual([
    'Base.md',
  ])
})

test('loadInheritedConfig warns and drops content when a declared base is missing', () => {
  const dir = tempDir()
  const diagnostics: Diagnostic[] = []

  // The base is named in extends but absent on disk: its content is dropped and
  // the loss is surfaced, not swallowed.
  const merged = loadInheritedConfig(dir, 'missing.json', diagnostics)

  expect(merged.instructions).toEqual([])
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'warning',
    code: 'config-base-not-found',
    source: 'missing.json',
  })
})

test('loadInheritedConfig warns when a declared base itself declares extends', () => {
  const dir = tempDir()
  const diagnostics: Diagnostic[] = []

  // A base with its own `extends` reaches only one level deep: the inner chain
  // is silently dropped. The base's own sections still load; only its
  // grandparent is lost, and that loss must be surfaced.
  fs.writeFileSync(
    path.join(dir, 'mid.json'),
    JSON.stringify({
      extends: 'grand.json',
      sources: { instructions: ['Mid.md'] },
    }),
  )

  const merged = loadInheritedConfig(dir, 'mid.json', diagnostics)

  // The base's own content is inherited; only its inner extends is dropped.
  expect(merged.instructions).toEqual(['Mid.md'])
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'warning',
    code: 'config-base-truncated-extends',
    source: 'mid.json',
  })
})

test('loadInheritedConfig warns and drops content when a declared base is malformed', () => {
  const dir = tempDir()
  const diagnostics: Diagnostic[] = []

  // The base exists but is not valid JSONC. It must not parse to a partial
  // value or be silently ignored: the inherited content is dropped and the
  // parse failure is reported with the path.
  fs.writeFileSync(
    path.join(dir, 'broken.json'),
    '{ "sources": { "instructions": ["X.md"] }', // missing closing brace
  )

  const merged = loadInheritedConfig(dir, 'broken.json', diagnostics)

  expect(merged.instructions).toEqual([])
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'warning',
    code: 'config-base-malformed-json',
    source: 'broken.json',
  })
})
