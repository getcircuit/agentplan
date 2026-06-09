import {
  buildMcpServersArtifact,
  type McpServersArtifact,
} from './mcp-servers.ts'
import { type McpConfig } from '../mcp/validator.ts'

function buildClaudeCodeMcpArtifact(mcp: McpConfig): McpServersArtifact {
  const remoteServerNames = Object.entries(mcp.servers)
    .filter(([, server]) => server.enabled && server.type === 'remote')
    .map(([name]) => name)

  if (remoteServerNames.length > 0) {
    throw new Error(
      `Claude Code MCP materialization does not support remote servers yet: ${remoteServerNames.join(
        ', ',
      )}. Claude remote entries require a verified transport type mapping.`,
    )
  }

  return buildMcpServersArtifact(mcp)
}

export { buildClaudeCodeMcpArtifact }
