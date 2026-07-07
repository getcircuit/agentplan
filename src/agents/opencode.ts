import type { McpConfig, McpOAuthConfig } from '../mcp/validator.ts'
import type { Diagnostic } from '../diagnostics.ts'
import type { AgentMcpDiagnosticInput } from './mcp-diagnostics.ts'
import {
  fail,
  finalizeArtifactContent,
  formatValidationIssues,
  isRecord,
  ok,
  rejectFields,
  rejectUnknownKeys,
  validateOptionalPositiveNumber,
  validateRequiredBoolean,
  validateStringRecord,
} from '../validation.ts'
import type { ValidationIssue } from '../validation.ts'

type OpencodeLocalMcpEntry = {
  type: 'local'
  command?: string[]
  environment?: Record<string, string>
  enabled: boolean
  timeout?: number
}

type OpencodeRemoteMcpEntry = {
  type: 'remote'
  url?: string
  headers?: Record<string, string>
  oauth?: McpOAuthConfig
  enabled: boolean
  timeout?: number
}

type OpencodeDisabledMcpEntry = {
  enabled: false
}

type OpencodeMcpEntry =
  | OpencodeDisabledMcpEntry
  | OpencodeLocalMcpEntry
  | OpencodeRemoteMcpEntry

type OpencodeMcpConfig = {
  $schema: string
  mcp: Record<string, OpencodeMcpEntry>
}

type OpencodeOutputValidationError = ValidationIssue

type OpencodeOutputValidationResult =
  | { ok: true; errors: [] }
  | { ok: false; errors: OpencodeOutputValidationError[] }

type OpencodeMcpArtifact = {
  config: OpencodeMcpConfig
  content: string
}

const entryAllowedKeys = new Set([
  'command',
  'enabled',
  'environment',
  'headers',
  'oauth',
  'timeout',
  'type',
  'url',
])

const OPENCODE_SCHEMA_URL = 'https://opencode.ai/config.json'

function buildOpencodeMcpArtifact(mcp: McpConfig): OpencodeMcpArtifact {
  const config = mapMcpToOpencodeConfig(mcp)
  const validation = validateOpencodeMcpOutput(config)

  if (!validation.ok) {
    throw new Error(
      `invalid opencode MCP output\n${formatValidationIssues(validation.errors)}`,
    )
  }

  return {
    config,
    content: finalizeArtifactContent(JSON.stringify(config, null, 2)),
  }
}

/**
 * opencode authorizes remote MCP servers at runtime, and not every MCP
 * provider lists opencode in its supported client set even when the JSON
 * contract matches. Emit one diagnostic per remote server that declares
 * OAuth so the user knows which entry to probe with
 * `opencode mcp debug <server>` before trusting the materialized config.
 *
 * The predicate is positive: `oauth === true` or an OAuth options object.
 * `oauth === false` is an explicit opt-out and `undefined` is the default
 * (no OAuth), neither of which warrants the warning. The earlier shape
 * (`oauth !== false`) fired for every remote server because `undefined`
 * passed the check.
 *
 * `input.servers` is already the set that will emit on opencode's artifact
 * (see AgentMcpDiagnosticInput), so this only narrows by transport + OAuth.
 */
function collectOpencodeMcpDiagnostics(
  input: AgentMcpDiagnosticInput,
): Diagnostic[] {
  return input.servers
    .filter(
      ({ server }) =>
        server.type === 'remote' && hasOAuthDeclared(server.oauth),
    )
    .map(({ name }) => ({
      severity: 'warning' as const,
      code: 'mcp-remote-oauth-runtime',
      summary: 'Remote OAuth MCP server may need provider-side client support',
      detail:
        'opencode authorizes remote MCP servers at runtime, and provider OAuth compatibility can be client-specific. The generated opencode.json is syntactically valid but the handshake may still fail.',
      source: name,
      fix: {
        kind: 'run' as const,
        command: `opencode mcp debug ${name}`,
      },
    }))
}

