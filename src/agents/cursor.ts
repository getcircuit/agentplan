import { buildMcpServersArtifact } from './mcp-servers.ts'
import type { McpServersArtifact } from './mcp-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Cursor reads the common mcpServers JSON shape. Remote servers that require
// OAuth use the same url/headers entry; Cursor completes authorization at
// runtime via dynamic OAuth registration (the "Add to Cursor"/login flow), so
// like Junie we write them as plain url/headers rather than rejecting them.
// Cursor's optional static `auth` object (CLIENT_ID/CLIENT_SECRET) is a separate
// advanced path the canonical model does not map.
function buildCursorMcpArtifact(mcp: McpConfig): McpServersArtifact {
  return buildMcpServersArtifact(mcp)
}

export { buildCursorMcpArtifact }
