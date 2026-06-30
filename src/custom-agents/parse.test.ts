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

test('parses surface: delegate and surface: primary as the typed surfacing intent', () => {
  for (const value of ['delegate', 'primary'] as const) {
    const result = parseCanonicalAgent(
      agentFile(`name: rev\ndescription: Reviewer\nsurface: ${value}`, 'Body.'),
      'rev.md',
    )
    expect(result.ok, `surface: ${value}`).toBe(true)
    if (!result.ok) continue
    expect(result.agent.surface).toBe(value)
  }
})

test('omitting surface leaves it undefined (treated as delegate downstream)', () => {
  const result = parseCanonicalAgent(
    agentFile('name: rev\ndescription: Reviewer', 'Body.'),
    'rev.md',
  )
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.agent.surface).toBeUndefined()
})

test('rejects an invalid surface value instead of silently defaulting the surfacing', () => {
  // surface selects where a harness exposes the agent. A non-exact value (a typo,
  // an unsupported token) must be a hard error: ignoring it would silently fall
  // back to the default surfacing the author did not declare.
  for (const bad of [
    'both',
    'Primary',
    'all',
    'subagent',
    'yes',
    'delegate!',
  ]) {
    const result = parseCanonicalAgent(
      agentFile(`name: rev\ndescription: Reviewer\nsurface: ${bad}`, 'Body.'),
      'rev.md',
    )
    expect(result.ok, `surface: ${bad}`).toBe(false)
    if (result.ok) continue
    expect(result.diagnostics.map((d) => d.code)).toContain(
      'custom-agent-invalid-surface',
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

test('rejects a list-valued surface instead of silently downgrading the surfacing', () => {
  // A list-shaped `surface` lands in `raw.lists`, so it would be read as undefined
  // and silently downgrade a declared `primary` intent to the `delegate` default.
  const result = parseCanonicalAgent(
    agentFile(
      'name: rev\ndescription: Reviewer\nsurface:\n  - primary',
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
// per-harness mapping, a separate future bead.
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
  if (!result.ok) return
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
