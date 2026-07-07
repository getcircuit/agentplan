import { describe, expect, test } from 'vitest'

import { mapMcpToMcpServersConfig } from './mcp-servers.ts'

describe('Cursor MCP package', () => {
  test('builds project mcpServers output for local and remote servers', () => {
    // Cursor omits the remote transport `type`, so no options are passed.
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

  test('materializes OAuth remote servers as url/headers because Cursor authorizes at runtime', () => {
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
    // oauth (and its scopes) is dropped: Cursor authorizes at runtime.
    expect(config.mcpServers.remote).not.toHaveProperty('oauth')
  })
})
