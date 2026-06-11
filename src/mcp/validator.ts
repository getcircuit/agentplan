import {
  fail,
  formatObjectKey,
  isRecord,
  ok,
  omitUndefined,
  rejectFields,
  rejectUnknownKeys,
  validateEnumValue,
  validateOptionalPositiveNumber,
  validateOptionalString,
  validateOptionalStringArray,
  validateOptionalStringRecord,
  type ValidationIssue,
  type ValidationResult,
} from '../validation.ts'

type McpTargetPreference = 'enabled' | 'disabled'

// `true`/`false` toggles OAuth; an object carries the only connection details a
// target maps (Codex). Parsed and key-checked at this boundary so consumers
// receive a typed value instead of an arbitrary record.
type McpOAuthConfig = boolean | { resource?: string; scopes?: string[] }

type BaseMcpServer = {
  enabled: boolean
  timeoutMs?: number
}

type DisabledMcpServer = BaseMcpServer & {
  enabled: false
  type?: undefined
}

type LocalMcpServer = BaseMcpServer & {
  type: 'local'
  command?: string
  args: string[]
  env?: Record<string, string>
  cwd?: string
}

type RemoteMcpServer = BaseMcpServer & {
  type: 'remote'
  url?: string
  headers?: Record<string, string>
  oauth?: McpOAuthConfig
}

type McpServer = DisabledMcpServer | LocalMcpServer | RemoteMcpServer

type McpConfig = {
  servers: Record<string, McpServer>
}

const targetPreferenceValues = new Set<McpTargetPreference>([
  'enabled',
  'disabled',
])
// `type` is intentionally absent: v2 infers the discriminant from the
// connection fields and rejects an explicit `type` (see validateServer).
const serverAllowedKeys = new Set([
  'args',
  'command',
  'cwd',
  'enabled',
  'env',
  'headers',
  'oauth',
  'timeoutMs',
  'url',
])
const serverNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

// In v2 `mcp` is a bare server map: every own key is a server name and every
// value a server definition. Both `servers` and `targets` left this object (the
// former flattened away, the latter moved to the root), so a config that still
// nests under them is a stale v1 shape and gets a guiding error.
function validateMcpConfig(value: unknown): ValidationResult<McpConfig> {
  const errors: ValidationIssue[] = []

  if (value === undefined) {
    return ok({ servers: {} })
  }

  if (!isRecord(value)) {
    return fail([{ path: 'mcp', message: 'must be an object' }])
  }

  if ('servers' in value) {
    errors.push({
      path: 'mcp.servers',
      message:
        'mcp.servers is removed in v2: mcp is now a bare server map (move servers up one level)',
    })
  }
  if ('targets' in value) {
    errors.push({
      path: 'mcp.targets',
      message: 'mcp.targets is removed in v2: use the root "targets" key',
    })
  }
  if (errors.length > 0) {
    return fail(errors)
  }

  const servers: Record<string, McpServer> = {}
  for (const [serverName, serverValue] of Object.entries(value)) {
    const serverPath = `mcp${formatObjectKey(serverName)}`
    if (!serverNamePattern.test(serverName)) {
      errors.push({
        path: serverPath,
        message:
          'server name must start with a letter or number and contain only letters, numbers, dot, underscore, or dash',
      })
      continue
    }

    const server = validateServer(serverValue, serverPath, errors)
    if (server) {
      servers[serverName] = server
    }
  }

  if (errors.length > 0) {
    return fail(errors)
  }

  return ok({ servers })
}

// Validates the root `targets` gate: keys must be known agent ids, values
// "enabled" or "disabled". knownAgentIds is injected by the caller (which owns
// the AGENTS registry) so the validator stays purely structural.
function validateRootTargets(
  value: unknown,
  knownAgentIds: readonly string[],
  errors: ValidationIssue[],
): Record<string, McpTargetPreference> {
  if (value === undefined) {
    return {}
  }

  if (!isRecord(value)) {
    errors.push({ path: 'targets', message: 'must be an object' })
    return {}
  }

  const targets: Record<string, McpTargetPreference> = {}
  const knownIds = new Set<string>(knownAgentIds)
  for (const [agentId, preference] of Object.entries(value)) {
    const path = `targets.${agentId}`
    if (!knownIds.has(agentId)) {
      errors.push({ path, message: 'uses an unsupported agent target' })
      continue
    }
    const targetPreference = validateEnumValue(
      preference,
      targetPreferenceValues,
      path,
      errors,
      'must be "enabled" or "disabled"',
    )
    if (!targetPreference) {
      continue
    }
    targets[agentId] = targetPreference
  }
  return targets
}

