import { describe, expect, test } from 'vitest'

import { mapMcpToMcpServersConfig } from './mcp-servers.ts'

describe('Junie MCP package', () => {
  test('builds project mcpServers output for local and remote servers', () => {
    // Junie omits the remote transport `type`, so no options are passed.
    const config = mapMcpToMcpServersConfig({
      servers: {
        archived: { enabled: false },
        docs: {
          type: 'local',
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          enabled: true,
        },
        search: {
          type: 'remote',
          url: 'https://mcp.example.com/search',
          headers: { Authorization: 'Bearer ${MCP_TOKEN}' },
          enabled: true,
        },
      },
    })

    expect(config).toEqual({
      mcpServers: {
        docs: {
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
        },
        search: {
          url: 'https://mcp.example.com/search',
          headers: { Authorization: 'Bearer ${MCP_TOKEN}' },
        },
      },
    })
    // The disabled server is omitted entirely.
    expect(config.mcpServers).not.toHaveProperty('archived')
  })

  test('omits disabled servers because Junie has no persisted disabled field', () => {
    const config = mapMcpToMcpServersConfig({
      servers: {
        active: { type: 'local', command: 'node', args: [], enabled: true },
        muted: {
          type: 'local',
          command: 'node',
          args: ['muted.js'],
          env: { MUTED_TOKEN: 'should-not-leak' },
          enabled: false,
        },
      },
    })

    expect(Object.keys(config.mcpServers)).toEqual(['active'])
    // The disabled server and its env token never reach the config.
    expect(config.mcpServers).not.toHaveProperty('muted')
  })

  test('materializes OAuth remote servers as url/headers because Junie authorizes at runtime', () => {
    const config = mapMcpToMcpServersConfig({
      servers: {
        remote: {
          type: 'remote',
          url: 'https://mcp.example.com/sse',
          headers: { 'X-Workspace': '${WORKSPACE_ID}' },
          oauth: { scopes: ['repo'] },
          enabled: true,
        },
      },
    })

    expect(config).toEqual({
      mcpServers: {
        remote: {
          url: 'https://mcp.example.com/sse',
          headers: { 'X-Workspace': '${WORKSPACE_ID}' },
        },
      },
    })
    // oauth (and its scopes) is dropped: Junie authorizes at runtime.
    expect(config.mcpServers.remote).not.toHaveProperty('oauth')
  })
})
