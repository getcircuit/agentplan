import type { McpConfig, McpOAuthConfig } from '../mcp/validator.ts'
import type { Diagnostic } from '../diagnostics.ts'
import type { AgentMcpDiagnosticInput } from './mcp-diagnostics.ts'

/**
 * The single top-level container key opencode owns its MCP server entries under.
 * Placed in the opencode surface's `entryLocation.containerPath`, so the same
 * value builds the splice strategy and is exposed (as the head segment) via the
 * projected `mcpContainerKey` the settings-target registry reserves — they can
 * never drift.
 */
const OPENCODE_MCP_CONTAINER_KEY = 'mcp'

/**
 * opencode substitutes `{env:VAR}` anywhere in a config string value
 * (opencode.ai/docs/mcp-servers). `$VAR` is NOT substitution for opencode; it
 * stays a literal, so it must not pass the secrets gate there.
 */
const OPENCODE_ENV_REFERENCE = /\{env:[A-Za-z_][A-Za-z0-9_]*\}/

type OpencodeLocalMcpEntry = {
  type: 'local'
  command?: string[]
  environment?: Record<string, string>
  enabled: boolean
  timeout?: number
}

type OpencodeRemoteMcpEntry = {
  type: 'remote'
  url?: string
  headers?: Record<string, string>
  oauth?: McpOAuthConfig
  enabled: boolean
  timeout?: number
}

type OpencodeDisabledMcpEntry = {
  enabled: false
}

type OpencodeMcpEntry =
  | OpencodeDisabledMcpEntry
  | OpencodeLocalMcpEntry
  | OpencodeRemoteMcpEntry

type OpencodeMcpConfig = {
  $schema: string
  mcp: Record<string, OpencodeMcpEntry>
}

const OPENCODE_SCHEMA_URL = 'https://opencode.ai/config.json'

/**
 * opencode authorizes remote MCP servers at runtime, and not every MCP
 * provider lists opencode in its supported client set even when the JSON
 * contract matches. Emit one diagnostic per remote server that declares
 * OAuth so the user knows which entry to probe with
 * `opencode mcp debug <server>` before trusting the materialized config.
 *
 * The predicate is positive: `oauth === true` or an OAuth options object.
 * `oauth === false` is an explicit opt-out and `undefined` is the default
 * (no OAuth), neither of which warrants the warning.
 *
 * `input.servers` is already the set that will emit on opencode's artifact
 * (see AgentMcpDiagnosticInput), so this only narrows by transport + OAuth.
 */
function collectOpencodeMcpDiagnostics(
  input: AgentMcpDiagnosticInput,
): Diagnostic[] {
  return input.servers
    .filter(
      ({ server }) =>
        server.type === 'remote' && hasOAuthDeclared(server.oauth),
    )
    .map(({ name }) => ({
      severity: 'warning' as const,
      code: 'mcp-remote-oauth-runtime',
      summary: 'Remote OAuth MCP server may need provider-side client support',
      detail:
        'opencode authorizes remote MCP servers at runtime, and provider OAuth compatibility can be client-specific. The generated opencode.json is syntactically valid but the handshake may still fail.',
      source: name,
      fix: {
        kind: 'run' as const,
        command: `opencode mcp debug ${name}`,
      },
    }))
}

function hasOAuthDeclared(oauth: McpOAuthConfig | undefined): boolean {
  if (oauth === true) return true
  if (typeof oauth === 'object' && oauth !== null) return true
  return false
}

/**
 * Maps every canonical server to opencode's `{ $schema, mcp: {...} }` container
 * shape. Disabled servers map to `{ enabled: false }` (opencode persists
 * disablement in the config). The per-entry values are byte-identical to what
 * the owned-entry planner splices into opencode.json, so this doubles as the
 * container oracle in tests.
 */
function mapMcpToOpencodeConfig(mcp: McpConfig): OpencodeMcpConfig {
  return {
    $schema: OPENCODE_SCHEMA_URL,
    mcp: Object.fromEntries(
      Object.entries(mcp.servers)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, server]) => [name, mapServer(server)]),
    ),
  }
}

// The canonical cwd field is dropped silently: opencode's config schema has no
// working-directory key. See docs/output-families.md.
function mapServer(server: McpConfig['servers'][string]): OpencodeMcpEntry {
  if (!server.enabled) {
    return { enabled: false }
  }

  if (server.type === 'local') {
    const entry: OpencodeLocalMcpEntry = {
      type: 'local',
      enabled: server.enabled,
    }

    if (server.command) {
      entry.command = [server.command, ...server.args]
    }

    if (server.env) {
      entry.environment = server.env
    }

    if (server.timeoutMs !== undefined) {
      entry.timeout = server.timeoutMs
    }

    return entry
  }

  if (server.type === 'remote') {
    const entry: OpencodeRemoteMcpEntry = {
      type: 'remote',
      enabled: server.enabled,
    }

    if (server.url) {
      entry.url = server.url
    }

    if (server.headers) {
      entry.headers = server.headers
    }

    if (server.oauth !== undefined) {
      entry.oauth = server.oauth
    }

    if (server.timeoutMs !== undefined) {
      entry.timeout = server.timeoutMs
    }

    return entry
  }

  return { enabled: false }
}

/**
 * The per-server value opencode writes for one canonical MCP server: exactly the
 * shape {@link mapMcpToOpencodeConfig} places under each `mcp.<name>` key.
 * Exposed for the owned-entry planner. A disabled server maps to
 * `{ enabled: false }` because opencode persists disablement in the config.
 */
function mapOpencodeServerEntry(
  server: McpConfig['servers'][string],
): OpencodeMcpEntry {
  return mapServer(server)
}

export {
  collectOpencodeMcpDiagnostics,
  mapMcpToOpencodeConfig,
  mapOpencodeServerEntry,
  OPENCODE_ENV_REFERENCE,
  OPENCODE_MCP_CONTAINER_KEY,
  OPENCODE_SCHEMA_URL,
}
export type { OpencodeMcpConfig, OpencodeMcpEntry }
