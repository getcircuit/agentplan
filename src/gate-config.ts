import * as v from './vendor/valibot.mjs'

import type { HarnessId } from './agents/contract.ts'
import { HARNESS_IDS } from './agents/index.ts'
import { harnessPreferenceSchema, resolveHarnessGate } from './gate.ts'
import type { HarnessPreference } from './gate.ts'
import { issueKeys, jsonRecord } from './json-shapes.ts'
import { withUpgradeHint } from './upgrade-from-1x/index.ts'
import { isRecord } from './validation.ts'
import type { ValidationIssue } from './validation.ts'

/**
 * Resolution of the root `harnesses` gate map. Like ValidationResult, but
 * failures name which config file produced them so a broken base entry is not
 * blamed on the user config (mirrors resolveMcpConfig's source blaming).
 */
type RootHarnessesResolution =
  | { ok: true; value: Record<string, HarnessPreference> }
  | { ok: false; errors: ValidationIssue[]; source: 'base' | 'merged' }

/**
 * Builds the schema of the root `harnesses` gate: a map from one of
 * `harnessIds` to a harness preference. The metadata lists each harness as a
 * property so editors complete the harness ids.
 */
function harnessGateSchema(harnessIds: readonly string[]) {
  const knownIds = new Set<string>(harnessIds)

  return v.pipe(
    jsonRecord(
      v.pipe(
        v.string(),
        v.check((harnessId) => knownIds.has(harnessId)),
      ),
      harnessPreferenceSchema,
    ),
    v.description(
      'Per-harness gate. One entry gates a harness across every surface it owns (instruction bridge, skills bridge, MCP artifact). Values are "enabled" or "disabled". Omit a harness to follow host detection.',
    ),
    v.metadata({
      additionalProperties: false,
      properties: Object.fromEntries(
        harnessIds.map((harnessId) => [
          harnessId,
          { enum: harnessPreferenceSchema.options },
        ]),
      ),
    }),
  )
}

/** The root `harnesses` gate over every registered harness. */
const rootHarnessesSchema = harnessGateSchema(HARNESS_IDS)

/**
 * Validates the root `harnesses` gate: keys must be known harness ids, values
 * "enabled" or "disabled". Returns the gate when it is valid; otherwise pushes
 * one error per broken entry, in input order, and returns an empty gate. An
 * unknown harness id is reported once, without also judging its value.
 * knownHarnessIds is injected by the caller (which owns the HARNESSES
 * registry) so the validator stays purely structural.
 */
function validateRootHarnesses(
  value: unknown,
  knownHarnessIds: readonly string[],
  errors: ValidationIssue[],
): Record<string, HarnessPreference> {
  if (value === undefined) {
    return {}
  }

  const result = v.safeParse(harnessGateSchema(knownHarnessIds), value)

  if (result.success) {
    return result.output
  }

  const unknownIds = new Set<string>()

  for (const issue of result.issues) {
    const [harnessId] = issueKeys(issue)

    if (harnessId === undefined) {
      errors.push({ path: 'harnesses', message: 'must be an object' })
      continue
    }

    const path = `harnesses.${harnessId}`

    if (issue.path?.[0]?.origin === 'key') {
      unknownIds.add(String(harnessId))
      errors.push({
        path,
        message: withUpgradeHint('is not a supported harness', {
          kind: 'harness-id',
          id: String(harnessId),
        }),
      })
    } else if (!unknownIds.has(String(harnessId))) {
      errors.push({ path, message: 'must be "enabled" or "disabled"' })
    }
  }

  return {}
}

/**
 * Resolves the root `harnesses` gate, blaming the base config when the broken
 * entry came from base alone. The gate resolves independently of MCP server
 * merging: it is surface-neutral, so its config home is the gate layer.
 */
function resolveRootHarnesses(
  baseHarnesses: unknown,
  userHarnesses: unknown,
): RootHarnessesResolution {
  const baseErrors: ValidationIssue[] = []

  validateRootHarnesses(baseHarnesses, HARNESS_IDS, baseErrors)
  if (baseErrors.length > 0) {
    return { ok: false, errors: baseErrors, source: 'base' }
  }

  const mergedErrors: ValidationIssue[] = []
  const value = validateRootHarnesses(
    mergeRawHarnesses(baseHarnesses, userHarnesses),
    HARNESS_IDS,
    mergedErrors,
  )

  if (mergedErrors.length > 0) {
    return { ok: false, errors: mergedErrors, source: 'merged' }
  }

  return { ok: true, value }
}

/**
 * The harnesses whose gate is on. An explicit preference wins; a harness
 * without one is on when the host has it installed. Every surface, the
 * dashboard and doctor read the enabled set from here so they agree on it.
 */
function enabledHarnesses(
  preferences: Record<string, HarnessPreference>,
  detected: ReadonlySet<HarnessId>,
): Set<HarnessId> {
  return new Set(
    HARNESS_IDS.filter(
      (harnessId) =>
        resolveHarnessGate(harnessId, preferences, detected.has(harnessId))
          .value === 'enabled',
    ),
  )
}

/**
 * Merges the base and user `harnesses` maps for a read-only view, such as
 * doctor or the dashboard, that must still render when the config is invalid.
 * User entries override base entries; any value other than "enabled" or
 * "disabled" is dropped instead of failing, so the harness follows detection.
 * Writing commands use {@link resolveRootHarnesses}, which rejects such a value.
 */
function harnessPreferencesForReading(
  baseHarnesses: unknown,
  userHarnesses: unknown,
): Record<string, HarnessPreference> {
  const merged = {
    ...(isRecord(baseHarnesses) ? baseHarnesses : {}),
    ...(isRecord(userHarnesses) ? userHarnesses : {}),
  }
  const preferences: Record<string, HarnessPreference> = {}

  for (const [harnessId, value] of Object.entries(merged)) {
    if (value === 'enabled' || value === 'disabled') {
      preferences[harnessId] = value
    }
  }

  return preferences
}

function mergeRawHarnesses(baseValue: unknown, userValue: unknown): unknown {
  if (userValue === undefined) {
    return baseValue
  }

  if (!isRecord(baseValue) || !isRecord(userValue)) {
    return userValue
  }

  return { ...baseValue, ...userValue }
}

export {
  enabledHarnesses,
  harnessPreferencesForReading,
  resolveRootHarnesses,
  rootHarnessesSchema,
  validateRootHarnesses,
}
export type { RootHarnessesResolution }
