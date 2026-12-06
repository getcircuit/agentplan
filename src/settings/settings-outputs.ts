// Assembles the settings surface for a generate run: it
// resolves the layer-tagged `extends` fold at `(to, key)` granularity, then plans
// the owned-entry operations that splice the owned keys into their user-owned
// target files. The direct analogue of `harness-files-outputs.ts`, but the output
// is owned-entry operations (co-authored, per-key) rather than whole-file writes.
//
// The apply half — executing the operations and building their post-execution
// `settings-entries:<id>` ledger records — is the generic owned-entry path in
// apply.ts; this module produces exactly the operations that path consumes. Its
// diagnostics are fatal on an error member: the caller aborts before any write,
// exactly as the harnessFiles and custom-agent surfaces do.

import { configLayer, mergeLayers } from '../declared-config.ts'
import type { ConfigLayer } from '../declared-config.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import type { OwnedEntryOperation } from '../artifacts/owned-entry.ts'
import type { SettingsMergeOperation } from './settings-merge.ts'
import type { HarnessId } from '../agents/contract.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { hasErrors } from '../diagnostics.ts'
import type { UserConfig } from '../user-config-contract.ts'
import { buildSettingsPlan } from './settings-plan.ts'
import type { SettingsEntriesRetention } from './settings-plan.ts'
import { resolveSettings } from './settings-resolve.ts'
import {
  SETTINGS_ARRAY_LEDGER_PREFIX,
  SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX,
} from './settings-owned-entry.ts'

/**
 * The settings surface's contribution to a generate run: the grouped owned-entry
 * operations (per-key splices into user-owned config files) and every diagnostic
 * the fold and the plan raised. Unlike a whole-file surface it carries no
 * plan-derived ledger — the owned-entry records are built AFTER execution from
 * outcomes (only applied/unchanged keys are claimed), by the same apply path the
 * MCP owned-entry operations use.
 */
type SettingsOutputs = {
  operations: OwnedEntryOperation[]
  mergeOperations: SettingsMergeOperation[]
  /**
   * The prior whole-value hashes to RETAIN for datetime-pre-declined keys,
   * carried forward into the settings ledger records after the
   * shared owned-entry builder runs so a pre-declined key agentplan still owns is
   * never orphaned. Empty when no owned key datetime-pre-declined.
   */
  datetimeRetentions: SettingsEntriesRetention[]
  diagnostics: Diagnostic[]
}

/**
 * True when the prior lock already owns settings in some target file, at either
 * grain: a whole-value `settings-entries:` record or an element-level
 * `settings-array:` record. Either means there is prior state to
 * reconcile even when nothing is declared now (a config that dropped its keys, or
 * a disabled target, still needs its owned content spliced out).
 */
function hasPriorSettingsRecords(previousArtifacts: OwnedArtifact[]): boolean {
  return previousArtifacts.some(
    (artifact) =>
      (artifact.kind === 'owned-entries' &&
        artifact.id.startsWith(SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX)) ||
      (artifact.kind === 'owned-array-entries' &&
        artifact.id.startsWith(SETTINGS_ARRAY_LEDGER_PREFIX)),
  )
}

/**
 * Builds the settings surface from a config, the resolved harness gate, and the
 * prior ledger, or null when there is nothing to do (no declared entries anywhere,
 * no prior settings records, and no fold diagnostic). The null short-circuit keeps
 * a run without settings operationally identical to before.
 *
 * The extends fold merges the command's loaded bases the way every other
 * surface does, so a base config's settings entries are inherited identically to its
 * instructions, skills, MCP servers, and harness files. `enabledHarnesses` is the
 * resolved harness gate `generate` already computed; a target whose owning harness
 * is disabled removes every key it previously owned (an all-removal operation, its
 * claim dropped) — the same disable lifecycle every other surface honors.
 */
function buildSettingsOutputs({
  rootDir,
  userConfig,
  inherited,
  enabledHarnesses,
  previousArtifacts,
}: {
  rootDir: string
  userConfig: UserConfig
  /** The `extends` bases the command loaded. */
  inherited: ConfigLayer
  enabledHarnesses: Set<HarnessId>
  previousArtifacts: OwnedArtifact[]
}): SettingsOutputs | null {
  const diagnostics: Diagnostic[] = []
  const merged = mergeLayers(inherited, configLayer(userConfig))
  const { effective, diagnostics: foldDiagnostics } = resolveSettings(
    merged.settings,
    rootDir,
  )
  diagnostics.push(...foldDiagnostics)

  if (hasErrors(diagnostics)) {
    return {
      operations: [],
      mergeOperations: [],
      datetimeRetentions: [],
      diagnostics,
    }
  }

  // Nothing declared, nothing previously owned, and no fold error: skip planning
  // entirely so a no-settings run never threads an empty surface into apply.
  if (
    effective.length === 0 &&
    diagnostics.length === 0 &&
    !hasPriorSettingsRecords(previousArtifacts)
  ) {
    return null
  }

  const plan = buildSettingsPlan({
    effective,
    enabledHarnesses,
    previousArtifacts,
  })

  return {
    operations: plan.operations,
    mergeOperations: plan.mergeOperations,
    datetimeRetentions: plan.datetimeRetentions,
    diagnostics: [...diagnostics, ...plan.diagnostics],
  }
}

export { buildSettingsOutputs }
export type { SettingsOutputs }
