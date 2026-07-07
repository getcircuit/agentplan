// The `vscodeServers` output family: the VS Code MCP JSON shape that GitHub
// Copilot reads from `.vscode/mcp.json`. Root key is `servers`
// (https://code.visualstudio.com/docs/agents/reference/mcp-configuration,
// checked 2026-06-26). VS Code requires an explicit transport `type` on every
// entry: `"stdio"` for local servers, `"http"` for remote servers. The canonical
// McpConfig carries no http/sse discriminant, so all remote entries are emitted
// as `type: "http"` (Streamable HTTP). VS Code stores enable/disable state
// outside the file, so disabled servers are omitted.
//
// Owns the per-server mapper the owned-entry planner splices into the user-owned
// `.vscode/mcp.json`.

import type { McpConfig } from '../mcp/validator.ts'

type VscodeServersStdioEntry = {
  type: 'stdio'
  command: string
  args?: string[]
  env?: Record<string, string>
}

type VscodeServersHttpEntry = {
  type: 'http'
  url: string
  headers?: Record<string, string>
}

type VscodeServersEntry = VscodeServersStdioEntry | VscodeServersHttpEntry

// Canonical fields without a VS Code equivalent are dropped silently:
// timeoutMs (no timeout key), cwd (no working-directory key), and oauth
// (Copilot authorizes remotes interactively via Auth CodeLens at runtime).
// See docs/output-families.md for the per-family field matrix.
//
// All remote entries are emitted as `type: "http"` because the canonical
// McpConfig has no http/sse transport discriminant.
function mapVscodeServersEntry(
  server: McpConfig['servers'][string],
): VscodeServersEntry {
  if (!server.enabled) {
    throw new Error('disabled MCP servers must be omitted before mapping')
  }

  if (server.type === 'remote') {
    if (!server.url) {
      throw new Error('enabled remote MCP servers require a URL')
    }

    const entry: VscodeServersHttpEntry = { type: 'http', url: server.url }

    if (server.headers) {
      entry.headers = server.headers
    }

    return entry
  }

  if (!server.command) {
    throw new Error('enabled local MCP servers require a command')
  }

  const entry: VscodeServersStdioEntry = {
    type: 'stdio',
    command: server.command,
  }

  if (server.args.length > 0) {
    entry.args = server.args
  }

  if (server.env) {
    entry.env = server.env
  }

  return entry
}

export { mapVscodeServersEntry }
export type { VscodeServersEntry }
