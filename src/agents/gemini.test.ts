import { describe, expect, test } from 'vitest'

import { buildGeminiMcpArtifact } from './gemini.ts'

describe('Gemini CLI MCP package', () => {
  test('builds .gemini/settings.json mcpServers for local servers and omits disabled servers', () => {
    const artifact = buildGeminiMcpArtifact({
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
    expect(artifact.content).not.toContain('archived')
  })

  test('renders remote servers as url + type http (Streamable HTTP), not the deprecated httpUrl', () => {
    const artifact = buildGeminiMcpArtifact({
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
    // Gemini deprecated httpUrl in favor of url + type; never emit it.
    expect(artifact.content).not.toContain('httpUrl')
  })

  test('drops oauth and timeoutMs from remote servers silently', () => {
    const artifact = buildGeminiMcpArtifact({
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
    expect(artifact.content).not.toContain('timeout')
  })
})
