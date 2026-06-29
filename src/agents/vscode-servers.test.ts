import { describe, expect, test } from 'vitest'

import {
  buildVscodeServersArtifact,
  validateVscodeServersOutput,
} from './vscode-servers.ts'

describe('vscodeServers mapper', () => {
  test('maps a local server to a stdio entry under the servers root key', () => {
    const artifact = buildVscodeServersArtifact({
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
    // The VS Code root key is `servers`, never the Claude-style `mcpServers`.
    expect(artifact.content).toContain('"servers"')
    expect(artifact.content).not.toContain('mcpServers')
  })

  test('maps a remote server to an http entry with its url and headers', () => {
    const artifact = buildVscodeServersArtifact({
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
    expect(artifact.config).toEqual({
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
      buildVscodeServersArtifact({
        servers: {
          broken: { type: 'remote', url: undefined, enabled: true },
        },
      }),
    ).toThrow(/require a URL/)
  })

  test('omits empty env and empty args rather than emitting empty containers', () => {
    const artifact = buildVscodeServersArtifact({
      servers: {
        bare: { type: 'local', command: 'serve', args: [], enabled: true },
      },
    })

    expect(artifact.config.servers.bare).toEqual({
      type: 'stdio',
      command: 'serve',
    })
    expect(artifact.config.servers.bare).not.toHaveProperty('args')
    expect(artifact.config.servers.bare).not.toHaveProperty('env')
  })

  test('omits headers when a remote server sends none', () => {
    const artifact = buildVscodeServersArtifact({
      servers: {
        plain: {
          type: 'remote',
          url: 'https://mcp.example.com/',
          enabled: true,
        },
      },
    })

    expect(artifact.config.servers.plain).toEqual({
      type: 'http',
      url: 'https://mcp.example.com/',
    })
    expect(artifact.config.servers.plain).not.toHaveProperty('headers')
  })

  test('drops oauth from remote servers silently', () => {
    const artifact = buildVscodeServersArtifact({
      servers: {
        figma: {
          type: 'remote',
          url: 'https://mcp.figma.com/mcp',
          oauth: { scopes: ['files:read'], resource: 'https://mcp.figma.com' },
          enabled: true,
        },
      },
    })

    expect(artifact.config.servers.figma).toEqual({
      type: 'http',
      url: 'https://mcp.figma.com/mcp',
    })
    expect(artifact.content).not.toContain('oauth')
  })

  test('omits a disabled server from the rendered config entirely', () => {
    const artifact = buildVscodeServersArtifact({
      servers: {
        archived: { enabled: false },
        live: { type: 'local', command: 'serve', args: [], enabled: true },
      },
    })

    expect(Object.keys(artifact.config.servers)).toEqual(['live'])
  })
})

describe('vscodeServers output validator', () => {
  test('accepts a well-formed stdio and http config', () => {
    const result = validateVscodeServersOutput({
      servers: {
        local: { type: 'stdio', command: 'node', args: ['s.js'] },
        remote: { type: 'http', url: 'https://mcp.example.com/' },
      },
    })

    expect(result).toEqual({ ok: true, errors: [] })
  })

  test('rejects a stdio entry missing its command', () => {
    const result = validateVscodeServersOutput({
      servers: { local: { type: 'stdio' } },
    })

    expect(result.ok).toBe(false)
    expect(result.errors).toContain(
      'servers.local.command must be a non-empty string',
    )
  })

  test('rejects an http entry whose url is not an http(s) URL', () => {
    const result = validateVscodeServersOutput({
      servers: { remote: { type: 'http', url: 'ftp://nope' } },
    })

    expect(result.ok).toBe(false)
    expect(result.errors).toContain('servers.remote.url must be an http(s) URL')
  })

  test('rejects an entry with an unknown transport type', () => {
    const result = validateVscodeServersOutput({
      servers: { weird: { type: 'grpc' } },
    })

    expect(result.ok).toBe(false)
    expect(result.errors[0]).toMatch(/must be "stdio", "http", or "sse"/)
  })

  test('rejects a non-object root and a non-object servers map', () => {
    expect(validateVscodeServersOutput(null)).toEqual({
      ok: false,
      errors: ['root must be an object'],
    })
    expect(validateVscodeServersOutput({ servers: [] })).toEqual({
      ok: false,
      errors: ['servers must be an object'],
    })
  })
})