function validateServer(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
): McpServer | null {
  if (!isRecord(value)) {
    errors.push({ path, message: 'must be an object' })
    return null
  }

  // `type` is inferred from the connection fields in v2. Reject an explicit one
  // with a dedicated message before rejectUnknownKeys would flag it generically.
  if (value.type !== undefined) {
    errors.push({
      path: `${path}.type`,
      message: 'type is inferred from command/url and must be removed',
    })
    return null
  }

  rejectUnknownKeys(value, serverAllowedKeys, path, errors)

  const enabled = validateEnabled(value.enabled, `${path}.enabled`, errors)
  const timeoutMs = validateOptionalPositiveNumber(
    value.timeoutMs,
    `${path}.timeoutMs`,
    errors,
  )

  const hasCommand = value.command !== undefined
  const hasUrl = value.url !== undefined

  if (hasCommand && hasUrl) {
    errors.push({
      path,
      message: 'a server cannot set both command and url: command is local, url is remote',
    })
    return null
  }

  // Neither connection field: a disabled server is the suppression stub; an
  // enabled one cannot be typed and is an error.
  if (!hasCommand && !hasUrl) {
    if (enabled === false) {
      validateNoConnectionFieldsOnDisabledStub(value, path, errors)
      return timeoutMs === undefined
        ? { enabled: false }
        : { enabled: false, timeoutMs }
    }
    errors.push({
      path,
      message: 'an enabled server needs either command (local) or url (remote)',
    })
    return null
  }

  if (hasCommand) {
    return validateLocalServer(value, path, enabled, timeoutMs, errors)
  }

  return validateRemoteServer(value, path, enabled, timeoutMs, errors)
}

function validateLocalServer(
  value: Record<string, unknown>,
  path: string,
  enabled: boolean | null,
  timeoutMs: number | undefined,
  errors: ValidationIssue[],
): LocalMcpServer {
  rejectFields(value, ['headers', 'oauth', 'url'], path, errors)

  const command = validateOptionalString(
    value.command,
    `${path}.command`,
    errors,
  )
  const args =
    validateOptionalStringArray(value.args, `${path}.args`, errors) || []
  const env = validateOptionalStringRecord(value.env, `${path}.env`, errors)
  const cwd = validateOptionalString(value.cwd, `${path}.cwd`, errors)

  if (enabled === true && !command) {
    errors.push({
      path: `${path}.command`,
      message: 'is required for enabled local MCP servers',
    })
  }

  return omitUndefined({
    type: 'local',
    enabled: enabled ?? true,
    command,
    args,
    env,
    cwd,
    timeoutMs,
  })
}

function validateRemoteServer(
  value: Record<string, unknown>,
  path: string,
  enabled: boolean | null,
  timeoutMs: number | undefined,
  errors: ValidationIssue[],
): RemoteMcpServer {
  rejectFields(value, ['args', 'command', 'cwd', 'env'], path, errors)

  const url = validateOptionalUrl(value.url, `${path}.url`, errors)
  const headers = validateOptionalStringRecord(
    value.headers,
    `${path}.headers`,
    errors,
  )
  const oauth = validateOptionalOAuth(value.oauth, `${path}.oauth`, errors)

  if (enabled === true && !url) {
    errors.push({
      path: `${path}.url`,
      message: 'is required for enabled remote MCP servers',
    })
  }

  return omitUndefined({
    type: 'remote',
    enabled: enabled ?? true,
    url,
    headers,
    oauth,
    timeoutMs,
  })
}

function validateEnabled(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
): boolean | null {
  if (value === undefined) {
    return true
  }
  if (typeof value !== 'boolean') {
    errors.push({ path, message: 'must be a boolean' })
    return null
  }
  return value
}

function validateOptionalUrl(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
): string | undefined {
  const url = validateOptionalString(value, path, errors)
  if (!url) {
    return undefined
  }

  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      errors.push({ path, message: 'must use http or https' })
      return undefined
    }
  } catch {
    errors.push({ path, message: 'must be a valid URL' })
    return undefined
  }

  return url
}

function validateOptionalOAuth(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
): McpOAuthConfig | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value === 'boolean') {
    return value
  }
  if (!isRecord(value)) {
    errors.push({ path, message: 'must be a boolean or object' })
    return undefined
  }
  rejectUnknownKeys(value, ['resource', 'scopes'], path, errors)
  const resource = validateOptionalString(
    value.resource,
    `${path}.resource`,
    errors,
  )
  const scopes = validateOptionalStringArray(
    value.scopes,
    `${path}.scopes`,
    errors,
  )
  return omitUndefined({ resource, scopes })
}

function validateNoConnectionFieldsOnDisabledStub(
  value: Record<string, unknown>,
  path: string,
  errors: ValidationIssue[],
): void {
  rejectFields(
    value,
    ['args', 'command', 'cwd', 'env', 'headers', 'oauth', 'url'],
    path,
    errors,
  )
}

export { validateMcpConfig, validateRootTargets }
export type { McpConfig, McpOAuthConfig, McpServer, McpTargetPreference }