function hasOAuthDeclared(oauth: McpOAuthConfig | undefined): boolean {
  if (oauth === true) return true
  if (typeof oauth === 'object' && oauth !== null) return true
  return false
}

function mapMcpToOpencodeConfig(mcp: McpConfig): OpencodeMcpConfig {
  return {
    $schema: OPENCODE_SCHEMA_URL,
    mcp: Object.fromEntries(
      Object.entries(mcp.servers)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, server]) => [name, mapServer(server)]),
    ),
  }
}

// The canonical cwd field is dropped silently: opencode's config schema has no
// working-directory key. See docs/output-families.md.
function mapServer(server: McpConfig['servers'][string]): OpencodeMcpEntry {
  if (!server.enabled) {
    return { enabled: false }
  }

  if (server.type === 'local') {
    const entry: OpencodeLocalMcpEntry = {
      type: 'local',
      enabled: server.enabled,
    }

    if (server.command) {
      entry.command = [server.command, ...server.args]
    }

    if (server.env) {
      entry.environment = server.env
    }

    if (server.timeoutMs !== undefined) {
      entry.timeout = server.timeoutMs
    }

    return entry
  }

  if (server.type === 'remote') {
    const entry: OpencodeRemoteMcpEntry = {
      type: 'remote',
      enabled: server.enabled,
    }

    if (server.url) {
      entry.url = server.url
    }

    if (server.headers) {
      entry.headers = server.headers
    }

    if (server.oauth !== undefined) {
      entry.oauth = server.oauth
    }

    if (server.timeoutMs !== undefined) {
      entry.timeout = server.timeoutMs
    }

    return entry
  }

  return { enabled: false }
}

function validateOpencodeMcpOutput(
  value: unknown,
): OpencodeOutputValidationResult {
  const errors: OpencodeOutputValidationError[] = []

  if (!isRecord(value)) {
    return fail([{ path: 'opencode', message: 'must be an object' }])
  }

  if (value.$schema !== OPENCODE_SCHEMA_URL) {
    errors.push({
      path: 'opencode.$schema',
      message: `must be ${OPENCODE_SCHEMA_URL}`,
    })
  }

  if (!isRecord(value.mcp)) {
    errors.push({ path: 'opencode.mcp', message: 'must be an object' })

    return fail(errors)
  }

  for (const [name, entry] of Object.entries(value.mcp)) {
    validateEntry(name, entry, errors)
  }

  return errors.length > 0 ? fail(errors) : ok()
}

function validateEntry(
  name: string,
  value: unknown,
  errors: OpencodeOutputValidationError[],
): void {
  const path = `opencode.mcp.${name}`

  if (!isRecord(value)) {
    errors.push({ path, message: 'must be an object' })

    return
  }

  rejectUnknownKeys(value, entryAllowedKeys, path, errors)

  const enabled = validateEnabled(value.enabled, `${path}.enabled`, errors)

  validateTimeout(value.timeout, `${path}.timeout`, errors)

  if (enabled === false) {
    validateDisabledEntry(value, path, errors)

    return
  }

  if (value.type === undefined) {
    validateMissingType(enabled, path, errors)

    return
  }

  if (value.type === 'local') {
    validateLocalEntry(value, enabled, path, errors)

    return
  }

  if (value.type === 'remote') {
    validateRemoteEntry(value, enabled, path, errors)

    return
  }

  errors.push({ path: `${path}.type`, message: 'must be "local" or "remote"' })
}

function validateDisabledEntry(
  value: Record<string, unknown>,
  path: string,
  errors: OpencodeOutputValidationError[],
): void {
  rejectFields(
    value,
    ['command', 'environment', 'headers', 'oauth', 'timeout', 'type', 'url'],
    path,
    errors,
    'is not valid when disabled',
  )
}

