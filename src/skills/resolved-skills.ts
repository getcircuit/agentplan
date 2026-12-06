import path from 'node:path'

import { UserFacingError } from '../user-facing-error.ts'
import { buildSurfaceInputs } from '../surface-inputs.ts'
import type { SurfaceInputs } from '../surface-inputs.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { computeResolvedSkillsAndSchema } from './generate-skills.ts'
import type { ShadowedSkill, SkillLockEntry } from './generate-skills.ts'

/**
 * The read side of the shared skill compute: recomputes the resolved skill
 * inventory purely from config + on-disk sources, with NO filesystem writes and
 * NO runtime materialization. `list` and `doctor` read this. The lock persists
 * no skills snapshot, so this recompute is the only per-skill authority, and its
 * facts and counts always match what `generate` would decide.
 *
 * The three outcomes are distinct so callers never conflate them:
 * - `no-config`: the config file is absent (`list` returns null; nothing to show).
 * - `invalid-config`: the config is present but cannot be resolved — either its
 *   SHAPE is malformed (`buildSurfaceInputs` threw the workspace
 *   `UserFacingError`) or a valid-shape config fails resolution on a bad
 *   preference or an unresolvable `file:` pin (`computeResolvedSkillsAndSchema`
 *   threw the skills `UserFacingError`). Read-only callers (`list`, `doctor`)
 *   degrade gracefully instead of crashing; the underlying error itself is
 *   surfaced by the dedicated config validators.
 * - `computed`: the config is present; `skills` holds the resolved inventory
 *   (possibly empty when the config discovers no sources — a valid state, not an error).
 *   `skillsProperty` is the canonical `properties.skills` the schema doctor
 *   compares the on-disk `agentplan.schema.json` against — the exact object
 *   `generate` would write, so schema-autocomplete drift is judged against the
 *   generator's own output rather than a re-derived key set.
 */
type ComputeResolvedSkillsResult =
  | { kind: 'no-config' }
  | {
      kind: 'invalid-config'
      message: string
      // `config-shape`: a shape-invalid config, found while reading it.
      // Doctor already reports these via validateUserSkills, so it skips them.
      // `skills-config`: a resolvable-shape config with a bad skills preference
      // such as an unresolvable `file:` pin, found while resolving skills. Only
      // compute/generate surfaces it, so doctor must emit it or it stays silent.
      reason: 'config-shape' | 'skills-config'
    }
  | {
      kind: 'computed'
      skills: SkillLockEntry[]
      shadowed: ShadowedSkill[]
      skillsProperty: Record<string, unknown>
      runtimeDiagnostics: Diagnostic[]
    }

function computeResolvedSkillsWorkspace({
  configPath,
}: {
  configPath: string
}): ComputeResolvedSkillsResult {
  // Read-only callers must not crash on user input, so a UserFacingError from
  // either step becomes `invalid-config`, and the step that threw decides the
  // reason. Anything else is a real bug and rethrows.
  let inputs: SurfaceInputs | null

  try {
    inputs = buildSurfaceInputs(path.resolve(configPath))
  } catch (error) {
    if (!(error instanceof UserFacingError)) throw error

    return {
      kind: 'invalid-config',
      message: error.message,
      reason: 'config-shape',
    }
  }

  if (!inputs) return { kind: 'no-config' }

  try {
    // ONE resolveSkills pass backs both the resolved inventory and the schema
    // fragment, so the two facts a doctor/list recompute exposes cannot
    // disagree if sources change mid-run. It throws for a skills preference
    // that cannot be resolved, such as a `file:` pin to a missing folder.
    return {
      kind: 'computed',
      ...computeResolvedSkillsAndSchema(inputs.skillOptions),
    }
  } catch (error) {
    if (!(error instanceof UserFacingError)) throw error

    return {
      kind: 'invalid-config',
      message: error.message,
      reason: 'skills-config',
    }
  }
}

export { computeResolvedSkillsWorkspace }
export type { ComputeResolvedSkillsResult }
