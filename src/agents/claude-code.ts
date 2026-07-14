import { notice } from '../diagnostics.ts'
import { mapMcpServersEntry } from './mcp-servers.ts'
import type { McpServersEntry } from './mcp-servers.ts'
import type { AgentMcpDiagnosticInput } from './mcp-diagnostics.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Claude Code's project `.mcp.json` tags remote HTTP entries with
// `type: "http"` (verified against https://code.claude.com/docs/en/mcp on
// 2026-06-10). Cursor and Junie omit the field, so the transport type is opted
// in here rather than baked into the shared family mapper.

/**
 * The per-server value Claude Code writes under `mcpServers.<name>` in its
 * project `.mcp.json`, or `undefined` to OMIT the server. Claude Code owns only
 * its server entries inside the user-owned `.mcp.json` (`claude mcp add --scope
 * project` writes into the same file), driven by the owned-entry planner
 * (design-04), not the whole file.
 *
 * A disabled server maps to `undefined` (omitted): `.mcp.json` has no in-file
 * disabled stub.
 */
function mapClaudeCodeServerEntry(
  server: McpConfig['servers'][string],
): McpServersEntry | undefined {
  if (!server.enabled) return undefined
  return mapMcpServersEntry(server, { remoteTransportType: 'http' })
}

/**
 * Emits one info-level hint when Claude Code's `.mcp.json` will contain at
 * least one server. Claude Code shows project MCP servers as pending approval
 * on first use; this surfaces the one-time reminder so users know to approve
 * them or whitelist them up front.
 */
function collectClaudeCodeMcpDiagnostics(input: AgentMcpDiagnosticInput) {
  if (input.servers.length === 0) return []
  return [
    notice(
      'mcp-pending-approval',
      'Claude shows project .mcp.json servers as pending approval on first use; approve in Claude, or whitelist via enabledMcpjsonServers in settings.json.',
    ),
  ]
}

/**
 * Claude Code expands `${VAR}` and `${VAR:-default}` anywhere in a `.mcp.json`
 * string value (code.claude.com/docs/en/mcp). It does NOT expand `$VAR` (no
 * braces) or `{env:VAR}`, so those stay literals and must not pass the gate here.
 */
const CLAUDE_CODE_ENV_REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}/

export {
  CLAUDE_CODE_ENV_REFERENCE,
  collectClaudeCodeMcpDiagnostics,
  mapClaudeCodeServerEntry,
}
