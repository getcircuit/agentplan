// Assembles the harnessFiles surface for a generate run:
// it resolves the layer-tagged `extends` fold, reads the prior lock's
// harness-file records, and plans the whole-file writes/removals — the config→
// plan half of the surface. The apply half (post-execution outcome-based ledger,
// the hoisted disjointness preflight) lives in apply.ts; this module produces
// exactly the inputs apply.ts's `harnessFilesOutputs` parameter consumes.
//
// It merges the command's loaded `extends` bases with `configLayer`/
// `mergeLayers`, as every other surface does, so a base config's native entries are
// inherited identically to its instructions, skills, and MCP servers. The fold
// (`resolveHarnessFiles`) is the one place native entries do NOT ride the blind
// array concat, because a downstream config must be able to repoint or drop an
// inherited pair.

import { configLayer, mergeLayers } from './declared-config.ts'
import type { ConfigLayer } from './declared-config.ts'
import type { HarnessId } from './agents/contract.ts'
import type { UserConfig } from './user-config-contract.ts'
import { resolveHarnessFiles } from './harness-files-resolve.ts'
import type { ResolvedHarnessFile } from './harness-files-resolve.ts'
import { planHarnessFiles } from './harness-files-plan.ts'
import { homeInstructionPathOf } from './agents/index.ts'
import { isCaseInsensitiveFilesystem, isHomeFolder } from './paths.ts'
import type { HarnessFileArtifact } from './artifacts/harness-file-ledger.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import type { ArtifactOperations } from './artifacts/materialize.ts'
import { emptyOperations } from './artifacts/materialize.ts'
import { hasErrors } from './diagnostics.ts'
import { isOwnedEntrySurfacePath } from './owned-entry-paths.ts'
import type { Diagnostic } from './diagnostics.ts'

/**
 * The harnessFiles surface's contribution to a generate run: the apply-time
 * operations (whole-file writes and stale removals), the desired ledger records
 * proving them, the prior records driving retain/drop transitions, and every
 * diagnostic the fold and the plan raised. `diagnostics` is fatal on an
 * error-severity member — the caller aborts before apply, exactly as it does for
 * the source↔output guard.
 */
type HarnessFilesOutputs = {
  operations: ArtifactOperations
  desired: HarnessFileArtifact[]
  prior: HarnessFileArtifact[]
  diagnostics: Diagnostic[]
}

/**
 * The fold-resolved effective source→destination pairs for a merged config
 * (bases first, then the user's own layer), plus the fold's own diagnostics (entry-shape errors, same-layer duplicate `to`,
 * no-match drops). Shared by the surface builder here AND the source↔output
 * overlap guard (`guard-materializable-sources.ts`), so both reason over the
 * exact same effective set. The guard discards these diagnostics — they are
 * surfaced once, by the surface builder — and reads only the `from`/`to` pairs.
 */
function resolveEffectiveHarnessFiles(merged: ConfigLayer): {
  effective: ResolvedHarnessFile[]
  diagnostics: Diagnostic[]
} {
  // mergeLayers keeps each entry's `layer` tag, which is what lets the fold
  // tell a same-layer duplicate (a mistake) from a cross-layer override (legal).
  return resolveHarnessFiles(merged.harnessFiles)
}

/**
 * The prior lock's harness-file records, filtered from the unified ledger and
 * DEDUPED by path (first occurrence wins). A record at an owned-entry surface
 * path is dropped.
 *
 * `parseOwnedArtifacts` keeps every syntactically valid record, so a
 * hand-edited or corrupted lock can carry two `harness-file` records for one
 * path. Left as-is that duplicate would reach `deriveHarnessFileLedger` (which
 * fail-loud-throws on a duplicate path) or produce two removals for one path —
 * but the throw fires AFTER AGENTS.md and every pre-lock surface already
 * executed, aborting mid-apply with no new lock written. Deduping here keeps a
 * malformed lock from ever poisoning planning or the ledger derivation; the
 * first record is a fine representative (both claim the same path).
 */
