import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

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
    customAgentSources: { global: [] },
    skills: {},
    mcp: { knip: { command: 'npx' } },
    targets: { cursor: 'disabled' },
  })
})

test('configLayer extracts customAgents sources (global-only)', () => {
  const layer = configLayer({
    sources: {
      customAgents: {
        global: ['.agents/agents', '*/.agents/agents'],
        // A `scoped` key is not part of the custom-agents shape; it is dropped
        // here and rejected by the custom-agents config validator.
        scoped: ['ignored'],
      },
    },
  })
  expect(layer.customAgentSources).toEqual({
    global: ['.agents/agents', '*/.agents/agents'],
  })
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
    customAgentSources: { global: [] },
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
