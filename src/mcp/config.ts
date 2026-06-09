import { validateMcpConfig, type McpConfig } from './validator.ts'
import { AGENT_MCP_TARGET_IDS } from '../agents/index.ts'
import { isRecord, type ValidationIssue } from '../validation.ts'

/**
 * Like ValidationResult, but failures name which config file produced them so
 * errors are not blamed on the user config when the base config is broken.
 */
type McpConfigResolution =
  | { ok: true; value: McpConfig }
  | { ok: false; errors: ValidationIssue[]; source: 'base' | 'merged' }

function resolveMcpConfig(
  baseValue: unknown,
  userValue: unknown,
): McpConfigResolution {
  const baseResult = validateMcpConfig(baseValue, AGENT_MCP_TARGET_IDS)
  if (!baseResult.ok) {
    return { ...baseResult, source: 'base' }
  }

  const mergedResult = validateMcpConfig(
    mergeRawMcpConfig(baseValue, userValue),
    AGENT_MCP_TARGET_IDS,
  )
  if (!mergedResult.ok) {
    return {
      ok: false,
      errors: withPartialOverrideHints(
        mergedResult.errors,
        baseValue,
        userValue,
      ),
      source: 'merged',
    }
  }
  return mergedResult
}

/**
 * A user override carrying extra fields next to `enabled: true` replaces the
 * whole base entry by design, which then fails validation with a bare type
 * error. Point at the actual mistake instead.
 */
function withPartialOverrideHints(
  errors: ValidationIssue[],
  baseValue: unknown,
  userValue: unknown,
): ValidationIssue[] {
  const baseServers = isRecord(baseValue) ? baseValue.servers : undefined
  const userServers = isRecord(userValue) ? userValue.servers : undefined
  if (!isRecord(baseServers) || !isRecord(userServers)) {
    return errors
  }

  return errors.map((error) => {
    const match = /^servers\.([^.]+)\.type$/.exec(error.path)
    if (!match) return error
    const name = match[1]
    const userServer = userServers[name]
    if (
      baseServers[name] === undefined ||
      !isRecord(userServer) ||
      userServer.type !== undefined ||
      userServer.enabled !== true
    ) {
      return error
    }
    return {
      ...error,
      message: `${error.message} (a server override replaces the whole base entry; restate the full server, or use { "enabled": true } alone to re-enable it)`,
    }
  })
}

function mergeRawMcpConfig(baseValue: unknown, userValue: unknown): unknown {
  if (userValue === undefined) {
    return baseValue
  }
  if (!isRecord(baseValue)) {
    return userValue
  }
  if (!isRecord(userValue)) {
    return userValue
  }

  return {
    ...baseValue,
    ...userValue,
    targets: mergeRawMap(baseValue.targets, userValue.targets),
    servers: mergeRawServers(baseValue.servers, userValue.servers),
  }
}

function mergeRawMap(baseValue: unknown, userValue: unknown): unknown {
  if (userValue === undefined) {
    return baseValue
  }
  if (!isRecord(baseValue) || !isRecord(userValue)) {
    return userValue
  }
  return { ...baseValue, ...userValue }
}

function mergeRawServers(baseValue: unknown, userValue: unknown): unknown {
  if (userValue === undefined) {
    return baseValue
  }
  if (!isRecord(baseValue) || !isRecord(userValue)) {
    return userValue
  }

  const merged: Record<string, unknown> = { ...baseValue }
  for (const [serverName, userServer] of Object.entries(userValue)) {
    const baseServer = baseValue[serverName]
    if (isEnabledOnlyServer(userServer) && baseServer !== undefined) {
      merged[serverName] = { ...baseServer, enabled: true }
      continue
    }
    merged[serverName] = userServer
  }
  return merged
}

function isEnabledOnlyServer(value: unknown): boolean {
  return (
    isRecord(value) && Object.keys(value).length === 1 && value.enabled === true
  )
}

export { resolveMcpConfig }
export type { McpConfigResolution }
