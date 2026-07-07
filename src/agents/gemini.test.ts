import { describe, expect, test } from 'vitest'

import { mapMcpToMcpServersConfig } from './mcp-servers.ts'

describe('Gemini CLI MCP package', () => {
  test('builds .gemini/settings.json mcpServers for local servers and omits disabled servers', () => {
    // Gemini tags remote entries with the http transport type.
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

  test('renders remote servers as url + type http (Streamable HTTP), not the deprecated httpUrl', () => {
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
    // Gemini deprecated httpUrl in favor of url + type; never emit it.
    expect(config.mcpServers.figma).not.toHaveProperty('httpUrl')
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
