import { type Diagnostic } from '../diagnostics.ts'
import { type OwnedArtifact } from './ledger.ts'
import { type ArtifactOperations } from './materialize.ts'

/**
 * One materialized surface's contribution to a generate run: its apply-time
 * filesystem operations, the ownership ledger entries proving what it wrote,
 * and any diagnostics it raised. surfaceId gives a stable key for fixed write
 * ordering and per-surface reporting. Adding a future surface is additive to
 * the surfacePlans array, not a new apply parameter.
 */
type SurfacePlan = {
  surfaceId: string
  operations: ArtifactOperations
  ledger: OwnedArtifact[]
  diagnostics: Diagnostic[]
}

export type { SurfacePlan }
