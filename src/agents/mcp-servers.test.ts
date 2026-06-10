import { describe, expect, test } from 'vitest'

import {
  buildMcpServersArtifact,
  validateMcpServersOutput,
} from './mcp-servers.ts'

describe('mcpServers family builder', () => {
  const remoteConfig = {
    targets: {},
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
    const artifact = buildMcpServersArtifact(remoteConfig)

    expect(artifact.config).toEqual({
      mcpServers: {
        figma: {
          url: 'https://mcp.figma.com/mcp',
          headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
        },
      },
    })
  })

  test('emits type http on remote entries when the option is set', () => {
    const artifact = buildMcpServersArtifact(remoteConfig, {
      remoteTransportType: 'http',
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
    // type before url so the harness reads the transport first.
    expect(artifact.content.indexOf('"type"')).toBeLessThan(
      artifact.content.indexOf('"url"'),
    )
  })

  test('the option does not add a type to local entries', () => {
    const artifact = buildMcpServersArtifact(
      {
        targets: {},
        servers: {
          docs: { type: 'local', command: 'node', args: [], enabled: true },
        },
      },
      { remoteTransportType: 'http' },
    )

    expect(artifact.config).toEqual({
      mcpServers: { docs: { command: 'node' } },
    })
  })
})

describe('validateMcpServersOutput', () => {
  test('accepts type http on a remote entry', () => {
    const result = validateMcpServersOutput({
      mcpServers: {
        figma: { type: 'http', url: 'https://mcp.figma.com/mcp' },
      },
    })

    expect(result.ok).toBe(true)
  })

  test('accepts a remote entry without a type', () => {
    const result = validateMcpServersOutput({
      mcpServers: { figma: { url: 'https://mcp.figma.com/mcp' } },
    })

    expect(result.ok).toBe(true)
  })

  test('rejects a transport type other than http on a remote entry', () => {
    const result = validateMcpServersOutput({
      mcpServers: { figma: { type: 'sse', url: 'https://mcp.figma.com/mcp' } },
    })

    expect(result).toEqual({
      ok: false,
      errors: ['mcpServers.figma.type must be "http" when present'],
    })
  })

  test('rejects a type on a local entry', () => {
    const result = validateMcpServersOutput({
      mcpServers: { docs: { type: 'http', command: 'node' } },
    })

    expect(result).toEqual({
      ok: false,
      errors: ['mcpServers.docs.type is not valid on local servers'],
    })
  })
})
