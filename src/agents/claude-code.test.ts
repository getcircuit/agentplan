import { describe, expect, test } from 'vitest'

import { getMcpSurface } from './index.ts'
import { mapMcpToMcpServersConfig } from './mcp-servers.ts'

const claudeCodeMcp = getMcpSurface('claude-code')

describe('Claude Code MCP package', () => {
  test('builds project mcpServers output for local servers and omits disabled servers', () => {
    // Claude Code tags remote entries with the http transport type.
    const config = mapMcpToMcpServersConfig(
      {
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
      },
      { remoteTransportType: 'http' },
    )

    expect(config).toEqual({
      mcpServers: {
        docs: {
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
        },
      },
    })
    // The disabled server is omitted entirely.
    expect(config.mcpServers).not.toHaveProperty('archived')
  })

  test('renders remote servers with the http transport type and passes headers through', () => {
    const config = mapMcpToMcpServersConfig(
      {
        servers: {
          figma: {
            type: 'remote',
            url: 'https://mcp.figma.com/mcp',
            headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
            enabled: true,
          },
        },
      },
      { remoteTransportType: 'http' },
    )

    expect(config).toEqual({
      mcpServers: {
        figma: {
          type: 'http',
          url: 'https://mcp.figma.com/mcp',
          headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
        },
      },
    })
    // `type` is written before `url` so the harness reads the transport first.
    const entry = claudeCodeMcp.mapServer(
      {
        type: 'remote',
        url: 'https://mcp.figma.com/mcp',
        headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
        enabled: true,
      },
      'figma',
    )
    expect(Object.keys(entry ?? {})).toEqual(['type', 'url', 'headers'])
  })

  describe('collectClaudeCodeMcpDiagnostics', () => {
    test('emits one info hint when there is at least one server', () => {
      const diagnostics = claudeCodeMcp.collectDiagnostics?.({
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
      expect(diagnostics?.[0]).toMatchObject({
        severity: 'notice',
        code: 'mcp-pending-approval',
      })
    })

    test('emits nothing when there are zero servers', () => {
      const diagnostics = claudeCodeMcp.collectDiagnostics?.({ servers: [] })

      expect(diagnostics).toHaveLength(0)
    })
  })

  test('drops oauth and timeoutMs from remote servers silently', () => {
    const config = mapMcpToMcpServersConfig(
      {
        servers: {
          figma: {
            type: 'remote',
            url: 'https://mcp.figma.com/mcp',
            oauth: {
              scopes: ['files:read'],
              resource: 'https://mcp.figma.com',
            },
            timeoutMs: 15000,
            enabled: true,
          },
        },
      },
      { remoteTransportType: 'http' },
    )

    expect(config).toEqual({
      mcpServers: {
        figma: {
          type: 'http',
          url: 'https://mcp.figma.com/mcp',
        },
      },
    })
    expect(config.mcpServers.figma).not.toHaveProperty('oauth')
    expect(config.mcpServers.figma).not.toHaveProperty('timeoutMs')
  })
})
