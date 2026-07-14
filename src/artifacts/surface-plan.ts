import { type Diagnostic } from '../diagnostics.ts'
import { type OwnedArtifact } from './ledger.ts'
import { type ArtifactOperations } from './materialize.ts'
import { type OwnedEntryOperation } from './owned-entry.ts'
import { type SettingsMergeOperation } from '../settings/settings-merge.ts'

/**
 * One materialized surface's contribution to a generate run: its apply-time
 * filesystem operations, the ownership ledger entries proving what it wrote,
 * and any diagnostics it raised. surfaceId gives a stable key for fixed write
 * ordering and per-surface reporting. Adding a future surface is additive to
 * the surfacePlans array, not a new apply parameter.
 *
 * `ownedEntryOperations` carries grouped per-entry edits into user-owned native
 * config files (opencode.json, .gemini/settings.json, .codex/config.toml). They
 * are executed alongside `operations` but through a different executor
 * (`executeOwnedEntryOperation`) because they splice managed entries in place
 * and never own the containing file. Absent for every whole-file surface; no
 * production surface emits them yet (the format strategies are later beads),
 * so today this is always undefined outside tests. Unlike `ledger`, which is
 * plan-derived and pre-computed, an owned-entry surface's ledger records are
 * built AFTER execution from the returned outcomes (only applied/unchanged
 * entries may be claimed), so no ledger is carried for these here.
 */
type SurfacePlan = {
  surfaceId: string
  operations: ArtifactOperations
  ledger: OwnedArtifact[]
  diagnostics: Diagnostic[]
  ownedEntryOperations?: OwnedEntryOperation[]
  /**
   * Grouped array-element merge operations (design-08): the settings surface's
   * array-containing owned keys, spliced by element-level provenance rather than
   * whole value. They fold into the SAME per-file `executeFileSteps` read-modify-
   * write as `ownedEntryOperations`, so a co-hosted file (an array-free key AND an
   * array-containing key) still lands in one write. Only the settings surface
   * emits them; absent everywhere else.
   */
  settingsMergeOperations?: SettingsMergeOperation[]
}

export type { SurfacePlan }
