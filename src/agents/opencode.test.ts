import { expect, test } from 'vitest'

import { getMcpSurface } from './index.ts'
import type { McpConfig } from '../mcp/validator.ts'

const opencodeMcp = getMcpSurface('opencode')

function mapMcpToOpencodeConfig(mcp: McpConfig) {
  const schema =
    opencodeMcp.entryLocation.format === 'json'
      ? opencodeMcp.entryLocation.birth?.schema
      : undefined

  return {
    $schema: schema,
    mcp: Object.fromEntries(
      Object.entries(mcp.servers).map(([name, server]) => [
        name,
        opencodeMcp.mapServer(server, name),
      ]),
    ),
  }
}

test('maps local MCP servers to opencode command arrays', () => {
  const config = mapMcpToOpencodeConfig({
    servers: {
      docs: {
        type: 'local',
        enabled: true,
        command: 'node',
        args: ['scripts/mcp/docs.js', '--stdio'],
      },
    },
  })

  expect(config.$schema).toBe('https://opencode.ai/config.json')
  expect(config.mcp.docs).toEqual({
    type: 'local',
    command: ['node', 'scripts/mcp/docs.js', '--stdio'],
    disabled: false,
  })
})

test('carries a local server working directory into opencode', () => {
  const config = mapMcpToOpencodeConfig({
    servers: {
      docs: {
        type: 'local',
        enabled: true,
        command: 'node',
        args: ['scripts/mcp/docs.js'],
        cwd: 'tools/mcp',
      },
    },
  })

  expect(config.mcp.docs).toEqual({
    type: 'local',
    command: ['node', 'scripts/mcp/docs.js'],
    cwd: 'tools/mcp',
    disabled: false,
  })
})

test('maps canonical env to opencode environment', () => {
  const config = mapMcpToOpencodeConfig({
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
    disabled: false,
  })
  expect(config.mcp.docs).not.toHaveProperty('env')
})

test('maps remote MCP servers with headers and oauth false', () => {
  const config = mapMcpToOpencodeConfig({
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
    disabled: false,
  })
})

test('maps remote MCP servers with oauth object and timeout', () => {
  const config = mapMcpToOpencodeConfig({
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
    oauth: { scope: 'read' },
    timeout: { startup: 5000, catalog: 5000, execution: 5000 },
    disabled: false,
  })
})

test('rounds fractional milliseconds up for OpenCode timeouts', () => {
  const entry = opencodeMcp.mapServer(
    {
      type: 'local',
      enabled: true,
      command: 'node',
      args: [],
      timeoutMs: 1.5,
    },
    'docs',
  )

  expect(entry).toHaveProperty('timeout', {
    startup: 2,
    catalog: 2,
    execution: 2,
  })
})

test('emits one OAuth-runtime diagnostic per remote server with explicit OAuth', () => {
  const diagnostics = opencodeMcp.collectDiagnostics?.({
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
      code: 'mcp-remote-oauth-runtime',
      summary: 'Remote OAuth MCP server may need provider-side client support',
      detail: expect.stringContaining(
        'opencode authorizes remote MCP servers at runtime',
      ),
      source: 'figma',
      fix: { kind: 'run', command: 'opencode mcp list' },
    },
  ])
})

test('names each affected server with one diagnostic each', () => {
  const diagnostics = opencodeMcp.collectDiagnostics?.({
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

  expect(diagnostics?.map((d) => d.source)).toEqual(['figma', 'github'])
  expect(diagnostics?.map((d) => d.fix)).toEqual([
    { kind: 'run', command: 'opencode mcp list' },
    { kind: 'run', command: 'opencode mcp list' },
  ])
})

test('stays quiet for local, OAuth-opted-out, and OAuth-undefined remote servers', () => {
  const diagnostics = opencodeMcp.collectDiagnostics?.({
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

test('omits an OpenCode server without connection details', () => {
  const config = mapMcpToOpencodeConfig({
    servers: {
      github: { enabled: false },
    },
  })

  expect(config.mcp.github).toBeUndefined()
})

test('keeps local and remote connection details when the server is disabled', () => {
  const config = mapMcpToOpencodeConfig({
    servers: {
      local: {
        type: 'local',
        enabled: false,
        command: 'node',
        args: ['scripts/mcp/docs.js'],
        cwd: 'tools/mcp',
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

  expect(config.mcp.local).toEqual({
    type: 'local',
    command: ['node', 'scripts/mcp/docs.js'],
    cwd: 'tools/mcp',
    environment: { API_TOKEN: '$API_TOKEN' },
    timeout: { startup: 5000, catalog: 5000, execution: 5000 },
    disabled: true,
  })
  expect(config.mcp.remote).toEqual({
    type: 'remote',
    url: 'https://example.com/mcp',
    headers: { Authorization: 'Bearer $TOKEN' },
    oauth: { scope: 'read' },
    timeout: { startup: 5000, catalog: 5000, execution: 5000 },
    disabled: true,
  })
})
