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
    harnesses: { cursor: 'disabled' },
  })

  expect(layer).toEqual({
    instructions: [
      { pattern: 'AGENTS.md', harnesses: null, layer: 'self' },
      { pattern: 'docs/*.md', harnesses: null, layer: 'self' },
    ],
    instructionExclusions: [],
    skillSources: { global: ['g'], scoped: ['s'] },
    customAgentSources: [],
    skills: {},
    mcp: { knip: { command: 'npx' } },
    harnesses: { cursor: 'disabled' },
    harnessFiles: [],
    settings: [],
  })
})

test('configLayer extracts customAgents sources (flat, global-only)', () => {
  const layer = configLayer({
    sources: {
      // Custom-agent roots remain a flat string[]; non-string members are dropped.
      customAgents: ['.agents/agents', 42, '*/.agents/agents'],
    },
  })

  expect(layer.customAgentSources).toEqual([
    '.agents/agents',
    '*/.agents/agents',
  ])
})

test('configLayer normalizes universal and targeted instructions into one ordered shape', () => {
  const layer = configLayer(
    {
      sources: {
        instructions: [
          'AGENTS.base.md',
          { include: 'CLAUDE.overlay.md', harnesses: ['claude-code'] },
        ],
      },
    },
    'profile.jsonc',
  )

  expect(layer.instructions).toEqual([
    { pattern: 'AGENTS.base.md', harnesses: null, layer: 'profile.jsonc' },
    {
      pattern: 'CLAUDE.overlay.md',
      harnesses: ['claude-code'],
      layer: 'profile.jsonc',
    },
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
    instructionExclusions: [],
    skillSources: { global: [], scoped: [] },
    customAgentSources: [],
    skills: {},
    mcp: {},
    harnesses: {},
    harnessFiles: [],
    settings: [],
  })
})

test('configLayer extracts sources.harnessFiles tagged with the layer id, skipping malformed entries', () => {
  const layer = configLayer(
    {
      sources: {
        harnessFiles: [
          { from: 'src/statusline.sh', to: '.claude/statusline.sh' },
          { to: '.cursor/sandbox.json', drop: true },
          42, // non-object → skipped
          { from: 'x' }, // no string `to` → skipped (cannot be keyed)
          { to: '.claude/keep', from: 'y', drop: false }, // drop:false is not a tombstone
        ],
      },
    },
    'base.jsonc',
  )

  expect(layer.harnessFiles).toEqual([
    {
      to: '.claude/statusline.sh',
      from: 'src/statusline.sh',
      layer: 'base.jsonc',
    },
    { to: '.cursor/sandbox.json', drop: true, layer: 'base.jsonc' },
    { to: '.claude/keep', from: 'y', layer: 'base.jsonc' },
  ])
})

test('configLayer yields empty harnessFiles for a non-array and defaults the layer to self', () => {
  expect(configLayer({ sources: { files: 'nope' } }).harnessFiles).toEqual([])

  const selfLayer = configLayer({
    sources: { harnessFiles: [{ to: '.claude/x', from: 'y' }] },
  })
  expect(selfLayer.harnessFiles).toEqual([
    { to: '.claude/x', from: 'y', layer: 'self' },
  ])
})

