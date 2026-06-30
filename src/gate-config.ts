import { AGENT_IDS } from './agents/index.ts'
import type { TargetPreference } from './gate.ts'
import { isRecord, validateEnumValue } from './validation.ts'
import type { ValidationIssue } from './validation.ts'

/**
 * Resolution of the root `targets` gate map. Like ValidationResult, but failures
 * name which config file produced them so a broken base entry is not blamed on
 * the user config (mirrors resolveMcpConfig's source blaming).
 */
type RootTargetsResolution =
  | { ok: true; value: Record<string, TargetPreference> }
  | { ok: false; errors: ValidationIssue[]; source: 'base' | 'merged' }

const targetPreferenceValues = new Set<TargetPreference>([
  'enabled',
  'disabled',
])

/**
 * Validates the root `targets` gate: keys must be known agent ids, values
 * "enabled" or "disabled". knownAgentIds is injected by the caller (which owns
 * the AGENTS registry) so the validator stays purely structural.
 */
function validateRootTargets(
  value: unknown,
  knownAgentIds: readonly string[],
  errors: ValidationIssue[],
): Record<string, TargetPreference> {
  if (value === undefined) {
    return {}
  }

  if (!isRecord(value)) {
    errors.push({ path: 'targets', message: 'must be an object' })

    return {}
  }

  const targets: Record<string, TargetPreference> = {}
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

/**
 * Resolves the root `targets` gate, blaming the base config when the broken
 * entry came from base alone. Targets resolve independently of MCP server
 * merging: the gate is surface-neutral, so its config home is the gate layer.
 */
function resolveRootTargets(
  baseTargets: unknown,
  userTargets: unknown,
): RootTargetsResolution {
  const baseErrors: ValidationIssue[] = []

  validateRootTargets(baseTargets, AGENT_IDS, baseErrors)
  if (baseErrors.length > 0) {
    return { ok: false, errors: baseErrors, source: 'base' }
  }

  const mergedErrors: ValidationIssue[] = []
  const value = validateRootTargets(
    mergeRawTargets(baseTargets, userTargets),
    AGENT_IDS,
    mergedErrors,
  )

  if (mergedErrors.length > 0) {
    return { ok: false, errors: mergedErrors, source: 'merged' }
  }

  return { ok: true, value }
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

export { resolveRootTargets, validateRootTargets }
export type { RootTargetsResolution }
