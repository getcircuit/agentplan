import { describe, expect, test } from 'vitest'

import { buildJunieMcpArtifact } from './junie.ts'
import { validateMcpServersOutput } from './mcp-servers.ts'

describe('Junie MCP package', () => {
  test('builds project mcpServers output for local and remote servers', () => {
    const artifact = buildJunieMcpArtifact({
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

  test('omits disabled servers because Junie has no persisted disabled field', () => {
    const artifact = buildJunieMcpArtifact({
      targets: {},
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

    expect(Object.keys(artifact.config.mcpServers)).toEqual(['active'])
    expect(artifact.content).not.toContain('muted')
    expect(artifact.content).not.toContain('should-not-leak')
  })

  test('materializes OAuth remote servers as url/headers because Junie authorizes at runtime', () => {
    const artifact = buildJunieMcpArtifact({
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

  test('validates well-formed mcpServers output and rejects malformed output', () => {
    expect(
      validateMcpServersOutput({
        mcpServers: {
          docs: { command: 'node', args: ['docs.js'] },
          search: { url: 'https://mcp.example.com/search' },
        },
      }),
    ).toEqual({ ok: true, errors: [] })

    const result = validateMcpServersOutput({
      mcpServers: {
        broken: { command: '' },
        badRemote: { url: 'not-a-url' },
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors).toContain(
        'mcpServers.broken.command must be a non-empty string',
      )
      expect(result.errors).toContain(
        'mcpServers.badRemote.url must be an http(s) URL',
      )
    }
  })
})
