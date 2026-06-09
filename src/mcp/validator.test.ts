import { expect, test } from 'vitest'

import { validateMcpConfig } from './validator.ts'
import { AGENT_MCP_TARGET_IDS } from '../agents/index.ts'

function expectValid(value: unknown) {
  const result = validateMcpConfig(value, AGENT_MCP_TARGET_IDS)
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
  const result = validateMcpConfig(value, AGENT_MCP_TARGET_IDS)
  expect(result).toMatchObject({ ok: false })
  if (result.ok) {
    throw new Error('expected MCP config to be invalid')
  }
  return result.errors
}

test('normalizes missing MCP config to empty targets and servers', () => {
  expect(validateMcpConfig(undefined, AGENT_MCP_TARGET_IDS)).toEqual({
    ok: true,
    value: { targets: {}, servers: {} },
    errors: [],
  })
})

test('accepts local and remote servers', () => {
  const config = expectValid({
    targets: { opencode: 'enabled' },
    servers: {
      docs: {
        type: 'local',
        command: 'node',
        args: ['scripts/mcp/docs.js'],
        env: { DOCS_ROOT: './docs' },
        cwd: '.',
        timeoutMs: 5000,
      },
      github: {
        type: 'remote',
        url: 'https://api.githubcopilot.com/mcp/',
        headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' },
        oauth: true,
      },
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
    servers: {
      github: { enabled: false },
    },
  })

  expect(config.servers.github).toEqual({ enabled: false })
})

test('rejects enabled local servers without valid command', () => {
  const errors = expectInvalid({
    servers: {
      docs: { type: 'local' },
    },
  })

  expect(errors).toContainEqual({
    path: 'mcp.servers.docs.command',
    message: 'is required for enabled local MCP servers',
  })
})

test('rejects enabled remote servers without valid url', () => {
  const errors = expectInvalid({
    servers: {
      github: { type: 'remote' },
    },
  })

  expect(errors).toContainEqual({
    path: 'mcp.servers.github.url',
    message: 'is required for enabled remote MCP servers',
  })
})

test('rejects invalid type and legacy kind fields', () => {
  const errors = expectInvalid({
    servers: {
      docs: { kind: 'local', type: 'stdio', command: 'node' },
    },
  })

  expect(errors).toEqual(
    expect.arrayContaining([
      { path: 'mcp.servers.docs.kind', message: 'is not supported' },
      { path: 'mcp.servers.docs.type', message: 'must be "local" or "remote"' },
    ]),
  )
})

test('does not cascade invalid enabled values into command or url requirements', () => {
  const errors = expectInvalid({
    servers: {
      docs: { type: 'local', enabled: 'no' },
      github: { type: 'remote', enabled: 'no' },
    },
  })

  expect(errors).toEqual([
    { path: 'mcp.servers.docs.enabled', message: 'must be a boolean' },
    { path: 'mcp.servers.github.enabled', message: 'must be a boolean' },
  ])
})

test('returns path-aware errors for invalid fields', () => {
  const errors = expectInvalid({
    extra: true,
    targets: {
      opencode: true,
      future: 'enabled',
    },
    servers: {
      'bad/name': { enabled: false },
      docs: {
        type: 'local',
        enabled: 'yes',
        command: '',
        args: ['ok', 1],
        env: { TOKEN: 123 },
        timeoutMs: 0,
        url: 'https://example.com/mcp',
      },
      github: {
        type: 'remote',
        url: 'not a url',
        headers: { Authorization: 123 },
        oauth: 'yes',
        command: 'node',
      },
    },
  })

  expect(errors.map((error) => error.path)).toEqual(
    expect.arrayContaining([
      'mcp.extra',
      'mcp.targets.opencode',
      'mcp.targets.future',
      'mcp.servers["bad/name"]',
      'mcp.servers.docs.enabled',
      'mcp.servers.docs.command',
      'mcp.servers.docs.args[1]',
      'mcp.servers.docs.env.TOKEN',
      'mcp.servers.docs.timeoutMs',
      'mcp.servers.docs.url',
      'mcp.servers.github.url',
      'mcp.servers.github.headers.Authorization',
      'mcp.servers.github.oauth',
      'mcp.servers.github.command',
    ]),
  )
})

test('parses oauth objects and rejects unknown or mistyped oauth fields', () => {
  expectValid({
    servers: {
      github: {
        type: 'remote',
        url: 'https://example.com/mcp',
        oauth: { resource: 'https://auth.example.com', scopes: ['read'] },
        enabled: true,
      },
    },
  })

  const errors = expectInvalid({
    servers: {
      github: {
        type: 'remote',
        url: 'https://example.com/mcp',
        oauth: { resource: 5, scopes: ['ok', 7], clientSecret: 'secret' },
        enabled: true,
      },
    },
  })

  expect(errors.map((error) => error.path)).toEqual(
    expect.arrayContaining([
      'mcp.servers.github.oauth.clientSecret',
      'mcp.servers.github.oauth.resource',
      'mcp.servers.github.oauth.scopes[1]',
    ]),
  )
})

test('rejects disabled stubs that mix in connection fields without a type', () => {
  const errors = expectInvalid({
    servers: {
      github: {
        enabled: false,
        url: 'https://example.com/mcp',
      },
    },
  })

  expect(errors).toContainEqual({
    path: 'mcp.servers.github.url',
    message: 'is not valid for this MCP server type',
  })
})
