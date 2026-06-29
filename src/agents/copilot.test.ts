import { describe, expect, test } from 'vitest'

import { buildCopilotMcpArtifact } from './copilot.ts'
import { validateVscodeServersOutput } from './vscode-servers.ts'

describe('GitHub Copilot MCP package', () => {
  test('renders local servers under the servers root key with type: "stdio"', () => {
    const artifact = buildCopilotMcpArtifact({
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

    // The VS Code shape uses `servers`, not `mcpServers`, and requires an
    // explicit `type: "stdio"` on each local entry.
    expect(artifact.config).toEqual({
      servers: {
        docs: {
          type: 'stdio',
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
        },
      },
    })
    expect(artifact.content).toContain('"servers"')
    expect(artifact.content).not.toContain('mcpServers')
    // Disabled servers are omitted (VS Code toggles enablement in the UI, not
    // in `.vscode/mcp.json`).
    expect(artifact.content).not.toContain('archived')
  })

  test('renders remote servers as type: "http" with url and optional headers', () => {
    const artifact = buildCopilotMcpArtifact({
      servers: {
        github: {
          type: 'remote',
          url: 'https://api.githubcopilot.com/mcp/',
          headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' },
          enabled: true,
        },
      },
    })

    // VS Code `.vscode/mcp.json` requires a transport `type` on remote entries.
    // All canonical remote servers default to `type: "http"` because the
    // canonical McpConfig has no http/sse discriminant.
    expect(artifact.config).toEqual({
      servers: {
        github: {
          type: 'http',
          url: 'https://api.githubcopilot.com/mcp/',
          headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' },
        },
      },
    })
    expect(artifact.content).toContain('"type": "http"')
  })

  test('drops oauth and timeoutMs from remote servers silently', () => {
    const artifact = buildCopilotMcpArtifact({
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
      servers: { figma: { type: 'http', url: 'https://mcp.figma.com/mcp' } },
    })
    expect(artifact.content).not.toContain('oauth')
    expect(artifact.content).not.toContain('timeout')
  })

  test('round-trips through the vscodeServers validator', () => {
    const artifact = buildCopilotMcpArtifact({
      servers: {
        docs: {
          type: 'local',
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          enabled: true,
        },
        github: {
          type: 'remote',
          url: 'https://api.githubcopilot.com/mcp/',
          enabled: true,
        },
      },
    })

    // The serialized content parses back to the same config and passes the
    // family validator, proving the renderer and validator agree.
    expect(JSON.parse(artifact.content)).toEqual(artifact.config)
    expect(validateVscodeServersOutput(artifact.config)).toEqual({
      ok: true,
      errors: [],
    })
  })

  test('validator rejects a remote entry missing a url', () => {
    const result = validateVscodeServersOutput({
      servers: {
        broken: { type: 'http' },
      },
    })

    expect(result.ok).toBe(false)
    expect(result.errors).toContain('servers.broken.url must be an http(s) URL')
  })

  test('validator rejects a local entry missing a command', () => {
    const result = validateVscodeServersOutput({
      servers: {
        broken: { type: 'stdio' },
      },
    })

    expect(result.ok).toBe(false)
    expect(result.errors).toContain(
      'servers.broken.command must be a non-empty string',
    )
  })

  test('validator rejects an entry with an unknown type', () => {
    const result = validateVscodeServersOutput({
      servers: {
        broken: { type: 'local', command: 'node' },
      },
    })

    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('servers.broken.type'))).toBe(
      true,
    )
  })
})
