import * as v from './vendor/valibot.mjs'

import type { HarnessId } from './agents/contract.ts'

/**
 * The one shared per-harness gate preference. Surface-neutral: a root
 * `harnesses` entry sets this for every surface owned by that harness, so it
 * lives at the gate layer, not under `mcp/`.
 */
const harnessPreferenceSchema = v.picklist(['enabled', 'disabled'])

type HarnessPreference = v.InferOutput<typeof harnessPreferenceSchema>

/**
 * Why a harness gate has its value: 'explicit' marks a gate set by a root
 * `harnesses` entry; 'detected' marks one the harness earned by host
 * detection; 'default' marks the disabled fallback for an undetected harness
 * with no explicit entry.
 */
type GateSource = 'explicit' | 'detected' | 'default'

/**
 * The one shared per-harness gate, resolved once from the root `harnesses` map
 * and the detected-harness set. Every surface planner consumes it; each surface
 * then ANDs its own intrinsic precondition
 * (only MCP has one: servers must be declared). An explicit "enabled" turns
 * the gate on but never overrides a surface's own precondition.
 *
 * This lives at the surface-neutral layer, not under `mcp/`, because the gate is
 * cross-surface enable/disable logic, not MCP-specific. Keeping it here lets
 * `mcp/` stay a leaf that nothing in the harness or custom-agents path imports
 * for a runtime value.
 *
 *   gate(harness) = explicit harnesses[harness] if present, else (detected ? enabled : disabled)
 */
type HarnessGate = {
  value: HarnessPreference
  source: GateSource
}

function resolveHarnessGate(
  harnessId: HarnessId,
  harnesses: Record<string, HarnessPreference>,
  detected: boolean,
): HarnessGate {
  const explicit = harnesses[harnessId]

  if (explicit) {
    return { value: explicit, source: 'explicit' }
  }

  if (detected) {
    return { value: 'enabled', source: 'detected' }
  }

  return { value: 'disabled', source: 'default' }
}

export { resolveHarnessGate, harnessPreferenceSchema }
export type { HarnessGate, GateSource, HarnessPreference }
