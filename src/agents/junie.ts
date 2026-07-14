import { mapMcpServersEntry } from './mcp-servers.ts'
import type { McpServersEntry } from './mcp-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Junie reads the common mcpServers JSON shape: local command/args/env and
// remote url/headers. Remote servers that require OAuth use the same
// url/headers entry; Junie completes authorization interactively at runtime via
// its `/mcp` Authorize action, so there is no OAuth config field to map and
// OAuth servers are not rejected. See docs/mcp-harness-support.md for the source.

/**
 * The per-server value Junie writes under `mcpServers.<name>` in its project
 * `.junie/mcp/mcp.json`, or `undefined` to OMIT the server. Junie's MCP
 * Installation Assistant writes servers into the same file, so agentplan owns
 * only its own server entries via the owned-entry planner (design-04), not the
 * whole file. Junie omits the remote transport `type` (like Cursor), so no
 * options are passed. A disabled server maps to `undefined` (omitted): Junie has
 * no in-file disabled stub.
 */
function mapJunieServerEntry(
  server: McpConfig['servers'][string],
): McpServersEntry | undefined {
  if (!server.enabled) return undefined
  return mapMcpServersEntry(server, {})
}

/**
 * Junie references env vars in `.junie/mcp/mcp.json` two documented ways: bare
 * `$VAR` in the `env` map, and `${env:VAR}` in remote headers
 * (junie.jetbrains.com/docs/junie-cli-mcp-configuration.html). Both count as
 * indirection here; the `${env:...}` alternative is tried first so a header value
 * is not mis-read as a bare `$env` reference.
 */
const JUNIE_ENV_REFERENCE =
  /\$\{env:[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/

export { JUNIE_ENV_REFERENCE, mapJunieServerEntry }