test('configLayer extracts sources.settings tagged with the layer id, skipping malformed entries', () => {
  const layer = configLayer(
    {
      sources: {
        settings: [
          {
            from: 'base/.claude/settings.keys.json',
            to: '.claude/settings.json',
            keys: ['outputStyle', 'statusLine'],
          },
          // No `keys` → own-all: the entry keeps no `keys`, so the resolver
          // discovers the fragment's top-level keys.
          { from: 'base/opencode.keys.json', to: 'opencode.json' },
          // A per-key tombstone: `drop` is an array, preserved RAW.
          { to: '.codex/config.toml', drop: ['model'] },
          42, // non-object → skipped
          { from: 'x', keys: ['a'] }, // no string `to` → skipped (cannot be keyed)
          { to: '.gemini/settings.json', keys: ['ok', 7] }, // keys preserved RAW
          // A non-array `keys` passes through RAW too: it is NOT dropped, so the
          // resolver can reject the malformed shape loud instead of it silently
          // normalizing into a live own-all.
          { from: 'base/x.keys.json', to: '.vscode/settings.json', keys: 3 },
          // A non-array `drop` (a bare `true`) likewise passes through RAW so the
          // resolver rejects it, rather than it vanishing into a live own-all.
          { to: '.claude/drop-true.json', drop: true },
        ],
      },
    },
    'base.jsonc',
  )

  expect(layer.settings).toEqual([
    {
      to: '.claude/settings.json',
      from: 'base/.claude/settings.keys.json',
      keys: ['outputStyle', 'statusLine'],
      layer: 'base.jsonc',
    },
    {
      to: 'opencode.json',
      from: 'base/opencode.keys.json',
      layer: 'base.jsonc',
    },
    // `drop` is the tombstone identity: an array passes through RAW (the resolver
    // validates its members), so the tombstone reaches the fold intact.
    {
      to: '.codex/config.toml',
      drop: ['model'],
      layer: 'base.jsonc',
    },
    // `keys` is the ownership identity: a non-string member is preserved RAW here
    // (not coerced away) so the resolver can reject the malformed entry LOUD
    // rather than silently narrowing it to a valid-looking `['ok']`.
    { to: '.gemini/settings.json', keys: ['ok', 7], layer: 'base.jsonc' },
    // A non-array `keys` is preserved RAW (not dropped), so the resolver rejects
    // the malformed shape loud instead of it silently narrowing to a valid own-all.
    {
      to: '.vscode/settings.json',
      from: 'base/x.keys.json',
      keys: 3,
      layer: 'base.jsonc',
    },
    // A non-array `drop` (a bare `true`) is preserved RAW so the resolver rejects
    // it, rather than it vanishing into an entry that looks like a bad own-all.
    { to: '.claude/drop-true.json', drop: true, layer: 'base.jsonc' },
  ])
})

test('configLayer yields empty settings for a non-array and defaults the layer to self', () => {
  expect(configLayer({ sources: { settings: 'nope' } }).settings).toEqual([])

  const selfLayer = configLayer({
    sources: {
      settings: [{ to: '.claude/settings.json', from: 'base/keys.json' }],
    },
  })
  expect(selfLayer.settings).toEqual([
    { to: '.claude/settings.json', from: 'base/keys.json', layer: 'self' },
  ])
})

test('loadInheritedConfig preserves settings order and tags each base with its path', () => {
  const dir = tempDir()

  fs.writeFileSync(
    path.join(dir, 'a.json'),
    JSON.stringify({
      sources: {
        settings: [
          {
            from: 'a/keys.json',
            to: '.claude/settings.json',
            keys: ['outputStyle'],
          },
        ],
      },
    }),
  )
  fs.writeFileSync(
    path.join(dir, 'b.json'),
    JSON.stringify({
      sources: {
        settings: [{ to: '.claude/settings.json', drop: ['outputStyle'] }],
      },
    }),
  )

  const merged = loadInheritedConfig(dir, ['a.json', 'b.json'])

  expect(merged.settings).toEqual([
    {
      to: '.claude/settings.json',
      from: 'a/keys.json',
      keys: ['outputStyle'],
      layer: 'a.json',
    },
    {
      to: '.claude/settings.json',
      drop: ['outputStyle'],
      layer: 'b.json',
    },
  ])
})

test('loadInheritedConfig preserves harnessFiles order and tags each base with its path', () => {
  const dir = tempDir()

  fs.writeFileSync(
    path.join(dir, 'a.json'),
    JSON.stringify({
      sources: {
        harnessFiles: [{ from: 'a/status.sh', to: '.claude/statusline.sh' }],
      },
    }),
  )
  fs.writeFileSync(
    path.join(dir, 'b.json'),
    JSON.stringify({
      sources: { harnessFiles: [{ to: '.claude/statusline.sh', drop: true }] },
    }),
  )

  const merged = loadInheritedConfig(dir, ['a.json', 'b.json'])

  // Order is base-array order (a then b), each tagged with its own path so the
  // fold can tell them apart.
  expect(merged.harnessFiles).toEqual([
    { to: '.claude/statusline.sh', from: 'a/status.sh', layer: 'a.json' },
    { to: '.claude/statusline.sh', drop: true, layer: 'b.json' },
  ])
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

  expect(merged.instructions).toEqual([
    { pattern: 'A.md', harnesses: null, layer: 'a.json' },
    { pattern: 'B.md', harnesses: null, layer: 'b.json' },
  ])
  expect(merged.skillSources.global).toEqual(['ga'])
  expect(merged.mcp).toEqual({
    one: { url: 'https://a' },
    two: { url: 'https://b' },
  })
})

