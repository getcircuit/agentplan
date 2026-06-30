import { buildMcpServersArtifact } from './mcp-servers.ts'
import type { McpServersArtifact } from './mcp-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Junie reads the common mcpServers JSON shape: local command/args/env and
// remote url/headers. Remote servers that require OAuth use the same
// url/headers entry; Junie completes authorization interactively at runtime via
// its `/mcp` Authorize action, so there is no OAuth config field to map and
// OAuth servers are not rejected. See docs/mcp-harness-support.md for the source.
function buildJunieMcpArtifact(mcp: McpConfig): McpServersArtifact {
  return buildMcpServersArtifact(mcp)
}

export { buildJunieMcpArtifact }
