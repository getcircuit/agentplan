import { describe, expect, test } from 'vitest'

import { buildClaudeCodeMcpArtifact } from './claude-code.ts'

describe('Claude Code MCP package', () => {
  test('builds project mcpServers output for local servers and omits disabled servers', () => {
    const artifact = buildClaudeCodeMcpArtifact({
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

  test('rejects remote servers until Claude transport type mapping is implemented', () => {
    expect(() =>
      buildClaudeCodeMcpArtifact({
        targets: {},
        servers: {
          remote: {
            type: 'remote',
            url: 'https://mcp.example.com/sse',
            enabled: true,
          },
        },
      }),
    ).toThrow(
      'Claude Code MCP materialization does not support remote servers yet: remote',
    )
  })
})
