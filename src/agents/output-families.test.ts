import { describe, expect, test } from 'vitest'

import {
  buildCodexMcpArtifact,
  mapMcpToCodexEntries,
  validateCodexMcpTomlContent,
} from './codex/index.ts'
import {
  buildMcpServersArtifact,
  mapMcpToMcpServersConfig,
} from './mcp-servers.ts'
import {
  MCP_OUTPUT_FAMILIES,
  validateMcpOutputFamilyContent,
  validateMcpOutputFamilyArtifact,
} from './output-families.ts'

describe('MCP output families', () => {
  test('declares opencode, common mcpServers, and vscodeServers adapters', () => {
    expect(Object.keys(MCP_OUTPUT_FAMILIES).sort()).toEqual([
      'codexToml',
      'mcpServers',
      'opencode',
      'vscodeServers',
    ])
    expect(MCP_OUTPUT_FAMILIES.codexToml.validateArtifact).toBeNull()
    expect(typeof MCP_OUTPUT_FAMILIES.codexToml.validateContent).toBe(
      'function',
    )
    expect(typeof MCP_OUTPUT_FAMILIES.opencode.validateArtifact).toBe(
      'function',
    )
    expect(typeof MCP_OUTPUT_FAMILIES.mcpServers.validateArtifact).toBe(
      'function',
    )
    expect(typeof MCP_OUTPUT_FAMILIES.vscodeServers.validateArtifact).toBe(
      'function',
    )
  })

  test('validates vscodeServers artifacts under the servers root key', () => {
    // VS Code requires explicit `type` on every entry.
    expect(
      validateMcpOutputFamilyArtifact('vscodeServers', {
        servers: {
          docs: {
            type: 'stdio',
            command: 'node',
            args: ['docs.js'],
            env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          },
          github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' },
        },
      }),
    ).toEqual([])

    // Root must be `servers`, not `mcpServers`, and error paths must name `servers`.
    expect(
      validateMcpOutputFamilyArtifact('vscodeServers', {
        mcpServers: { docs: { type: 'stdio', command: 'node' } },
      }),
    ).toEqual(['servers must be an object'])

    // Remote entries require a valid http(s) url.
    expect(
      validateMcpOutputFamilyArtifact('vscodeServers', {
        servers: { remote: { type: 'http', url: 'ftp://mcp.example.com' } },
      }),
    ).toEqual(['servers.remote.url must be an http(s) URL'])

    // Entries without a type are rejected.
    expect(
      validateMcpOutputFamilyArtifact('vscodeServers', {
        servers: { docs: { command: 'node' } },
      }),
    ).toEqual([
      expect.stringContaining(
        'servers.docs.type must be "stdio", "http", or "sse"',
      ),
    ])
  })

  test('validates common local and remote mcpServers artifacts', () => {
    expect(
      validateMcpOutputFamilyArtifact('mcpServers', {
        mcpServers: {
          docs: {
            command: 'node',
            args: ['docs.js'],
            env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          },
          remote: {
            url: 'https://mcp.example.com/sse',
            headers: { Authorization: 'Bearer ${MCP_TOKEN}' },
          },
        },
      }),
    ).toEqual([])
  })

  test('builds common mcpServers artifacts from canonical MCP config', () => {
    const artifact = buildMcpServersArtifact({
      servers: {
        archived: { enabled: false },
        docs: {
          type: 'local',
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          enabled: true,
        },
        remote: {
          type: 'remote',
          url: 'https://mcp.example.com/sse',
          headers: { Authorization: 'Bearer ${MCP_TOKEN}' },
          oauth: { resource: 'https://auth.example.com' },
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
        remote: {
          url: 'https://mcp.example.com/sse',
          headers: { Authorization: 'Bearer ${MCP_TOKEN}' },
        },
      },
    })
    expect(artifact.content).toBe(
      `${JSON.stringify(artifact.config, null, 2)}\n`,
    )
    expect(artifact.content).not.toContain('archived')
    expect(artifact.content).not.toContain('OAUTH_CLIENT_ID')
    expect(
      validateMcpOutputFamilyArtifact('mcpServers', artifact.config),
    ).toEqual([])
  })

  test('builds Codex TOML artifacts from canonical MCP config', () => {
    const artifact = buildCodexMcpArtifact({
      servers: {
        archived: {
          type: 'remote',
          enabled: false,
          url: 'https://disabled.example.com/secret',
          headers: { Authorization: 'Bearer inactive-secret' },
        },
        docs: {
          type: 'local',
          command: 'node',
          args: ['scripts/mcp/docs.js'],
          cwd: '.',
          env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          timeoutMs: 5000,
          enabled: true,
        },
        remote: {
          type: 'remote',
          url: 'https://mcp.example.com/sse',
          headers: { Authorization: 'Bearer ${MCP_TOKEN}' },
          oauth: {
            resource: 'https://mcp.example.com/',
            scopes: ['repo', 'read:user'],
          },
          timeoutMs: 7000,
          enabled: true,
        },
      },
    })

    expect(artifact.content).toBe(
      ` [mcp_servers."archived"]
enabled = false

[mcp_servers."docs"]
command = "node"
args = ["scripts/mcp/docs.js"]
cwd = "."
enabled = true
startup_timeout_ms = 5000

[mcp_servers."docs".env]
DOCS_TOKEN = "\${DOCS_TOKEN}"

[mcp_servers."remote"]
url = "https://mcp.example.com/sse"
enabled = true
startup_timeout_ms = 7000
scopes = ["repo", "read:user"]
oauth_resource = "https://mcp.example.com/"

[mcp_servers."remote".http_headers]
Authorization = "Bearer \${MCP_TOKEN}"
`.replace(/^ /, ''),
    )
    expect(artifact.content).not.toContain('disabled.example.com')
    expect(artifact.content).not.toContain('inactive-secret')
    expect(validateCodexMcpTomlContent(artifact.content)).toEqual({
      ok: true,
      errors: [],
    })
  })

  test('maps Codex entries without empty optional fields', () => {
    expect(
      mapMcpToCodexEntries({
        servers: {
          docs: {
            type: 'local',
            command: 'node',
            args: [],
            enabled: true,
          },
          remote: {
            type: 'remote',
            url: 'https://mcp.example.com',
            oauth: true,
            enabled: true,
          },
        },
      }),
    ).toEqual({
      docs: { command: 'node', enabled: true },
      remote: { url: 'https://mcp.example.com', enabled: true },
    })
  })

  test('reports Codex TOML subset errors', () => {
    expect(
      validateCodexMcpTomlContent(`[mcp_servers."docs"]
command = "node"
url = "https://mcp.example.com"

[mcp_servers."disabled"]
enabled = false
url = "https://mcp.example.com"

`).errors,
    ).toEqual([
      'mcp_servers.docs must not include both command and url',
      'mcp_servers.disabled.url is not valid when disabled',
    ])

    expect(
      validateCodexMcpTomlContent(`[mcp_servers."bad"]
args = [1]

`).errors,
    ).toEqual(['line 2: array must contain only strings'])

    expect(
      validateMcpOutputFamilyContent('codexToml', 'enabled = true\n'),
    ).toEqual(['line 1: value must be inside mcp_servers table'])
  })

  test('maps Codex OAuth resource and scopes into TOML fields', () => {
    const artifact = buildCodexMcpArtifact({
      servers: {
        remote: {
          type: 'remote',
          url: 'https://mcp.example.com',
          oauth: {
            resource: 'https://auth.example.com',
            scopes: ['read', 'write'],
          },
          enabled: true,
        },
      },
    })

    expect(artifact.content).toContain(
      'oauth_resource = "https://auth.example.com"',
    )
    expect(artifact.content).toContain('scopes = ["read", "write"]')
  })

  test('escapes U+007F so the written TOML stays parseable', () => {
    // JSON.stringify leaves DEL literal; TOML forbids unescaped control
    // characters, and Codex's strict parser rejects the whole config file.
    const artifact = buildCodexMcpArtifact({
      servers: {
        docs: {
          type: 'local',
          command: 'node',
          args: [],
          env: { WEIRD: 'before\u007Fafter' },
          enabled: true,
        },
      },
    })

    expect(artifact.content).toContain('WEIRD = "before\\u007Fafter"')
    expect(artifact.content).not.toContain('\u007F')
    expect(validateCodexMcpTomlContent(artifact.content).errors).toEqual([])
  })

  test('rejects lone surrogates instead of writing invalid TOML', () => {
    // TOML \uXXXX escapes must be Unicode scalar values. Failing closed beats
    // writing a config.toml Codex cannot parse.
    expect(() =>
      buildCodexMcpArtifact({
        servers: {
          docs: {
            type: 'local',
            command: 'node',
            args: [],
            env: { BAD: 'broken\uD800value' },
            enabled: true,
          },
        },
      }),
    ).toThrow('lone surrogate')
  })

  test('omits empty local args and absent env or headers', () => {
    expect(
      mapMcpToMcpServersConfig({
        servers: {
          docs: {
            type: 'local',
            command: 'node',
            args: [],
            enabled: true,
          },
          remote: {
            type: 'remote',
            url: 'https://mcp.example.com',
            enabled: true,
          },
        },
      }),
    ).toEqual({
      mcpServers: {
        docs: { command: 'node' },
        remote: { url: 'https://mcp.example.com' },
      },
    })
  })

  test('reports common mcpServers shape errors', () => {
    expect(
      validateMcpOutputFamilyArtifact('mcpServers', {
        mcpServers: {
          docs: { args: ['docs.js'], env: { DOCS_TOKEN: 123 } },
          remote: { url: 'ftp://mcp.example.com', headers: 'bad' },
        },
      }),
    ).toEqual([
      'mcpServers.docs.command must be a non-empty string',
      'mcpServers.docs.env.DOCS_TOKEN must be a string',
      'mcpServers.remote.url must be an http(s) URL',
      'mcpServers.remote.headers must be an object',
    ])
  })

  test('dispatches opencode validation through the output-family adapter', () => {
    expect(
      validateMcpOutputFamilyArtifact('opencode', {
        $schema: 'https://opencode.ai/config.json',
        mcp: {
          docs: { type: 'local', command: ['node', 'docs.js'], enabled: true },
        },
      }),
    ).toEqual([])
  })
})
