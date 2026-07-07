import { describe, expect, test } from 'vitest'

import { mapVscodeServersEntry } from './vscode-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// The deleted whole-file builder assembled the `{ servers: {...} }` container by
// mapping every enabled server (sorted) through the kept per-server mapper. This
// reproduces that container assembly so the container-shape assertions keep
// their pinning power against the live `mapVscodeServersEntry`.
function mapToVscodeServers(mcp: McpConfig) {
  return {
    servers: Object.fromEntries(
      Object.entries(mcp.servers)
        .filter(([, server]) => server.enabled)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, server]) => [name, mapVscodeServersEntry(server)]),
    ),
  }
}

describe('vscodeServers mapper', () => {
  test('maps a local server to a stdio entry under the servers root key', () => {
    const config = mapToVscodeServers({
      servers: {
        docs: {
          type: 'local',
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          enabled: true,
        },
      },
    })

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
    // The VS Code root key is `servers`, never the Claude-style `mcpServers`.
    expect(Object.keys(config)).toEqual(['servers'])
  })

  test('maps a remote server to an http entry with its url and headers', () => {
    const config = mapToVscodeServers({
      servers: {
        github: {
          type: 'remote',
          url: 'https://api.githubcopilot.com/mcp/',
          headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' },
          enabled: true,
        },
      },
    })

    // No http/sse discriminant exists canonically, so every remote is `http`.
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

  test('throws when an enabled remote server has no url', () => {
    expect(() =>
      mapVscodeServersEntry({ type: 'remote', url: undefined, enabled: true }),
    ).toThrow(/require a URL/)
  })

  test('omits empty env and empty args rather than emitting empty containers', () => {
    const config = mapToVscodeServers({
      servers: {
        bare: { type: 'local', command: 'serve', args: [], enabled: true },
      },
    })

    expect(config.servers.bare).toEqual({
      type: 'stdio',
      command: 'serve',
    })
    expect(config.servers.bare).not.toHaveProperty('args')
    expect(config.servers.bare).not.toHaveProperty('env')
  })

  test('omits headers when a remote server sends none', () => {
    const config = mapToVscodeServers({
      servers: {
        plain: {
          type: 'remote',
          url: 'https://mcp.example.com/',
          enabled: true,
        },
      },
    })

    expect(config.servers.plain).toEqual({
      type: 'http',
      url: 'https://mcp.example.com/',
    })
    expect(config.servers.plain).not.toHaveProperty('headers')
  })

  test('drops oauth from remote servers silently', () => {
    const config = mapToVscodeServers({
      servers: {
        figma: {
          type: 'remote',
          url: 'https://mcp.figma.com/mcp',
          oauth: { scopes: ['files:read'], resource: 'https://mcp.figma.com' },
          enabled: true,
        },
      },
    })

    expect(config.servers.figma).toEqual({
      type: 'http',
      url: 'https://mcp.figma.com/mcp',
    })
    expect(config.servers.figma).not.toHaveProperty('oauth')
  })

  test('omits a disabled server from the rendered config entirely', () => {
    const config = mapToVscodeServers({
      servers: {
        archived: { enabled: false },
        live: { type: 'local', command: 'serve', args: [], enabled: true },
      },
    })

    expect(Object.keys(config.servers)).toEqual(['live'])
  })
})
