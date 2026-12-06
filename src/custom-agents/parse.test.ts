import { expect, test } from 'vitest'

import { parseCanonicalAgent } from './parse.ts'

function agentFile(frontmatter: string, body: string): string {
  return `---\n${frontmatter}\n---\n${body}\n`
}

test('parses a minimal agent with required name, description, and body', () => {
  const result = parseCanonicalAgent(
    agentFile('name: scout\ndescription: Fast recon', 'You are scout.'),
    '.agents/agents/scout.md',
  )

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.agent.name).toBe('scout')
  expect(result.agent.description).toBe('Fast recon')
  expect(result.agent.body.trim()).toBe('You are scout.')
  expect(result.agent.sourcePath).toBe('.agents/agents/scout.md')
})

test('parses the portable optional field readonly with the correct type', () => {
  const result = parseCanonicalAgent(
    agentFile('name: rev\ndescription: Reviewer\nreadonly: true', 'Body.'),
    'rev.md',
  )

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.agent.readonly).toBe(true)
})

test('rejects an invalid readonly value instead of silently dropping the restriction', () => {
  // `readonly` is the only capability restriction. A non-exact value (a YAML
  // truthy like `yes`, a trailing comment, a typo) must be a hard error: if it
  // were ignored, the agent would render unrestricted while the author believed
  // it was restricted.
  for (const bad of ['yes', 'TRUE', 'true # restricted', '1']) {
    const result = parseCanonicalAgent(
      agentFile(`name: rev\ndescription: Reviewer\nreadonly: ${bad}`, 'Body.'),
      'rev.md',
    )

    expect(result.ok, `readonly: ${bad}`).toBe(false)
    if (result.ok) continue
    expect(result.diagnostics.map((d) => d.code)).toContain(
      'custom-agent-invalid-readonly',
    )
  }
})

test('parses launchable: true and launchable: false as booleans', () => {
  for (const value of [true, false]) {
    const result = parseCanonicalAgent(
      agentFile(
        `name: rev\ndescription: Reviewer\nlaunchable: ${value}`,
        'Body.',
      ),
      'rev.md',
    )

    expect(result.ok, `launchable: ${value}`).toBe(true)
    if (!result.ok) continue
    expect(result.agent.launchable).toBe(value)
  }
})

test('omitting launchable leaves it undefined (treated as false downstream)', () => {
  const result = parseCanonicalAgent(
    agentFile('name: rev\ndescription: Reviewer', 'Body.'),
    'rev.md',
  )

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.agent.launchable).toBeUndefined()
})

test('rejects an invalid launchable value instead of silently turning it off', () => {
  // A non-exact value (a typo, a 1.x surface value) must be a hard error:
  // ignoring it would quietly drop the launch request.
  for (const bad of ['primary', 'delegate', 'True', 'yes', 'all', '1']) {
    const result = parseCanonicalAgent(
      agentFile(
        `name: rev\ndescription: Reviewer\nlaunchable: ${bad}`,
        'Body.',
      ),
      'rev.md',
    )

    expect(result.ok, `launchable: ${bad}`).toBe(false)
    if (result.ok) continue
    expect(result.diagnostics.map((d) => d.code)).toContain(
      'custom-agent-invalid-launchable',
    )
  }
})

test('rejects a list-valued readonly instead of silently treating it as unset', () => {
  // `readonly` is a scalar field, read only from `raw.scalars`. A YAML list lands
  // in `raw.lists`, so without shape validation it would be read as undefined and
  // the agent would render UNRESTRICTED while the author declared read-only. That
  // is a capability hole, so the list shape must be a hard error, not dropped.
  const result = parseCanonicalAgent(
    agentFile('name: rev\ndescription: Reviewer\nreadonly:\n  - true', 'Body.'),
    'rev.md',
  )

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-invalid-field-shape',
  )
})

test('rejects a list-valued launchable instead of silently turning it off', () => {
  // A list-shaped `launchable` lands in `raw.lists`, so it would be read as
  // undefined and quietly drop a declared launch request.
  const result = parseCanonicalAgent(
    agentFile(
      'name: rev\ndescription: Reviewer\nlaunchable:\n  - true',
      'Body.',
    ),
    'rev.md',
  )

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-invalid-field-shape',
  )
})

