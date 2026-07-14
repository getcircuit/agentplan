// The `mcpServers` output family: the common `{ "mcpServers": { ... } }` JSON
// shape that Claude Code, Cursor, Junie, and Gemini all consume. Owns the
// per-server mapper the owned-entry planner splices into each harness's
// user-owned config file.

import type { McpConfig } from '../mcp/validator.ts'

/**
 * The single top-level container key the whole `mcpServers` family owns its MCP
 * server entries under. Claude Code, Cursor, Junie, and Gemini all read servers
 * from `mcpServers.<name>`, so the family fact lives here once and each adapter
 * references it for its surface `containerKey` and strategy `containerPath`.
 */
const MCP_SERVERS_CONTAINER_KEY = 'mcpServers'

type McpServersLocalEntry = {
  command: string
  args?: string[]
  env?: Record<string, string>
}

type McpServersRemoteEntry = {
  // Claude Code's project `.mcp.json` tags remote HTTP entries with
  // `type: "http"` (verified against https://code.claude.com/docs/en/mcp on
  // 2026-06-10). Cursor and Junie omit the field: their official JSON examples
  // carry no transport marker. The option below selects which shape is emitted.
  type?: 'http'
  url: string
  headers?: Record<string, string>
}

type McpServersEntry = McpServersLocalEntry | McpServersRemoteEntry

type McpServersConfig = {
  mcpServers: Record<string, McpServersEntry>
}

// Per-harness rendering knobs. `remoteTransportType` is set only for Claude
// Code and Gemini, whose entries require a transport `type` on remote HTTP
// entries; Cursor and Junie leave it unset so their entries stay url-only.
type McpServersBuildOptions = {
  remoteTransportType?: 'http'
}

/**
 * Maps every enabled canonical server to the shared `{ mcpServers: {...} }`
 * container shape. The per-entry values are byte-identical to what each harness
 * writes into its own file, so this doubles as the owned-entry container oracle
 * in tests.
 */
function mapMcpToMcpServersConfig(
  mcp: McpConfig,
  options: McpServersBuildOptions = {},
): McpServersConfig {
  return {
    mcpServers: Object.fromEntries(
      Object.entries(mcp.servers)
        .filter(([, server]) => server.enabled)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, server]) => [name, mapMcpServersEntry(server, options)]),
    ),
  }
}

// Canonical fields without an mcpServers equivalent are dropped silently:
// timeoutMs (the format has no timeout key), cwd (no working-directory key),
// and oauth (these harnesses authorize remotes interactively at runtime).
// See docs/output-families.md for the per-family field matrix.
function mapMcpServersEntry(
  server: McpConfig['servers'][string],
  options: McpServersBuildOptions,
): McpServersEntry {
  if (!server.enabled) {
    throw new Error('disabled MCP servers must be omitted before mapping')
  }

  if (server.type === 'remote') {
    if (!server.url) {
      throw new Error('enabled remote MCP servers require a URL')
    }

    // `type` is written first so the harness reads the transport before the URL,
    // matching Claude Code's documented entry ordering.
    const entry: McpServersRemoteEntry = options.remoteTransportType
      ? { type: options.remoteTransportType, url: server.url }
      : { url: server.url }

    if (server.headers) {
      entry.headers = server.headers
    }

    return entry
  }

  if (!server.command) {
    throw new Error('enabled local MCP servers require a command')
  }

  const entry: McpServersLocalEntry = { command: server.command }

  if (server.args.length > 0) {
    entry.args = server.args
  }

  if (server.env) {
    entry.env = server.env
  }

  return entry
}

export {
  MCP_SERVERS_CONTAINER_KEY,
  mapMcpServersEntry,
  mapMcpToMcpServersConfig,
}
export type { McpServersBuildOptions, McpServersConfig, McpServersEntry }