function harnessFilePriorRecords(
  previousArtifacts: OwnedArtifact[],
): HarnessFileArtifact[] {
  const byPath = new Map<string, HarnessFileArtifact>()

  for (const artifact of previousArtifacts) {
    if (artifact.kind !== 'harness-file') continue
    // agentplan never writes a harness file at a path it owns per entry or per
    // key, so such a record claims nothing and is not carried forward.
    if (isOwnedEntrySurfacePath(artifact.path)) continue
    if (!byPath.has(artifact.path)) byPath.set(artifact.path, artifact)
  }

  return [...byPath.values()]
}

/**
 * Builds the harnessFiles surface from a config and the prior ledger, or null
 * when there is nothing to do (no declared entries anywhere AND no prior
 * harness-file records). The null short-circuit keeps a run without harness files
 * operationally identical to before: no planning, no filesystem case probe, no
 * empty surface threaded into apply.
 *
 * Reads native source files from disk (to hash them and read their exec bit) but
 * writes nothing and touches no lock — apply.ts owns materialization. The prior
 * records come from the UNIFIED lock reader (`readLockOwnedArtifacts`) filtered
 * to `harness-file`, never the narrow instructions-only reader, so a repoint or a
 * config removal correctly derives its removals against everything previously
 * owned.
 *
 * `enabledHarnesses` is the resolved harness gate (the SAME set the settings
 * surface gates on). A `to` whose owning harness is disabled is not-desired: it
 * is not materialized, and any prior one is orphan-removed — exactly like every
 * other whole-file surface.
 */
function buildHarnessFilesOutputs({
  rootDir,
  userConfig,
  inherited,
  previousArtifacts,
  enabledHarnesses,
}: {
  rootDir: string
  userConfig: UserConfig
  /** The `extends` bases the command loaded. */
  inherited: ConfigLayer
  previousArtifacts: OwnedArtifact[]
  enabledHarnesses: Set<HarnessId>
}): HarnessFilesOutputs | null {
  const { effective, diagnostics: foldDiagnostics } =
    resolveEffectiveHarnessFiles(
      mergeLayers(inherited, configLayer(userConfig)),
    )
  // At home, a copy agentplan made at a home instruction path now belongs to
  // that home instruction file, which takes over its claim.
  const caseInsensitive = isHomeFolder(rootDir)
    ? isCaseInsensitiveFilesystem(rootDir)
    : null
  const prior = harnessFilePriorRecords(previousArtifacts).filter(
    (record) =>
      caseInsensitive === null ||
      homeInstructionPathOf(record.path, caseInsensitive) === null,
  )

  if (hasErrors(foldDiagnostics)) {
    return {
      operations: emptyOperations(),
      desired: [],
      prior,
      diagnostics: foldDiagnostics,
    }
  }

  // Nothing declared and nothing previously owned: skip planning entirely so a
  // no-native run never probes the filesystem or materializes an empty surface.
  // `effective` covers the declared side (an entry that folds away to nothing
  // still leaves no effective pair); a fold that raised a diagnostic (e.g. a
  // shape error) still produces one here, so a genuine config mistake is never
  // swallowed by the short-circuit.
  if (
    effective.length === 0 &&
    prior.length === 0 &&
    foldDiagnostics.length === 0
  ) {
    return null
  }

  const plan = planHarnessFiles({
    rootDir,
    effective,
    priorRecords: prior,
    enabledHarnesses,
  })

  return {
    operations: {
      ensureDirs: [],
      writes: plan.writes,
      removals: plan.removals,
      linkWrites: [],
      linkRemovals: [],
    },
    desired: plan.desired,
    prior,
    diagnostics: [...foldDiagnostics, ...plan.diagnostics],
  }
}

export { buildHarnessFilesOutputs, resolveEffectiveHarnessFiles }
export type { HarnessFilesOutputs }
