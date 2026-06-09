import { describe, expect, test } from 'vitest'

import { buildCursorMcpArtifact } from './cursor.ts'

describe('Cursor MCP package', () => {
  test('builds project mcpServers output for local and remote servers', () => {
    const artifact = buildCursorMcpArtifact({
      targets: {},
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

    expect(artifact.config).toEqual({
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
    expect(artifact.content).toBe(
      `${JSON.stringify(artifact.config, null, 2)}\n`,
    )
    expect(artifact.content).not.toContain('archived')
  })

  test('materializes OAuth remote servers as url/headers because Cursor authorizes at runtime', () => {
    const artifact = buildCursorMcpArtifact({
      targets: {},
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

    expect(artifact.config).toEqual({
      mcpServers: {
        remote: {
          url: 'https://mcp.example.com/sse',
          headers: { 'X-Workspace': '${WORKSPACE_ID}' },
        },
      },
    })
    expect(artifact.content).not.toContain('oauth')
    expect(artifact.content).not.toContain('scopes')
  })
})
