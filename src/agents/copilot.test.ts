import { describe, expect, test } from 'vitest'

import { mapVscodeServersEntry } from './vscode-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Copilot has no whole-config mapper; the deleted builder assembled the
// `{ servers: {...} }` container by mapping every enabled server (sorted)
// through the kept per-server mapper. This reproduces that assembly so the
// container-shape assertions keep their pinning power.
function mapToCopilotServers(mcp: McpConfig) {
  return {
    servers: Object.fromEntries(
      Object.entries(mcp.servers)
        .filter(([, server]) => server.enabled)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, server]) => [name, mapVscodeServersEntry(server)]),
    ),
  }
}

describe('GitHub Copilot MCP package', () => {
  test('renders local servers under the servers root key with type: "stdio"', () => {
    const config = mapToCopilotServers({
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
    expect(config).toEqual({
      servers: {
        docs: {
          type: 'stdio',
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
        },
      },
    })
    // The root key is `servers`, never the Claude-style `mcpServers`.
    expect(Object.keys(config)).toEqual(['servers'])
    // Disabled servers are omitted (VS Code toggles enablement in the UI, not
    // in `.vscode/mcp.json`).
    expect(config.servers).not.toHaveProperty('archived')
  })

  test('renders remote servers as type: "http" with url and optional headers', () => {
    const config = mapToCopilotServers({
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
    expect(config).toEqual({
      servers: {
        github: {
          type: 'http',
          url: 'https://api.githubcopilot.com/mcp/',
          headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' },
        },
      },
    })
  })

  test('drops oauth and timeoutMs from remote servers silently', () => {
    const config = mapToCopilotServers({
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

    expect(config).toEqual({
      servers: { figma: { type: 'http', url: 'https://mcp.figma.com/mcp' } },
    })
    expect(config.servers.figma).not.toHaveProperty('oauth')
    expect(config.servers.figma).not.toHaveProperty('timeoutMs')
  })
})
