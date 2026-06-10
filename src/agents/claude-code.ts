import {
  buildMcpServersArtifact,
  type McpServersArtifact,
} from './mcp-servers.ts'
import { type McpConfig } from '../mcp/validator.ts'

// Claude Code's project `.mcp.json` tags remote HTTP entries with
// `type: "http"` (verified against https://code.claude.com/docs/en/mcp on
// 2026-06-10). Cursor and Junie omit the field, so the transport type is opted
// in here rather than baked into the shared family builder.
function buildClaudeCodeMcpArtifact(mcp: McpConfig): McpServersArtifact {
  return buildMcpServersArtifact(mcp, { remoteTransportType: 'http' })
}

export { buildClaudeCodeMcpArtifact }
