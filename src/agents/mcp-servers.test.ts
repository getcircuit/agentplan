import { describe, expect, test } from 'vitest'

import { mapMcpToMcpServersConfig } from './mcp-servers.ts'

describe('mcpServers family builder', () => {
  const remoteConfig = {
    servers: {
      figma: {
        type: 'remote' as const,
        url: 'https://mcp.figma.com/mcp',
        headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
        enabled: true,
      },
    },
  }

  test('omits the remote transport type by default', () => {
    const config = mapMcpToMcpServersConfig(remoteConfig)

    expect(config).toEqual({
      mcpServers: {
        figma: {
          url: 'https://mcp.figma.com/mcp',
          headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
        },
      },
    })
  })

  test('emits type http on remote entries when the option is set', () => {
    const config = mapMcpToMcpServersConfig(remoteConfig, {
      remoteTransportType: 'http',
    })

    expect(config).toEqual({
      mcpServers: {
        figma: {
          type: 'http',
          url: 'https://mcp.figma.com/mcp',
          headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
        },
      },
    })
    // type before url so the harness reads the transport first.
    expect(Object.keys(config.mcpServers.figma)).toEqual([
      'type',
      'url',
      'headers',
    ])
  })

  test('the option does not add a type to local entries', () => {
    const config = mapMcpToMcpServersConfig(
      {
        servers: {
          docs: { type: 'local', command: 'node', args: [], enabled: true },
        },
      },
      { remoteTransportType: 'http' },
    )

    expect(config).toEqual({
      mcpServers: { docs: { command: 'node' } },
    })
  })
})
