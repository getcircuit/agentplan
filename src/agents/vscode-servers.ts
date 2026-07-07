// The `vscodeServers` output family: the VS Code MCP JSON shape that GitHub
// Copilot reads from `.vscode/mcp.json`. Root key is `servers`
// (https://code.visualstudio.com/docs/agents/reference/mcp-configuration,
// checked 2026-06-26). VS Code requires an explicit transport `type` on every
// entry: `"stdio"` for local servers, `"http"` or `"sse"` for remote servers.
// The canonical McpConfig carries no http/sse discriminant, so all remote
// entries are emitted as `type: "http"` (Streamable HTTP). VS Code stores
// enable/disable state outside the file, so disabled servers are omitted
// (supportsDisabledEntries is false).
//
// A peer of mcp-servers.ts, opencode.ts, and codex/. Owns its own mapper and
// output validator. The family registry in output-families.ts wires this
// validator in for verify.

import type { McpConfig } from '../mcp/validator.ts'
import {
  finalizeArtifactContent,
  formatValidationIssues,
  isRecord,
  validateStringRecordForOutput,
} from '../validation.ts'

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

type VscodeServersSseEntry = {
  type: 'sse'
  url: string
  headers?: Record<string, string>
}

type VscodeServersEntry =
  | VscodeServersStdioEntry
  | VscodeServersHttpEntry
  | VscodeServersSseEntry

type VscodeServersConfig = {
  servers: Record<string, VscodeServersEntry>
}

type VscodeServersArtifact = {
  config: VscodeServersConfig
  content: string
}

type VscodeServersOutputValidationResult =
  | { ok: true; errors: [] }
  | { ok: false; errors: string[] }

function buildVscodeServersArtifact(mcp: McpConfig): VscodeServersArtifact {
  const config: VscodeServersConfig = {
    servers: Object.fromEntries(
      Object.entries(mcp.servers)
        .filter(([, server]) => server.enabled)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, server]) => [name, mapVscodeServersEntry(server)]),
    ),
  }

  const result = validateVscodeServersOutput(config)

  if (!result.ok) {
    throw new Error(
      `invalid vscodeServers MCP output\n${formatValidationIssues(
        result.errors.map((error) => ({ path: 'servers', message: error })),
      )}`,
    )
  }

  return {
    config,
    content: finalizeArtifactContent(JSON.stringify(config, null, 2)),
  }
}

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

// Validates the VS Code `.vscode/mcp.json` shape directly. Each entry must
// carry an explicit `type`; stdio entries require `command`; http/sse entries
// require `url`. Error paths are prefixed `servers.<name>` to match the key
// the user sees in the file.
function validateVscodeServersOutput(
  value: unknown,
): VscodeServersOutputValidationResult {
  if (!isRecord(value)) {
    return { ok: false, errors: ['root must be an object'] }
  }

  if (!isRecord(value.servers)) {
    return { ok: false, errors: ['servers must be an object'] }
  }

  const errors: string[] = []

  for (const [name, server] of Object.entries(value.servers)) {
    const serverPath = `servers.${name}`

    if (!isRecord(server)) {
      errors.push(`${serverPath} must be an object`)
      continue
    }

    const { type } = server

    if (type === 'stdio') {
      if (typeof server.command !== 'string' || server.command.length === 0) {
        errors.push(`${serverPath}.command must be a non-empty string`)
      }

      if (server.args !== undefined) {
        if (!Array.isArray(server.args)) {
          errors.push(`${serverPath}.args must be an array`)
        } else {
          for (const [index, arg] of server.args.entries()) {
            if (typeof arg !== 'string') {
              errors.push(`${serverPath}.args[${index}] must be a string`)
            }
          }
        }
      }

      if (server.env !== undefined) {
        validateStringRecordForOutput(server.env, `${serverPath}.env`, errors)
      }

      continue
    }

    if (type === 'http' || type === 'sse') {
      if (typeof server.url !== 'string' || !/^https?:\/\//.test(server.url)) {
        errors.push(`${serverPath}.url must be an http(s) URL`)
      }

      if (server.headers !== undefined) {
        validateStringRecordForOutput(
          server.headers,
          `${serverPath}.headers`,
          errors,
        )
      }

      continue
    }

    errors.push(
      `${serverPath}.type must be "stdio", "http", or "sse" (got ${JSON.stringify(type)})`,
    )
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, errors: [] }
}

export {
  buildVscodeServersArtifact,
  mapVscodeServersEntry,
  validateVscodeServersOutput,
}
export type { VscodeServersArtifact, VscodeServersConfig, VscodeServersEntry }
