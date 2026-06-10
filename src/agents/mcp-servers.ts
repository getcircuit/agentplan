// The `mcpServers` output family: the common `{ "mcpServers": { ... } }` JSON
// shape that Claude Code, Cursor, and Junie all consume. A peer of opencode.ts
// and codex/, owning its own renderer, mapper, and output validator. The family
// registry in output-families.ts wires this validator in for verify.

import { type McpConfig } from '../mcp/validator.ts'
import {
  finalizeArtifactContent,
  formatValidationIssues,
  isRecord,
  validateStringRecord,
  type ValidationIssue,
} from '../validation.ts'

type McpServersLocalEntry = {
  command: string
  args?: string[]
  env?: Record<string, string>
}

type McpServersRemoteEntry = {
  // Claude Code's project `.mcp.json` tags remote HTTP entries with
  // `type: "http"` (verified against https://code.claude.com/docs/en/mcp on
  // 2026-06-10). Cursor and Junie omit the field: their official JSON examples
  // carry no transport marker. The option below selects which shape is emitted.
  type?: 'http'
  url: string
  headers?: Record<string, string>
}

type McpServersEntry = McpServersLocalEntry | McpServersRemoteEntry

type McpServersConfig = {
  mcpServers: Record<string, McpServersEntry>
}

type McpServersArtifact = {
  config: McpServersConfig
  content: string
}

type McpServersOutputValidationResult =
  | { ok: true; errors: [] }
  | { ok: false; errors: string[] }

// Per-harness rendering knobs. `remoteTransportType` is set only for Claude
// Code, whose `.mcp.json` requires a transport `type` on remote HTTP entries;
// Cursor and Junie leave it unset so their entries stay url-only.
type McpServersBuildOptions = {
  remoteTransportType?: 'http'
}

function buildMcpServersArtifact(
  mcp: McpConfig,
  options: McpServersBuildOptions = {},
): McpServersArtifact {
  const config = mapMcpToMcpServersConfig(mcp, options)
  const result = validateMcpServersOutput(config)
  if (!result.ok) {
    throw new Error(
      `invalid mcpServers MCP output\n${formatValidationIssues(
        result.errors.map((error) => ({ path: 'mcpServers', message: error })),
      )}`,
    )
  }

  return {
    config,
    content: finalizeArtifactContent(JSON.stringify(config, null, 2)),
  }
}

function mapMcpToMcpServersConfig(
  mcp: McpConfig,
  options: McpServersBuildOptions = {},
): McpServersConfig {
  return {
    mcpServers: Object.fromEntries(
      Object.entries(mcp.servers)
        .filter(([, server]) => server.enabled)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, server]) => [name, mapMcpServersEntry(server, options)]),
    ),
  }
}

// Canonical fields without an mcpServers equivalent are dropped silently:
// timeoutMs (the format has no timeout key), cwd (no working-directory key),
// and oauth (these harnesses authorize remotes interactively at runtime).
// See docs/agentplan/output-families.md for the per-family field matrix.
function mapMcpServersEntry(
  server: McpConfig['servers'][string],
  options: McpServersBuildOptions,
): McpServersEntry {
  if (!server.enabled) {
    throw new Error('disabled MCP servers must be omitted before mapping')
  }

  if (server.type === 'remote') {
    if (!server.url) {
      throw new Error('enabled remote MCP servers require a URL')
    }
    // `type` is written first so the harness reads the transport before the URL,
    // matching Claude Code's documented entry ordering.
    const entry: McpServersRemoteEntry = options.remoteTransportType
      ? { type: options.remoteTransportType, url: server.url }
      : { url: server.url }
    if (server.headers) {
      entry.headers = server.headers
    }
    return entry
  }

  if (!server.command) {
    throw new Error('enabled local MCP servers require a command')
  }

  const entry: McpServersLocalEntry = { command: server.command }
  if (server.args.length > 0) {
    entry.args = server.args
  }
  if (server.env) {
    entry.env = server.env
  }
  return entry
}

function validateMcpServersOutput(
  value: unknown,
): McpServersOutputValidationResult {
  const errors: string[] = []
  if (!isRecord(value)) {
    return { ok: false, errors: ['root must be an object'] }
  }

  if (!isRecord(value.mcpServers)) {
    return { ok: false, errors: ['mcpServers must be an object'] }
  }

  for (const [name, server] of Object.entries(value.mcpServers)) {
    const serverPath = `mcpServers.${name}`
    if (!isRecord(server)) {
      errors.push(`${serverPath} must be an object`)
      continue
    }

    if (server.url !== undefined) {
      // Remote entries may carry an optional transport type. Claude Code emits
      // 'http'; Cursor and Junie omit it. Any other value is invalid.
      if (server.type !== undefined && server.type !== 'http') {
        errors.push(`${serverPath}.type must be "http" when present`)
      }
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

    // Local entries never carry a transport type; it belongs to remote entries.
    if (server.type !== undefined) {
      errors.push(`${serverPath}.type is not valid on local servers`)
    }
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
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, errors: [] }
}

function validateStringRecordForOutput(
  value: unknown,
  path: string,
  errors: string[],
): void {
  const issues: ValidationIssue[] = []
  validateStringRecord(value, path, issues, {
    objectMessage: 'must be an object',
  })
  errors.push(...issues.map((issue) => `${issue.path} ${issue.message}`))
}

export {
  buildMcpServersArtifact,
  mapMcpToMcpServersConfig,
  validateMcpServersOutput,
}
export type {
  McpServersArtifact,
  McpServersBuildOptions,
  McpServersConfig,
  McpServersEntry,
}