test('rejects the 1.x surface field and names launchable as its replacement', () => {
  const result = parseCanonicalAgent(
    agentFile('name: rev\ndescription: Reviewer\nsurface: primary', 'Body.'),
    'rev.md',
  )

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.diagnostics).toEqual([
    expect.objectContaining({
      severity: 'error',
      code: 'custom-agent-unknown-field',
      summary:
        'Custom agent rev.md declares an unsupported field "surface". agentplan 2.0 replaced it with "launchable": write "launchable: true" for surface: primary, and delete surface: delegate. To upgrade the whole project, run agentplan docs migrating-to-2.0 and follow its steps. Commit first: the first generate overwrites hand edits to generated files',
    }),
  ])
})

test('rejects a file with no frontmatter', () => {
  const result = parseCanonicalAgent('just a body', 'x.md')

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.diagnostics[0].code).toBe('custom-agent-invalid-frontmatter')
})

test('rejects a missing name', () => {
  const result = parseCanonicalAgent(
    agentFile('description: d', 'Body.'),
    'x.md',
  )

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-missing-name',
  )
})

test('rejects a missing description', () => {
  const result = parseCanonicalAgent(agentFile('name: x', 'Body.'), 'x.md')

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-missing-description',
  )
})

test('rejects an empty body', () => {
  const result = parseCanonicalAgent(
    agentFile('name: x\ndescription: d', '   '),
    'x.md',
  )

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-missing-body',
  )
})

test('rejects an unknown frontmatter field rather than dropping it', () => {
  // A dropped restricting field (Junie disallowedTools, opencode permission, Pi
  // inheritProjectContext, Copilot agents) would silently broaden the agent, so
  // any key outside the canonical portable core is a hard validation error (fix #3).
  const result = parseCanonicalAgent(
    agentFile('name: x\ndescription: d\ndisallowedTools: [Bash]', 'Body.'),
    'x.md',
  )

  expect(result.ok).toBe(false)
  if (result.ok) return
  const unknown = result.diagnostics.find(
    (d) => d.code === 'custom-agent-unknown-field',
  )

  expect(unknown?.summary).toContain('disallowedTools')
})

// The namespaced-token fields carry harness-specific values (model ids, tool
// names, MCP server ids) that cannot be raw-copied across harnesses, so they are
// no longer accepted canonically. Declaring any of them is the same hard error as
// any other unsupported key (clean break): re-adding them needs a real
// per-harness mapping.
for (const field of [
  'model: sonnet',
  'tools: [Read]',
  'mcpServers: [github]',
]) {
  const key = field.split(':')[0]

  test(`rejects the non-portable namespaced field "${key}" with custom-agent-unknown-field`, () => {
    const result = parseCanonicalAgent(
      agentFile(`name: x\ndescription: d\n${field}`, 'Body.'),
      'x.md',
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    const unknown = result.diagnostics.find(
      (d) => d.code === 'custom-agent-unknown-field',
    )

    expect(unknown?.summary).toContain(key)
  })
}

test('accepts the portable core (name, description, readonly) without an unknown-field error', () => {
  const result = parseCanonicalAgent(
    agentFile('name: x\ndescription: d\nreadonly: false', 'Body.'),
    'x.md',
  )

  expect(result.ok).toBe(true)
})

test('parses readonly: false as an explicit restriction value', () => {
  const result = parseCanonicalAgent(
    agentFile('name: x\ndescription: d\nreadonly: false', 'Body.'),
    'x.md',
  )

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.agent.readonly).toBe(false)
})

test('rejects a frontmatter name that does not match the filename stem', () => {
  // `name: foo` in `bar.md` would give the agent two identities: name-based
  // harnesses see `foo`, filename-based harnesses see `bar`. That is a hard error.
  const result = parseCanonicalAgent(
    agentFile('name: foo\ndescription: d', 'Body.'),
    '.agents/agents/bar.md',
  )

  expect(result.ok).toBe(false)
  if (result.ok) return
  const mismatch = result.diagnostics.find(
    (d) => d.code === 'custom-agent-name-filename-mismatch',
  )

  expect(mismatch?.summary).toContain('foo')
  expect(mismatch?.summary).toContain('bar')
})

test('accepts a frontmatter name that equals the filename stem', () => {
  const result = parseCanonicalAgent(
    agentFile('name: scout\ndescription: d', 'Body.'),
    '.agents/agents/scout.md',
  )

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.agent.name).toBe('scout')
})

test('strips a trailing .agent so a Copilot-style file.agent.md matches its name', () => {
  const result = parseCanonicalAgent(
    agentFile('name: scout\ndescription: d', 'Body.'),
    '.github/agents/scout.agent.md',
  )

  expect(result.ok).toBe(true)
})
