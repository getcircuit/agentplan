import { notice } from '../diagnostics.ts'
import { buildMcpServersArtifact } from './mcp-servers.ts'
import type { McpServersArtifact } from './mcp-servers.ts'
import type { AgentMcpDiagnosticInput } from './mcp-diagnostics.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Claude Code's project `.mcp.json` tags remote HTTP entries with
// `type: "http"` (verified against https://code.claude.com/docs/en/mcp on
// 2026-06-10). Cursor and Junie omit the field, so the transport type is opted
// in here rather than baked into the shared family builder.
function buildClaudeCodeMcpArtifact(mcp: McpConfig): McpServersArtifact {
  return buildMcpServersArtifact(mcp, { remoteTransportType: 'http' })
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

export { buildClaudeCodeMcpArtifact, collectClaudeCodeMcpDiagnostics }
