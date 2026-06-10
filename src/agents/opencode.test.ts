import { expect, test } from 'vitest'

import {
  buildOpencodeMcpArtifact,
  collectOpencodeMcpDiagnostics,
  mapMcpToOpencodeConfig,
  OPENCODE_SCHEMA_URL,
  validateOpencodeMcpOutput,
} from './opencode.ts'

test('maps local MCP servers to opencode command arrays', () => {
  const config = mapMcpToOpencodeConfig({
    targets: {},
    servers: {
      docs: {
        type: 'local',
        enabled: true,
        command: 'node',
        args: ['scripts/mcp/docs.js', '--stdio'],
      },
    },
  })

  expect(config.$schema).toBe(OPENCODE_SCHEMA_URL)
  expect(config.mcp.docs).toEqual({
    type: 'local',
    command: ['node', 'scripts/mcp/docs.js', '--stdio'],
    enabled: true,
  })
})

test('maps canonical env to opencode environment', () => {
  const config = mapMcpToOpencodeConfig({
    targets: {},
    servers: {
      docs: {
        type: 'local',
        enabled: true,
        command: 'node',
        args: [],
        env: { API_TOKEN: '$API_TOKEN' },
      },
    },
  })

  expect(config.mcp.docs).toEqual({
    type: 'local',
    command: ['node'],
    environment: { API_TOKEN: '$API_TOKEN' },
    enabled: true,
  })
  expect(config.mcp.docs).not.toHaveProperty('env')
})

test('maps remote MCP servers with headers and oauth false', () => {
  const config = mapMcpToOpencodeConfig({
    targets: {},
    servers: {
      github: {
        type: 'remote',
        enabled: true,
        url: 'https://api.githubcopilot.com/mcp/',
        headers: { Authorization: 'Bearer $TOKEN' },
        oauth: false,
      },
    },
  })

  expect(config.mcp.github).toEqual({
    type: 'remote',
    url: 'https://api.githubcopilot.com/mcp/',
    headers: { Authorization: 'Bearer $TOKEN' },
    oauth: false,
    enabled: true,
  })
})

test('maps remote MCP servers with oauth object and timeout', () => {
  const config = mapMcpToOpencodeConfig({
    targets: {},
    servers: {
      remote: {
        type: 'remote',
        enabled: true,
        url: 'https://example.com/mcp',
        oauth: { scopes: ['read'] },
        timeoutMs: 5000,
      },
    },
  })

  expect(config.mcp.remote).toEqual({
    type: 'remote',
    url: 'https://example.com/mcp',
    oauth: { scopes: ['read'] },
    timeout: 5000,
    enabled: true,
  })
})

test('emits one OAuth-runtime diagnostic per remote server with explicit OAuth', () => {
  const diagnostics = collectOpencodeMcpDiagnostics({
    servers: [
      {
        name: 'figma',
        server: {
          type: 'remote',
          enabled: true,
          url: 'https://example.com/mcp',
          oauth: {},
        },
      },
    ],
  })

  expect(diagnostics).toEqual([
    {
      severity: 'warning',
      code: 'opencode-remote-oauth-runtime',
      summary: 'Remote OAuth MCP server may need provider-side client support',
      detail: expect.stringContaining(
        'opencode authorizes remote MCP servers at runtime',
      ),
      source: 'figma',
      fix: { kind: 'run', command: 'opencode mcp debug figma' },
    },
  ])
})

test('names each affected server with one diagnostic each', () => {
  const diagnostics = collectOpencodeMcpDiagnostics({
    servers: [
      {
        name: 'figma',
        server: {
          type: 'remote',
          enabled: true,
          url: 'https://figma',
          oauth: true,
        },
      },
      {
        name: 'github',
        server: {
          type: 'remote',
          enabled: true,
          url: 'https://github',
          oauth: { scopes: ['repo'] },
        },
      },
    ],
  })

  expect(diagnostics.map((d) => d.source)).toEqual(['figma', 'github'])
  expect(diagnostics.map((d) => d.fix)).toEqual([
    { kind: 'run', command: 'opencode mcp debug figma' },
    { kind: 'run', command: 'opencode mcp debug github' },
  ])
})

