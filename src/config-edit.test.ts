import { expect, test } from 'vitest'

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
    key: 'frontend:demo',
    state: 'disabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toContain('keep me')
  expect(result.text).toContain('// and me')
  expect(result.text).toContain('"frontend:demo": "disabled"')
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
    key: 'frontend:demo',
    state: 'disabled',
  })

  expect(withKey.ok).toBe(true)
  if (!withKey.ok) return
  const removed = editConfig(withKey.text, {
    kind: 'skill.unset',
    key: 'frontend:demo',
  })

  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(removed.text).not.toContain('frontend:demo')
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

test('target.set creates the targets section when absent', () => {
  const result = editConfig(base, {
    kind: 'target.set',
    agentId: 'cursor',
    state: 'disabled',
  })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.text).toMatch(/"targets":\s*\{[\s\S]*"cursor":\s*"disabled"/)
})

test('target.unset removes the gate key, reverting to inherit', () => {
  const withGate = editConfig(base, {
    kind: 'target.set',
    agentId: 'cursor',
    state: 'disabled',
  })

  expect(withGate.ok).toBe(true)
  if (!withGate.ok) return
  const reset = editConfig(withGate.text, {
    kind: 'target.unset',
    agentId: 'cursor',
  })

  expect(reset.ok).toBe(true)
  if (!reset.ok) return
  expect(reset.text).not.toContain('cursor')
  expect(reset.text).toContain('keep me')
})

test('rejects an unknown agent id', () => {
  const result = editConfig(base, {
    kind: 'target.set',
    agentId: 'nope',
    state: 'enabled',
  })

  expect(result).toEqual({ ok: false, error: 'Unknown agent: nope' })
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

test('source.instruction add and remove preserve a targeted entry as one value', () => {
  const added = editConfig(base, {
    kind: 'source.instruction.add',
    pattern: 'CLAUDE.overlay.md',
    targets: ['claudeCode'],
  })

  expect(added.ok).toBe(true)
  if (!added.ok) return
  expect(added.text).toContain('"include": "CLAUDE.overlay.md"')
  expect(added.text).toContain('"targets"')
  expect(added.text).toContain('"claudeCode"')

  const removed = editConfig(added.text, {
    kind: 'source.instruction.remove',
    pattern: 'CLAUDE.overlay.md',
    targets: ['claudeCode'],
  })

  expect(removed.ok).toBe(true)
  if (!removed.ok) return
  expect(removed.text).not.toContain('CLAUDE.overlay.md')
})

test('source.instruction matches targeted entries semantically across property and target order', () => {
  const config = `{
    "sources": {
      "instructions": [
        { "targets": ["gemini", "claudeCode"], "include": "overlay.md" }
      ]
    }
  }`

  const duplicate = editConfig(config, {
    kind: 'source.instruction.add',
    pattern: 'overlay.md',
    targets: ['claudeCode', 'gemini'],
  })
  expect(duplicate).toEqual({ ok: true, text: config, changed: false })

  const removed = editConfig(config, {
    kind: 'source.instruction.remove',
    pattern: 'overlay.md',
    targets: ['claudeCode', 'gemini'],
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
        { include: 'a.md', targets: ['claudeCode'] },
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
    { include: 'a.md', targets: ['claudeCode'] },
  ])
})

test('source.instruction.add rejects empty, duplicate, and non-bridge targets', () => {
  expect(
    editConfig(base, {
      kind: 'source.instruction.add',
      pattern: 'x.md',
      targets: [],
    }).ok,
  ).toBe(false)
  expect(
    editConfig(base, {
      kind: 'source.instruction.add',
      pattern: 'x.md',
      targets: ['claudeCode', 'claudeCode'],
    }).ok,
  ).toBe(false)
  expect(
    editConfig(base, {
      kind: 'source.instruction.add',
      pattern: 'x.md',
      targets: ['codex'],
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
  "targets": { "cursor": "disabled" },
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
