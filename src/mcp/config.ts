import {
  validateMcpConfig,
  validateRootTargets,
  type McpConfig,
  type McpTargetPreference,
} from './validator.ts'
import { AGENT_MCP_TARGET_IDS } from '../agents/index.ts'
import { isRecord, type ValidationIssue } from '../validation.ts'

/**
 * Like ValidationResult, but failures name which config file produced them so
 * errors are not blamed on the user config when the base config is broken.
 */
type McpConfigResolution =
  | { ok: true; value: McpConfig }
  | { ok: false; errors: ValidationIssue[]; source: 'base' | 'merged' }

type RootTargetsResolution =
  | { ok: true; value: Record<string, McpTargetPreference> }
  | { ok: false; errors: ValidationIssue[]; source: 'base' | 'merged' }

// In v2 `mcp` is a bare server map. The merge replaces whole base servers with
// user servers (with the `{ enabled: true }` re-enable stub), then validates the
// flattened map. Root `targets` resolves separately (resolveRootTargets).
function resolveMcpConfig(
  baseValue: unknown,
  userValue: unknown,
): McpConfigResolution {
  const baseResult = validateMcpConfig(baseValue)
  if (!baseResult.ok) {
    return { ...baseResult, source: 'base' }
  }

  const mergedResult = validateMcpConfig(mergeRawMcpConfig(baseValue, userValue))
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

// Resolves the root `targets` gate, blaming the base config when the broken
// entry came from base alone (mirrors resolveMcpConfig's source blaming).
function resolveRootTargets(
  baseTargets: unknown,
  userTargets: unknown,
): RootTargetsResolution {
  const baseErrors: ValidationIssue[] = []
  validateRootTargets(baseTargets, AGENT_MCP_TARGET_IDS, baseErrors)
  if (baseErrors.length > 0) {
    return { ok: false, errors: baseErrors, source: 'base' }
  }

  const mergedErrors: ValidationIssue[] = []
  const value = validateRootTargets(
    mergeRawTargets(baseTargets, userTargets),
    AGENT_MCP_TARGET_IDS,
    mergedErrors,
  )
  if (mergedErrors.length > 0) {
    return { ok: false, errors: mergedErrors, source: 'merged' }
  }
  return { ok: true, value }
}

/**
 * A user override carrying extra fields next to `enabled: true` replaces the
 * whole base entry by design, which can then fail validation. Point at the
 * actual mistake: the override dropped the connection field the base carried.
 */
function withPartialOverrideHints(
  errors: ValidationIssue[],
  baseValue: unknown,
  userValue: unknown,
): ValidationIssue[] {
  if (!isRecord(baseValue) || !isRecord(userValue)) {
    return errors
  }

  return errors.map((error) => {
    const match = /^mcp\.([^.]+)/.exec(error.path)
    if (!match) return error
    const name = match[1]
    const userServer = userValue[name]
    if (
      baseValue[name] === undefined ||
      !isRecord(userServer) ||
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
  return mergeRawServers(baseValue, userValue)
}

function mergeRawTargets(baseValue: unknown, userValue: unknown): unknown {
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

export { resolveMcpConfig, resolveRootTargets }
export type { McpConfigResolution, RootTargetsResolution }
