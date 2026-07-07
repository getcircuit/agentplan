import {
  buildVscodeServersArtifact,
  mapVscodeServersEntry,
} from './vscode-servers.ts'
import type {
  VscodeServersArtifact,
  VscodeServersEntry,
} from './vscode-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// GitHub Copilot's only project-scoped, file-backed MCP surface is the VS Code
// config `.vscode/mcp.json`, whose root key is `servers` (not `mcpServers`)
// (https://code.visualstudio.com/docs/agents/reference/mcp-configuration,
// checked 2026-06-26). Copilot's two other MCP surfaces are not materialized:
// the Copilot CLI config (`~/.copilot/mcp-config.json`, key `mcpServers`) is a
// HOME file agentplan does not write, and the cloud coding agent is configured
// only through the github.com repo-settings UI with no committed repo file.
//
// VS Code stores per-server enable/disable state outside `mcp.json` (the
// Extensions UI / "MCP: List Servers"), so there is no in-file disabled stub to
// own; disabled servers are omitted (supportsDisabledEntries is false). Remote
// entries are written as plain `url`/`headers`; Copilot completes OAuth at
// runtime via the editor's Auth CodeLens after the file is saved.
function buildCopilotMcpArtifact(mcp: McpConfig): VscodeServersArtifact {
  return buildVscodeServersArtifact(mcp)
}

/**
 * The per-server value Copilot writes under `servers.<name>` in the VS Code
 * `.vscode/mcp.json`, or `undefined` to OMIT the server — byte-identical to what
 * {@link buildCopilotMcpArtifact} places there. Exposed for the owned-entry
 * planner (design-04): VS Code's "MCP: Add Server" (Workspace) writes servers
 * into the same file, and the file also legitimately carries top-level user
 * content (`inputs`, `sandbox`), so agentplan owns only its own server entries,
 * never the whole file. The container key is `servers` (not `mcpServers`), wired
 * in the owned-entry surface registry. A disabled server maps to `undefined`
 * (omitted), matching the whole-file renderer (supportsDisabledEntries is false:
 * VS Code stores enable/disable state outside `mcp.json`).
 */
function mapCopilotServerEntry(
  server: McpConfig['servers'][string],
): VscodeServersEntry | undefined {
  if (!server.enabled) return undefined
  return mapVscodeServersEntry(server)
}

export { buildCopilotMcpArtifact, mapCopilotServerEntry }