test('stays quiet for local, OAuth-opted-out, and OAuth-undefined remote servers', () => {
  const diagnostics = collectOpencodeMcpDiagnostics({
    servers: [
      {
        name: 'local',
        server: { type: 'local', enabled: true, command: 'node', args: [] },
      },
      {
        name: 'remote-opt-out',
        server: {
          type: 'remote',
          enabled: true,
          url: 'https://example.com/mcp',
          oauth: false,
        },
      },
      // The previous shape `oauth !== false` fired for default `undefined`,
      // so every remote server warned. The fixed predicate stays silent here.
      {
        name: 'remote-default',
        server: {
          type: 'remote',
          enabled: true,
          url: 'https://example.com/mcp',
        },
      },
    ],
  })

  expect(diagnostics).toEqual([])
})

test('emits disabled stubs for opencode', () => {
  const config = mapMcpToOpencodeConfig({
    targets: {},
    servers: {
      github: { enabled: false },
    },
  })

  expect(config.mcp.github).toEqual({ enabled: false })
})

test('collapses disabled local and remote servers to pure disabled stubs', () => {
  const config = mapMcpToOpencodeConfig({
    targets: {},
    servers: {
      local: {
        type: 'local',
        enabled: false,
        command: 'node',
        args: ['scripts/mcp/docs.js'],
        env: { API_TOKEN: '$API_TOKEN' },
        timeoutMs: 5000,
      },
      remote: {
        type: 'remote',
        enabled: false,
        url: 'https://example.com/mcp',
        headers: { Authorization: 'Bearer $TOKEN' },
        oauth: { scopes: ['read'] },
        timeoutMs: 5000,
      },
    },
  })

  expect(config.mcp.local).toEqual({ enabled: false })
  expect(config.mcp.remote).toEqual({ enabled: false })
})

test('builds validated opencode MCP artifact content', () => {
  const artifact = buildOpencodeMcpArtifact({
    targets: {},
    servers: {
      docs: {
        type: 'local',
        enabled: true,
        command: 'node',
        args: [],
      },
    },
  })

  expect(artifact.content).toContain('"mcp"')
  expect(artifact.content).toContain('"command": [')
  expect(validateOpencodeMcpOutput(artifact.config)).toEqual({
    ok: true,
    errors: [],
  })
})

test('validator rejects opencode output that leaks canonical env key', () => {
  const result = validateOpencodeMcpOutput({
    $schema: OPENCODE_SCHEMA_URL,
    mcp: {
      docs: {
        type: 'local',
        command: ['node'],
        enabled: true,
        env: { API_TOKEN: '$API_TOKEN' },
      },
    },
  })

  expect(result).toEqual({
    ok: false,
    errors: [{ path: 'opencode.mcp.docs.env', message: 'is not supported' }],
  })
})

test('validator rejects enabled remote output without URL', () => {
  const result = validateOpencodeMcpOutput({
    $schema: OPENCODE_SCHEMA_URL,
    mcp: {
      remote: {
        type: 'remote',
        enabled: true,
      },
    },
  })

  expect(result).toEqual({
    ok: false,
    errors: [
      {
        path: 'opencode.mcp.remote.url',
        message: 'must be an http or https URL',
      },
    ],
  })
})

test('validator rejects disabled output with typed or timeout fields', () => {
  const result = validateOpencodeMcpOutput({
    $schema: OPENCODE_SCHEMA_URL,
    mcp: {
      docs: {
        type: 'local',
        command: ['node'],
        enabled: false,
        timeout: 5000,
      },
    },
  })

  expect(result).toEqual({
    ok: false,
    errors: [
      {
        path: 'opencode.mcp.docs.command',
        message: 'is not valid when disabled',
      },
      {
        path: 'opencode.mcp.docs.timeout',
        message: 'is not valid when disabled',
      },
      {
        path: 'opencode.mcp.docs.type',
        message: 'is not valid when disabled',
      },
    ],
  })
})
