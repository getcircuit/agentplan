import { type Diagnostic } from '../diagnostics.ts'
import { type OwnedArtifact } from './ledger.ts'
import { type ArtifactOperations } from './materialize.ts'
import { type OwnedEntryOperation } from './owned-entry.ts'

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
}

export type { SurfacePlan }