function validateMissingType(
  enabled: boolean | null,
  path: string,
  errors: OpencodeOutputValidationError[],
): void {
  if (enabled !== false) {
    errors.push({
      path: `${path}.enabled`,
      message: 'must be false without type',
    })
  }
}

function validateLocalEntry(
  value: Record<string, unknown>,
  enabled: boolean | null,
  path: string,
  errors: OpencodeOutputValidationError[],
): void {
  if (enabled === true) {
    validateCommand(value.command, `${path}.command`, errors)
  } else if (value.command !== undefined) {
    validateCommand(value.command, `${path}.command`, errors)
  }

  if (value.environment !== undefined) {
    validateStringRecord(value.environment, `${path}.environment`, errors, {
      objectMessage: 'must be an object',
    })
  }

  rejectFields(
    value,
    ['headers', 'oauth', 'url'],
    path,
    errors,
    'is not valid for local MCP servers',
  )
}

function validateRemoteEntry(
  value: Record<string, unknown>,
  enabled: boolean | null,
  path: string,
  errors: OpencodeOutputValidationError[],
): void {
  if (enabled === true) {
    validateUrl(value.url, `${path}.url`, errors)
  } else if (value.url !== undefined) {
    validateUrl(value.url, `${path}.url`, errors)
  }

  if (value.headers !== undefined) {
    validateStringRecord(value.headers, `${path}.headers`, errors, {
      objectMessage: 'must be an object',
    })
  }

  if (
    value.oauth !== undefined &&
    typeof value.oauth !== 'boolean' &&
    !isRecord(value.oauth)
  ) {
    errors.push({
      path: `${path}.oauth`,
      message: 'must be a boolean or object',
    })
  }

  rejectFields(
    value,
    ['command', 'environment'],
    path,
    errors,
    'is not valid for remote MCP servers',
  )
}

function validateCommand(
  value: unknown,
  path: string,
  errors: OpencodeOutputValidationError[],
): void {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push({ path, message: 'must be a non-empty string array' })

    return
  }

  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || item.length === 0) {
      errors.push({
        path: `${path}[${index}]`,
        message: 'must be a non-empty string',
      })
    }
  }
}

function validateUrl(
  value: unknown,
  path: string,
  errors: OpencodeOutputValidationError[],
): void {
  if (typeof value !== 'string' || !/^https?:\/\//.test(value)) {
    errors.push({ path, message: 'must be an http or https URL' })
  }
}

function validateEnabled(
  value: unknown,
  path: string,
  errors: OpencodeOutputValidationError[],
): boolean | null {
  return validateRequiredBoolean(value, path, errors)
}

function validateTimeout(
  value: unknown,
  path: string,
  errors: OpencodeOutputValidationError[],
): void {
  validateOptionalPositiveNumber(value, path, errors)
}

/**
 * The per-server value opencode writes for one canonical MCP server: exactly the
 * shape {@link mapMcpToOpencodeConfig} places under each `mcp.<name>` key. Exposed
 * so the owned-entry planner can build one managed entry per server with the SAME
 * harness-visible shape the whole-file renderer emitted — the ownership model
 * changed (per-entry instead of whole-file), the output schema did not. A disabled
 * server maps to `{ enabled: false }` here, matching the whole-file path, because
 * opencode persists disablement in the config (supportsDisabledEntries).
 */
function mapOpencodeServerEntry(
  server: McpConfig['servers'][string],
): OpencodeMcpEntry {
  return mapServer(server)
}

export {
  buildOpencodeMcpArtifact,
  collectOpencodeMcpDiagnostics,
  mapMcpToOpencodeConfig,
  mapOpencodeServerEntry,
  OPENCODE_SCHEMA_URL,
  validateOpencodeMcpOutput,
}
export type {
  OpencodeMcpArtifact,
  OpencodeMcpConfig,
  OpencodeMcpEntry,
  OpencodeOutputValidationError,
  OpencodeOutputValidationResult,
}
