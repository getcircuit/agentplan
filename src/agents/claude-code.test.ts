import { describe, expect, test } from 'vitest'

import {
  buildClaudeCodeMcpArtifact,
  collectClaudeCodeMcpDiagnostics,
} from './claude-code.ts'

describe('Claude Code MCP package', () => {
  test('builds project mcpServers output for local servers and omits disabled servers', () => {
    const artifact = buildClaudeCodeMcpArtifact({
      servers: {
        archived: { enabled: false },
        docs: {
          type: 'local',
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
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
      },
    })
    expect(artifact.content).toBe(
      `${JSON.stringify(artifact.config, null, 2)}\n`,
    )
    expect(artifact.content).not.toContain('archived')
  })

  test('renders remote servers with the http transport type and passes headers through', () => {
    const artifact = buildClaudeCodeMcpArtifact({
      servers: {
        figma: {
          type: 'remote',
          url: 'https://mcp.figma.com/mcp',
          headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
          enabled: true,
        },
      },
    })

    expect(artifact.config).toEqual({
      mcpServers: {
        figma: {
          type: 'http',
          url: 'https://mcp.figma.com/mcp',
          headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
        },
      },
    })
    // `type` is written before `url` so the harness reads the transport first.
    expect(artifact.content.indexOf('"type"')).toBeLessThan(
      artifact.content.indexOf('"url"'),
    )
  })

  describe('collectClaudeCodeMcpDiagnostics', () => {
    test('emits one info hint when there is at least one server', () => {
      const diagnostics = collectClaudeCodeMcpDiagnostics({
        servers: [
          {
            name: 'knip',
            server: {
              type: 'local',
              enabled: true,
              command: 'npx',
              args: ['knip-bun'],
            },
          },
        ],
      })

      expect(diagnostics).toHaveLength(1)
      expect(diagnostics[0]).toMatchObject({
        severity: 'notice',
        code: 'mcp-pending-approval',
      })
    })

    test('emits nothing when there are zero servers', () => {
      const diagnostics = collectClaudeCodeMcpDiagnostics({ servers: [] })

      expect(diagnostics).toHaveLength(0)
    })
  })

  test('drops oauth and timeoutMs from remote servers silently', () => {
    const artifact = buildClaudeCodeMcpArtifact({
      servers: {
        figma: {
          type: 'remote',
          url: 'https://mcp.figma.com/mcp',
          oauth: { scopes: ['files:read'], resource: 'https://mcp.figma.com' },
          timeoutMs: 15000,
          enabled: true,
        },
      },
    })

    expect(artifact.config).toEqual({
      mcpServers: {
        figma: {
          type: 'http',
          url: 'https://mcp.figma.com/mcp',
        },
      },
    })
    expect(artifact.content).not.toContain('oauth')
    expect(artifact.content).not.toContain('scopes')
    expect(artifact.content).not.toContain('timeout')
  })
})
