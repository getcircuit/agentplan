import type { McpConfig, McpOAuthConfig } from '../../mcp/validator.ts'
import { omitUndefined } from '../../validation.ts'
import { formatCodexToml, parseCodexMcpToml } from './toml.ts'
import type { CodexMcpEntry } from './toml.ts'

type CodexMcpArtifact = {
  content: string
}

type CodexTomlValidationResult =
  | { ok: true; errors: [] }
  | { ok: false; errors: string[] }

function buildCodexMcpArtifact(mcp: McpConfig): CodexMcpArtifact {
  const entries = mapMcpToCodexEntries(mcp)
  const content = formatCodexToml(entries)
  const validation = validateCodexMcpTomlContent(content)

  if (!validation.ok) {
    throw new Error(
      `invalid Codex MCP TOML output\n${validation.errors.join('\n')}`,
    )
  }

  return { content }
}

function mapMcpToCodexEntries(mcp: McpConfig): Record<string, CodexMcpEntry> {
  return Object.fromEntries(
    Object.entries(mcp.servers)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, server]) => [name, mapCodexServer(name, server)]),
  )
}

function mapCodexServer(
  name: string,
  server: McpConfig['servers'][string],
): CodexMcpEntry {
  if (!server.enabled) {
    return { enabled: false }
  }

  if (server.type === 'local') {
    if (!server.command) {
      throw new Error(`enabled local MCP server requires a command: ${name}`)
    }

    return omitUndefined({
      command: server.command,
      args: server.args.length > 0 ? server.args : undefined,
      cwd: server.cwd,
      enabled: true,
      startup_timeout_ms: server.timeoutMs,
      env: server.env,
    })
  }

  if (server.type === 'remote') {
    if (!server.url) {
      throw new Error(`enabled remote MCP server requires a URL: ${name}`)
    }

    return omitUndefined({
      url: server.url,
      enabled: true,
      startup_timeout_ms: server.timeoutMs,
      ...mapCodexOAuth(server.oauth),
      http_headers: server.headers,
    })
  }

  return { enabled: false }
}

// oauth is already parsed and key-checked by the config validator, so this only
// maps the known fields into Codex's TOML names. A boolean oauth is dropped
// silently: it carries no resource or scopes to map, and Codex has no
// equivalent on/off field. See docs/agentplan/output-families.md.
function mapCodexOAuth(
  oauth: McpOAuthConfig | undefined,
): Pick<CodexMcpEntry, 'oauth_resource' | 'scopes'> {
  if (oauth === undefined || typeof oauth === 'boolean') {
    return {}
  }

  return omitUndefined({
    oauth_resource: oauth.resource,
    scopes: oauth.scopes,
  })
}

function validateCodexMcpTomlContent(
  content: string,
): CodexTomlValidationResult {
  const parsed = parseCodexMcpToml(content)

  if (!parsed.ok) {
    return parsed
  }

  const errors: string[] = []

  for (const [name, entry] of Object.entries(parsed.value)) {
    validateCodexEntry(name, entry, errors)
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, errors: [] }
}

function validateCodexEntry(
  name: string,
  entry: CodexMcpEntry,
  errors: string[],
): void {
  if (entry.enabled === false) {
    validateDisabledCodexEntry(name, entry, errors)

    return
  }

  if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
    errors.push(`mcp_servers.${name}.enabled must be a boolean`)
  }

  if (entry.command !== undefined && typeof entry.command !== 'string') {
    errors.push(`mcp_servers.${name}.command must be a string`)
  }

  if (entry.url !== undefined) {
    if (typeof entry.url !== 'string' || !/^https?:\/\//.test(entry.url)) {
      errors.push(`mcp_servers.${name}.url must be an http(s) URL`)
    }
  }

  if (entry.command && entry.url) {
    errors.push(`mcp_servers.${name} must not include both command and url`)
  }

  if (!entry.command && !entry.url) {
    errors.push(`mcp_servers.${name} must include command or url`)
  }

  validateStringArray(entry.args, `mcp_servers.${name}.args`, errors)
  validateStringArray(entry.scopes, `mcp_servers.${name}.scopes`, errors)
  validateOptionalString(entry.cwd, `mcp_servers.${name}.cwd`, errors)
  validateOptionalString(
    entry.oauth_resource,
    `mcp_servers.${name}.oauth_resource`,
    errors,
  )
  validatePositiveNumber(
    entry.startup_timeout_ms,
    `mcp_servers.${name}.startup_timeout_ms`,
    errors,
  )
  validateStringRecord(entry.env, `mcp_servers.${name}.env`, errors)
  validateStringRecord(
    entry.http_headers,
    `mcp_servers.${name}.http_headers`,
    errors,
  )
}

function validateDisabledCodexEntry(
  name: string,
  entry: CodexMcpEntry,
  errors: string[],
): void {
  const extraKeys = Object.keys(entry).filter((key) => key !== 'enabled')

  for (const key of extraKeys) {
    errors.push(`mcp_servers.${name}.${key} is not valid when disabled`)
  }
}

function validateOptionalString(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (value !== undefined && typeof value !== 'string') {
    errors.push(`${path} must be a string`)
  }
}

function validateStringArray(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (value === undefined) {
    return
  }

  if (!Array.isArray(value)) {
    errors.push(`${path} must be an array of strings`)

    return
  }

  value.forEach((item, index) => {
    if (typeof item !== 'string') {
      errors.push(`${path}[${index}] must be a string`)
    }
  })
}

function validatePositiveNumber(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (value === undefined) {
    return
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    errors.push(`${path} must be a positive number`)
  }
}

function validateStringRecord(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (value === undefined) {
    return
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${path} must be an object`)

    return
  }

  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') {
      errors.push(`${path}.${key} must be a string`)
    }
  }
}

export {
  buildCodexMcpArtifact,
  mapMcpToCodexEntries,
  validateCodexMcpTomlContent,
}
export type { CodexMcpArtifact, CodexTomlValidationResult }
