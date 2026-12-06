import { expect, test } from 'vitest'

import { validateMcpConfig } from './validator.ts'

function expectValid(value: unknown) {
  const result = validateMcpConfig(value)

  expect(result).toMatchObject({ ok: true })
  if (!result.ok) {
    throw new Error(
      result.errors
        .map((error) => `${error.path}: ${error.message}`)
        .join('\n'),
    )
  }

  return result.value
}

function expectInvalid(value: unknown) {
  const result = validateMcpConfig(value)

  expect(result).toMatchObject({ ok: false })
  if (result.ok) {
    throw new Error('expected MCP config to be invalid')
  }

  return result.errors
}

test('normalizes missing MCP config to an empty server map', () => {
  expect(validateMcpConfig(undefined)).toEqual({
    ok: true,
    value: { servers: {} },
    errors: [],
  })
})

test('infers local and remote server type from connection fields', () => {
  const config = expectValid({
    docs: {
      command: 'node',
      args: ['scripts/mcp/docs.js'],
      env: { DOCS_ROOT: './docs' },
      cwd: '.',
      timeoutMs: 5000,
    },
    github: {
      url: 'https://api.githubcopilot.com/mcp/',
      headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' },
      oauth: true,
    },
  })

  expect(config.servers.docs).toMatchObject({
    type: 'local',
    enabled: true,
    command: 'node',
    args: ['scripts/mcp/docs.js'],
  })
  expect(config.servers.github).toMatchObject({
    type: 'remote',
    enabled: true,
    url: 'https://api.githubcopilot.com/mcp/',
  })
})

test('accepts disabled inherited stubs without command or url', () => {
  const config = expectValid({
    github: { enabled: false },
  })

  expect(config.servers.github).toEqual({ enabled: false })
})

test('rejects an enabled server with neither command nor url', () => {
  const errors = expectInvalid({
    docs: { timeoutMs: 5000 },
  })

  expect(errors).toContainEqual({
    path: 'mcp.docs',
    message: 'an enabled server needs either command (local) or url (remote)',
  })
})

test('rejects a server that sets both command and url', () => {
  const errors = expectInvalid({
    docs: { command: 'node', url: 'https://example.com/mcp' },
  })

  expect(errors).toContainEqual({
    path: 'mcp.docs',
    message:
      'a server cannot set both command and url: command is local, url is remote',
  })
})

test('rejects an explicit type field with guidance to remove it', () => {
  const errors = expectInvalid({
    docs: { type: 'local', command: 'node' },
  })

  expect(errors).toContainEqual({
    path: 'mcp.docs.type',
    message: 'type is inferred from command/url and must be removed',
  })
})

test('hard-errors the v1 mcp.servers wrapper', () => {
  const errors = expectInvalid({
    servers: { docs: { command: 'node' } },
  })

  expect(errors).toContainEqual({
    path: 'mcp.servers',
    message:
      'mcp.servers is removed in v2: mcp is now a bare server map (move servers up one level)',
  })
})

test('hard-errors the v1 mcp.targets key', () => {
  const errors = expectInvalid({
    targets: { opencode: 'enabled' },
  })

  expect(errors).toContainEqual({
    path: 'mcp.targets',
    message: 'mcp.targets is removed in v2: use the root "harnesses" key',
  })
})

test('does not cascade invalid enabled values into command or url requirements', () => {
  const errors = expectInvalid({
    docs: { command: 'node', enabled: 'no' },
    github: { url: 'https://example.com/mcp', enabled: 'no' },
  })

  expect(errors).toEqual([
    { path: 'mcp.docs.enabled', message: 'must be a boolean' },
    { path: 'mcp.github.enabled', message: 'must be a boolean' },
  ])
})

test('returns path-aware errors for invalid fields', () => {
  const errors = expectInvalid({
    'bad/name': { enabled: false },
    docs: {
      enabled: 'yes',
      command: '',
      args: ['ok', 1],
      env: { TOKEN: 123 },
      timeoutMs: 0,
    },
    github: {
      url: 'not a url',
      headers: { Authorization: 123 },
      oauth: 'yes',
    },
  })

  expect(errors.map((error) => error.path)).toEqual(
    expect.arrayContaining([
      'mcp["bad/name"]',
      'mcp.docs.enabled',
      'mcp.docs.args[1]',
      'mcp.docs.env.TOKEN',
      'mcp.docs.timeoutMs',
      'mcp.github.url',
      'mcp.github.headers.Authorization',
      'mcp.github.oauth',
    ]),
  )
})

test('parses oauth objects and rejects unknown or mistyped oauth fields', () => {
  expectValid({
    github: {
      url: 'https://example.com/mcp',
      oauth: { resource: 'https://auth.example.com', scopes: ['read'] },
      enabled: true,
    },
  })

  const errors = expectInvalid({
    github: {
      url: 'https://example.com/mcp',
      oauth: { resource: 5, scopes: ['ok', 7], clientSecret: 'secret' },
      enabled: true,
    },
  })

  expect(errors.map((error) => error.path)).toEqual(
    expect.arrayContaining([
      'mcp.github.oauth.clientSecret',
      'mcp.github.oauth.resource',
      'mcp.github.oauth.scopes[1]',
    ]),
  )
})

test('types a disabled server with a connection field as local or remote', () => {
  const config = expectValid({
    github: {
      enabled: false,
      url: 'https://example.com/mcp',
    },
  })

  expect(config.servers.github).toMatchObject({
    type: 'remote',
    enabled: false,
    url: 'https://example.com/mcp',
  })
})
