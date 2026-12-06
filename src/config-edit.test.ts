import { expect, test } from 'vitest'

import { parse } from './vendor/jsonc-parser.mjs'
import { editConfig } from './config-edit.ts'

const base = `{
  // keep me
  "skills": {
    "*": "enabled" // and me
  }
}
`

test('skill.set inserts a preference, preserving comments', () => {
  const result = editConfig(base, {
    kind: 'skill.set',
    key: 'frontend/.agents/skills/demo',
    state: 'disabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toContain('keep me')
  expect(result.text).toContain('// and me')
  expect(result.text).toContain('"frontend/.agents/skills/demo": "disabled"')
  expect(result.changed).toBe(true)
})

test('skill.set replaces an existing value in place', () => {
  const result = editConfig(base, {
    kind: 'skill.set',
    key: '*',
    state: 'disabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toMatch(/"\*":\s*"disabled"/)
  expect(result.text).not.toMatch(/"\*":\s*"enabled"/)
})

test('skill.unset removes a preference key', () => {
  const withKey = editConfig(base, {
    kind: 'skill.set',
    key: 'frontend/.agents/skills/demo',
    state: 'disabled',
  })

  expect(withKey.ok).toBe(true)
  if (!withKey.ok) return
  const removed = editConfig(withKey.text, {
    kind: 'skill.unset',
    key: 'frontend/.agents/skills/demo',
  })

  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(removed.text).not.toContain('frontend/.agents/skills/demo')
  expect(removed.text).toContain('keep me')
})

test('skillset.set writes a skillset: key', () => {
  const result = editConfig(base, {
    kind: 'skillset.set',
    name: 'product-web',
    state: 'enabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toContain('"skillset:product-web": "enabled"')
})

test('harness.set creates the harnesses section when absent', () => {
  const result = editConfig(base, {
    kind: 'harness.set',
    harnessId: 'cursor',
    state: 'disabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toMatch(/"harnesses":\s*\{[\s\S]*"cursor":\s*"disabled"/)
})

test('harness.unset removes the gate key, reverting to inherit', () => {
  const withGate = editConfig(base, {
    kind: 'harness.set',
    harnessId: 'cursor',
    state: 'disabled',
  })

  expect(withGate.ok).toBe(true)
  if (!withGate.ok) return
  const reset = editConfig(withGate.text, {
    kind: 'harness.unset',
    harnessId: 'cursor',
  })

  expect(reset.ok).toBe(true)
  if (!reset.ok) return
  expect(reset.text).not.toContain('cursor')
  expect(reset.text).toContain('keep me')
})

test('rejects an unknown harness id', () => {
  const result = editConfig(base, {
    kind: 'harness.set',
    harnessId: 'nope',
    state: 'enabled',
  })

  expect(result).toEqual({ ok: false, error: 'Unknown harness: nope' })
})

test('skill.set rejects a key with a namespace and names its replacement', () => {
  expect(
    editConfig(base, {
      kind: 'skill.set',
      key: 'frontend:*',
      state: 'enabled',
    }),
  ).toEqual({
    ok: false,
    error:
      'Skill key "frontend:*" has the unknown prefix "frontend:"; a skill key is a name, a path from the project root, or skillset:<name>. agentplan 2.0 removed skill namespaces; use "frontend/**". To upgrade the whole project, run agentplan docs migrating-to-2.0 and follow its steps. Commit first: the first generate overwrites hand edits to generated files',
  })
})

test('skill.unset removes a key with a namespace, which generate rejects', () => {
  const withKey = '{\n  "skills": {\n    "frontend:*": "disabled"\n  }\n}\n'
  const removed = editConfig(withKey, {
    kind: 'skill.unset',
    key: 'frontend:*',
  })

  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(removed.text).not.toContain('frontend:*')
})

test('rejects an invalid skill key without touching the text', () => {
  const result = editConfig(base, {
    kind: 'skill.set',
    key: 'bad key with spaces',
    state: 'enabled',
  })

  expect(result.ok).toBe(false)
})

test('mcp.set adds a server, mcp.remove deletes it, comments preserved', () => {
  const added = editConfig(base, {
    kind: 'mcp.set',
    name: 'github',
    server: { url: 'https://api.example.com' },
  })

  expect(added.ok).toBe(true)
  if (!added.ok) return
  expect(added.text).toContain('"github"')
  expect(added.text).toContain('https://api.example.com')
  expect(added.text).toContain('keep me')

  const removed = editConfig(added.text, { kind: 'mcp.remove', name: 'github' })

  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(removed.text).not.toContain('github')
})

test('mcp.enable writes a suppress stub for an inherited server', () => {
  const result = editConfig(base, {
    kind: 'mcp.enable',
    name: 'internal-search',
    enabled: false,
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toMatch(
    /"internal-search":\s*\{[\s\S]*"enabled":\s*false/,
  )
})

test('source.skill.add appends, is idempotent, and remove deletes', () => {
  const added = editConfig(base, {
    kind: 'source.skill.add',
    exposure: 'global',
    path: 'my-skills',
  })

  expect(added.ok).toBe(true)
  if (!added.ok) return
  expect(added.text).toContain('"my-skills"')

  const again = editConfig(added.text, {
    kind: 'source.skill.add',
    exposure: 'global',
    path: 'my-skills',
  })

  expect(again.ok).toBe(true)
  if (!again.ok) return
  expect((again.text.match(/my-skills/g) ?? []).length).toBe(1)

  const removed = editConfig(added.text, {
    kind: 'source.skill.remove',
    exposure: 'global',
    path: 'my-skills',
  })

  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(removed.text).not.toContain('my-skills')
})

test('source.instruction.add appends a pattern', () => {
  const result = editConfig(base, {
    kind: 'source.instruction.add',
    pattern: 'docs/**/*.md',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toContain('docs/**/*.md')
})

test('source.instruction add and remove preserve a bridge-only entry as one value', () => {
  const added = editConfig(base, {
    kind: 'source.instruction.add',
    pattern: 'CLAUDE.overlay.md',
    harnesses: ['claude-code'],
  })

  expect(added.ok).toBe(true)
  if (!added.ok) return
  expect(added.text).toContain('"include": "CLAUDE.overlay.md"')
  expect(added.text).toContain('"harnesses"')
  expect(added.text).toContain('"claude-code"')

  const removed = editConfig(added.text, {
    kind: 'source.instruction.remove',
    pattern: 'CLAUDE.overlay.md',
    harnesses: ['claude-code'],
  })

  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(removed.text).not.toContain('CLAUDE.overlay.md')
})

test('source.instruction matches targeted entries semantically across property and target order', () => {
  const config = `{
    "sources": {
      "instructions": [
        { "harnesses": ["gemini", "claude-code"], "include": "overlay.md" }
      ]
    }
  }`

  const duplicate = editConfig(config, {
    kind: 'source.instruction.add',
    pattern: 'overlay.md',
    harnesses: ['claude-code', 'gemini'],
  })
  expect(duplicate).toEqual({ ok: true, text: config, changed: false })

  const removed = editConfig(config, {
    kind: 'source.instruction.remove',
    pattern: 'overlay.md',
    harnesses: ['claude-code', 'gemini'],
  })
  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(removed.text).not.toContain('overlay.md')
})

test('removing one included pattern keeps the other patterns and exclusions', () => {
  const config =
    '{"sources":{"instructions":[{"include":["a.md","b.md"]},{"exclude":["a.md"]}]}}'

  const duplicate = editConfig(config, {
    kind: 'source.instruction.add',
    pattern: 'b.md',
  })
  expect(duplicate).toEqual({ ok: true, text: config, changed: false })

  const removed = editConfig(config, {
    kind: 'source.instruction.remove',
    pattern: 'a.md',
  })
  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(JSON.parse(removed.text).sources.instructions).toEqual([
    { include: ['b.md'] },
    { exclude: ['a.md'] },
  ])
})

test('removing a repeated instruction pattern removes all includes for that audience', () => {
  const config = JSON.stringify({
    sources: {
      instructions: [
        { include: ['a.md', 'b.md', 'a.md'] },
        { include: ['a.md', 'a.md'] },
        'a.md',
        { include: 'a.md', harnesses: ['claude-code'] },
      ],
    },
  })

  const result = editConfig(config, {
    kind: 'source.instruction.remove',
    pattern: 'a.md',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(JSON.parse(result.text).sources.instructions).toEqual([
    { include: ['b.md'] },
    { include: 'a.md', harnesses: ['claude-code'] },
  ])
})

test('source.instruction.add rejects empty, duplicate, and non-bridge harnesses', () => {
  expect(
    editConfig(base, {
      kind: 'source.instruction.add',
      pattern: 'x.md',
      harnesses: [],
    }).ok,
  ).toBe(false)
  expect(
    editConfig(base, {
      kind: 'source.instruction.add',
      pattern: 'x.md',
      harnesses: ['claude-code', 'claude-code'],
    }).ok,
  ).toBe(false)
  expect(
    editConfig(base, {
      kind: 'source.instruction.add',
      pattern: 'x.md',
      harnesses: ['codex'],
    }).ok,
  ).toBe(false)
})

test('rejects an invalid server name', () => {
  const result = editConfig(base, {
    kind: 'mcp.set',
    name: 'bad name',
    server: {},
  })

  expect(result).toEqual({ ok: false, error: 'Invalid server name: bad name' })
})

const withSecretServer = `{
  "mcp": {
    "knip": {
      "command": "npx",
      "args": ["-y", "knip-mcp"],
      "env": {
        "KNIP_TOKEN": "super-secret"
      }
    }
  }
}
`

test('mcp.edit changes command without touching the secret env value', () => {
  const result = editConfig(withSecretServer, {
    kind: 'mcp.edit',
    name: 'knip',
    changes: { command: 'bunx', args: ['knip-mcp', '--strict'] },
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toContain('"command": "bunx"')
  expect(result.text).toContain('--strict')
  // The secret survives because mcp.edit never rewrites the whole server.
  expect(result.text).toContain('"KNIP_TOKEN": "super-secret"')
})

test('mcp.edit adds a new env key and removes another, value-blind', () => {
  const result = editConfig(withSecretServer, {
    kind: 'mcp.edit',
    name: 'knip',
    changes: { env: { KNIP_TOKEN: null, KNIP_MODE: 'ci' } },
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).not.toContain('KNIP_TOKEN')
  expect(result.text).toContain('"KNIP_MODE": "ci"')
})

test('mcp.edit clears a field when set to null', () => {
  const result = editConfig(withSecretServer, {
    kind: 'mcp.edit',
    name: 'knip',
    changes: { args: null },
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).not.toContain('knip-mcp')
  expect(result.text).toContain('"command": "npx"')
})

test('config.reset removes every override but keeps extends and $schema', () => {
  const config = `{
  // header comment stays
  "$schema": "./schema.json",
  "extends": "base.json",
  "skills": { "frontend:*": "disabled" },
  "harnesses": { "cursor": "disabled" },
  "mcp": { "knip": { "command": "npx" } },
  "sources": { "instructions": ["docs/*.md"] }
}
`

  const result = editConfig(config, { kind: 'config.reset' })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toContain('header comment stays')
  expect(result.text).toContain('"$schema"')
  expect(result.text).toContain('"extends": "base.json"')
  expect(result.text).not.toContain('frontend')
  expect(result.text).not.toContain('cursor')
  expect(result.text).not.toContain('knip')
  expect(result.text).not.toContain('docs/*.md')
  expect(result.changed).toBe(true)
})

test('config.reset keeps the sources the dashboard does not manage', () => {
  const config = `{
  "extends": "base.json",
  "sources": {
    "skills": { "project": ["skills"] },
    "instructions": ["docs/*.md"],
    "harnessFiles": { "claude": ["CLAUDE.local.md"] },
    "settings": ["settings/base.json"],
    "customAgents": ["agents"]
  }
}
`

  const result = editConfig(config, { kind: 'config.reset' })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(parse(result.text)).toEqual({
    extends: 'base.json',
    sources: {
      harnessFiles: { claude: ['CLAUDE.local.md'] },
      settings: ['settings/base.json'],
      customAgents: ['agents'],
    },
  })
})

test('config.reset on an already-clean config is a no-op', () => {
  const result = editConfig('{\n  "extends": "base.json"\n}\n', {
    kind: 'config.reset',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.changed).toBe(false)
})

test('mcp.edit rejects an empty env key', () => {
  const result = editConfig(withSecretServer, {
    kind: 'mcp.edit',
    name: 'knip',
    changes: { env: { '': 'x' } },
  })

  expect(result).toEqual({ ok: false, error: 'Empty env key' })
})

test('skill.set updates the existing key that spells the same path with ./', () => {
  const result = editConfig(`{ "skills": { "./skills/review": "disabled" } }`, {
    kind: 'skill.set',
    key: 'skills/review',
    state: 'enabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(JSON.parse(result.text)).toEqual({
    skills: { './skills/review': 'enabled' },
  })
})

test('skill.unset removes every spelling of the same path key', () => {
  const result = editConfig(
    `{ "skills": { "./skills/review": "disabled", "skills/review": "enabled", "pr": "enabled" } }`,
    { kind: 'skill.unset', key: 'skills/review' },
  )

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(JSON.parse(result.text)).toEqual({ skills: { pr: 'enabled' } })
})
