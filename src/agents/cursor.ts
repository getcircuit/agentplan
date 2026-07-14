import { mapMcpServersEntry } from './mcp-servers.ts'
import type { McpServersEntry } from './mcp-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Cursor reads the common mcpServers JSON shape. Remote servers that require
// OAuth use the same url/headers entry; Cursor completes authorization at
// runtime via dynamic OAuth registration (the "Add to Cursor"/login flow), so
// like Junie we write them as plain url/headers rather than rejecting them.
// Cursor's optional static `auth` object (CLIENT_ID/CLIENT_SECRET) is a separate
// advanced path the canonical model does not map.

/**
 * The per-server value Cursor writes under `mcpServers.<name>` in its project
 * `.cursor/mcp.json`, or `undefined` to OMIT the server. Cursor's UI writes
 * project-scope servers into the same `.cursor/mcp.json`, so agentplan owns only
 * its own server entries via the owned-entry planner (design-04), not the whole
 * file. Cursor omits the remote transport `type` (unlike Claude Code), so no
 * options are passed. A disabled server maps to `undefined` (omitted): Cursor
 * has no in-file disabled stub.
 */
function mapCursorServerEntry(
  server: McpConfig['servers'][string],
): McpServersEntry | undefined {
  if (!server.enabled) return undefined
  return mapMcpServersEntry(server, {})
}

/**
 * Cursor substitutes `${env:VAR}` in `.cursor/mcp.json` string values
 * (forum.cursor.com "How to use environment variables in mcp.json"). A bare
 * `${VAR}` (no `env:` prefix) or `$VAR` is a literal for Cursor, so only the
 * `${env:...}` form passes.
 */
const CURSOR_ENV_REFERENCE = /\$\{env:[A-Za-z_][A-Za-z0-9_]*\}/

export { CURSOR_ENV_REFERENCE, mapCursorServerEntry }
