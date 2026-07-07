import { expect, test } from 'vitest'

import { parse, stringify, TomlError } from './smol-toml.mjs'

// Guards that the vendored smol-toml bundle resolves under the repo's bare-node
// setup and that the TOML surface design-04 depends on behaves correctly:
// fail-closed parsing of user-owned `.codex/config.toml`, canonical values for
// ownership proofs, and the edge shapes a table-span splicer must not misread.
// If a re-vendor breaks loading or these behaviors, this fails loudly.

test('parses and round-trips a Codex mcp_servers table', () => {
  const doc = parse('[mcp_servers.linear]\nurl = "https://x"\nenabled = true\n')
  expect(doc).toEqual({
    mcp_servers: { linear: { url: 'https://x', enabled: true } },
  })
  // stringify round-trips the value (used by the vendor guard, not the splicer).
  expect(parse(stringify(doc))).toEqual(doc)
})

test('round-trips a representative Codex MCP config', () => {
  const source = `
[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]

[mcp_servers.github.env]
GITHUB_TOKEN = "\${GITHUB_TOKEN}"
`
  const parsed = parse(source) as Record<
    string,
    Record<string, Record<string, unknown>>
  >

  expect(parsed.mcp_servers.github.command).toBe('npx')
  expect(parsed.mcp_servers.github.args).toEqual([
    '-y',
    '@modelcontextprotocol/server-github',
  ])
  expect(parsed.mcp_servers.github.env).toEqual({
    GITHUB_TOKEN: '${GITHUB_TOKEN}',
  })

  // stringify -> parse must preserve the entry value: this is the canonical
  // serialization design-04 hashes for per-entry ownership proofs.
  expect(parse(stringify(parsed))).toEqual(parsed)
})

test('throws TomlError on malformed input (fail-closed source)', () => {
  expect(() => parse('x = [')).toThrow(TomlError)
})

test('fails closed on malformed TOML: throws, never partial results', () => {
  // A dangling key with no value is invalid TOML. The parser must reject the
  // whole document rather than return the well-formed prefix, so agentplan can
  // decline the surface and touch nothing.
  expect(() => parse('[mcp_servers.github]\ncommand =')).toThrow(TomlError)
})

test('rejects a duplicate table natively (the duplicate-key fail-closed)', () => {
  expect(() =>
    parse('[mcp_servers.foo]\ncommand = "a"\n[mcp_servers.foo]\ncommand = "b"'),
  ).toThrow(TomlError)
})

test('rejects an integer literal outside the JS safe range', () => {
  // The strategy relies on this so two distinct out-of-range int64 literals can
  // never collapse to one double and prove ownership identically.
  expect(() => parse('x = 9007199254740993')).toThrow(TomlError)
  expect(() => parse('x = 9223372036854775807')).toThrow(TomlError)
})

test('materializes a __proto__ table key as own data, no prototype pollution', () => {
  const doc = parse('[mcp_servers.__proto__]\ncommand = "x"') as {
    mcp_servers: Record<string, unknown>
  }
  const members = doc.mcp_servers
  expect(Object.hasOwn(members, '__proto__')).toBe(true)
  expect(members['__proto__']).toEqual({ command: 'x' })
  // No global pollution: a fresh object did not inherit `command`.
  expect(({} as Record<string, unknown>).command).toBeUndefined()
})

test('multi-line string containing a table-header lookalike is one value', () => {
  // The splicer scans for table spans by line. A multi-line basic string can
  // contain a line that looks exactly like `[mcp_servers.evil]`; the parser must
  // treat it as string content, not a real table, or span detection corrupts.
  const source = `
[mcp_servers.note]
command = "echo"
description = """
first line
[mcp_servers.evil]
last line
"""
`
  const parsed = parse(source) as Record<
    string,
    Record<string, Record<string, unknown>>
  >

  expect(Object.keys(parsed.mcp_servers)).toEqual(['note'])
  expect(parsed.mcp_servers.note.description).toBe(
    'first line\n[mcp_servers.evil]\nlast line\n',
  )
  expect(parsed.mcp_servers.evil).toBeUndefined()
})

test('inline tables parse as nested values', () => {
  const parsed = parse(
    '[mcp_servers.x]\nenv = { TOKEN = "abc", REGION = "us" }\n',
  ) as Record<string, Record<string, Record<string, unknown>>>

  expect(parsed.mcp_servers.x.env).toEqual({ TOKEN: 'abc', REGION: 'us' })
})

test('dotted keys expand to nested tables', () => {
  const parsed = parse(
    'mcp_servers.gh.command = "npx"\nmcp_servers.gh.type = "stdio"\n',
  ) as Record<string, Record<string, unknown>>

  expect(parsed.mcp_servers.gh).toEqual({ command: 'npx', type: 'stdio' })
})

test('quoted table keys preserve dots and special characters as one key', () => {
  // A quoted key segment is a single key, dots inside it are literal. A naive
  // header parser would mis-split `"weird.name"` into two levels.
  const parsed = parse('[mcp_servers."weird.name"]\ncommand = "echo"\n') as Record<
    string,
    Record<string, Record<string, unknown>>
  >

  expect(Object.keys(parsed.mcp_servers)).toEqual(['weird.name'])
  expect(parsed.mcp_servers['weird.name'].command).toBe('echo')
})
