import { validateMcpConfig } from './validator.ts'
import type { McpConfig } from './validator.ts'
import { isRecord } from '../validation.ts'
import type { ValidationIssue } from '../validation.ts'

/**
 * Like ValidationResult, but failures name which config file produced them so
 * errors are not blamed on the user config when the base config is broken.
 */
type McpConfigResolution =
  | { ok: true; value: McpConfig }
  | { ok: false; errors: ValidationIssue[]; source: 'base' | 'merged' }

// In v2 `mcp` is a bare server map. The merge replaces whole base servers with
// user servers (except for enablement-only overrides), then validates the
// flattened map. Root `harnesses` resolves separately in gate-config.
function resolveMcpConfig(
  baseValue: unknown,
  userValue: unknown,
): McpConfigResolution {
  const baseResult = validateMcpConfig(baseValue)

  if (!baseResult.ok) {
    return { ...baseResult, source: 'base' }
  }

  const mergedResult = validateMcpConfig(
    isRecord(baseValue) && isRecord(userValue)
      ? mergeRawServers(baseValue, userValue)
      : userValue === undefined
        ? baseValue
        : userValue,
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
 * A user override carrying extra fields next to `enabled` replaces the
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
      typeof userServer.enabled !== 'boolean'
    ) {
      return error
    }

    return {
      ...error,
      message: `${error.message} (a server override replaces the whole base entry; restate the full server, or set only "enabled" and "timeoutMs" to keep its connection settings)`,
    }
  })
}

/** Folds a later raw server map over the previous map. */
function mergeRawServers(
  baseValue: Record<string, unknown>,
  userValue: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...baseValue }

  for (const [serverName, userServer] of Object.entries(userValue)) {
    const baseServer = baseValue[serverName]

    if (isEnablementOverride(userServer) && isRecord(baseServer)) {
      merged[serverName] = { ...baseServer, ...userServer }
      continue
    }

    merged[serverName] = userServer
  }

  return merged
}

/**
 * True when a server value sets `enabled`, and optionally `timeoutMs`, and
 * nothing else. Such a value overrides those fields of the base server with
 * the same name and keeps its connection settings.
 */
function isEnablementOverride(
  value: unknown,
): value is { enabled: boolean; timeoutMs?: unknown } {
  return (
    isRecord(value) &&
    typeof value.enabled === 'boolean' &&
    Object.keys(value).every((key) => key === 'enabled' || key === 'timeoutMs')
  )
}

export { mergeRawServers, resolveMcpConfig }
export type { McpConfigResolution }
