import { buildMcpServersArtifact, mapMcpServersEntry } from './mcp-servers.ts'
import type { McpServersArtifact, McpServersEntry } from './mcp-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Junie reads the common mcpServers JSON shape: local command/args/env and
// remote url/headers. Remote servers that require OAuth use the same
// url/headers entry; Junie completes authorization interactively at runtime via
// its `/mcp` Authorize action, so there is no OAuth config field to map and
// OAuth servers are not rejected. See docs/mcp-harness-support.md for the source.
function buildJunieMcpArtifact(mcp: McpConfig): McpServersArtifact {
  return buildMcpServersArtifact(mcp)
}

/**
 * The per-server value Junie writes under `mcpServers.<name>` in its project
 * `.junie/mcp/mcp.json`, or `undefined` to OMIT the server — byte-identical to
 * what {@link buildJunieMcpArtifact} places there. Exposed for the owned-entry
 * planner (design-04): Junie's MCP Installation Assistant writes servers into
 * the same file, so agentplan owns only its own server entries, not the whole
 * file. Junie omits the remote transport `type` (like Cursor), so no options are
 * passed. A disabled server maps to `undefined` (omitted), matching the
 * whole-file renderer (supportsDisabledEntries is false).
 */
function mapJunieServerEntry(
  server: McpConfig['servers'][string],
): McpServersEntry | undefined {
  if (!server.enabled) return undefined
  return mapMcpServersEntry(server, {})
}

export { buildJunieMcpArtifact, mapJunieServerEntry }