test('a later base replaces an earlier base skill key written with or without ./', () => {
  const dir = tempDir()

  fs.writeFileSync(
    path.join(dir, 'a.json'),
    JSON.stringify({ skills: { './shared/**': 'disabled', pr: 'enabled' } }),
  )
  fs.writeFileSync(
    path.join(dir, 'b.json'),
    JSON.stringify({ skills: { 'shared/**': 'enabled' } }),
  )

  expect(loadInheritedConfig(dir, ['a.json', 'b.json']).skills).toEqual({
    pr: 'enabled',
    'shared/**': 'enabled',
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
    { pattern: 'Base.md', harnesses: null, layer: 'base.json' },
  ])
})

test('loadInheritedConfig reports an error when a declared base is missing', () => {
  const dir = tempDir()
  const diagnostics: Diagnostic[] = []

  // The base is named in extends but absent on disk: its content is dropped and
  // the loss is surfaced, not swallowed.
  const merged = loadInheritedConfig(dir, 'missing.json', diagnostics)

  expect(merged.instructions).toEqual([])
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'error',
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
  expect(merged.instructions).toEqual([
    { pattern: 'Mid.md', harnesses: null, layer: 'mid.json' },
  ])
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'warning',
    code: 'config-base-truncated-extends',
    source: 'mid.json',
  })
})

test('loadInheritedConfig reports an error when a declared base is malformed', () => {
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
    severity: 'error',
    code: 'config-base-malformed-json',
    source: 'broken.json',
  })
})

test('a base whose mcp is not a server map is an error naming that base', () => {
  const dir = tempDir()
  const diagnostics: Diagnostic[] = []

  fs.writeFileSync(path.join(dir, 'base.json'), JSON.stringify({ mcp: 'bad' }))

  loadInheritedConfig(dir, 'base.json', diagnostics)

  expect(diagnostics).toEqual([
    expect.objectContaining({
      severity: 'error',
      code: 'mcp-config-invalid',
      source: 'base.json',
    }),
  ])
})

test('an invalid server in an earlier base is reported even when a later base redefines it', () => {
  const dir = tempDir()
  const diagnostics: Diagnostic[] = []

  fs.writeFileSync(
    path.join(dir, 'b1.json'),
    JSON.stringify({ mcp: { srv: { url: 'https://a', bogus: true } } }),
  )
  fs.writeFileSync(
    path.join(dir, 'b2.json'),
    JSON.stringify({ mcp: { srv: { url: 'https://b' } } }),
  )

  loadInheritedConfig(dir, ['b1.json', 'b2.json'], diagnostics)

  expect(diagnostics).toEqual([
    expect.objectContaining({
      severity: 'error',
      code: 'mcp-config-invalid',
      source: 'b1.json',
    }),
  ])
})

test('a later base may turn off a server an earlier base defines', () => {
  const dir = tempDir()
  const diagnostics: Diagnostic[] = []

  fs.writeFileSync(
    path.join(dir, 'b1.json'),
    JSON.stringify({ mcp: { srv: { url: 'https://a' } } }),
  )
  fs.writeFileSync(
    path.join(dir, 'b2.json'),
    JSON.stringify({ mcp: { srv: { enabled: false } } }),
  )

  const merged = loadInheritedConfig(dir, ['b1.json', 'b2.json'], diagnostics)

  expect(diagnostics).toEqual([])
  expect(merged.mcp).toEqual({ srv: { url: 'https://a', enabled: false } })
})

test('a base with a 1.x skill namespace or a non-string skill value is an error naming that base', () => {
  const dir = tempDir()
  const diagnostics: Diagnostic[] = []

  fs.writeFileSync(
    path.join(dir, 'base.json'),
    JSON.stringify({ skills: { 'frontend:*': 'enabled', review: 123 } }),
  )

  const merged = loadInheritedConfig(dir, 'base.json', diagnostics)

  expect(merged.skills).toEqual({})
  expect(diagnostics).toEqual([
    expect.objectContaining({
      severity: 'error',
      code: 'skill-preference-unknown-prefix',
      source: 'base.json',
    }),
    expect.objectContaining({
      severity: 'error',
      code: 'config-shape-skills',
      source: 'base.json',
      summary: expect.stringContaining('review'),
    }),
  ])
})
