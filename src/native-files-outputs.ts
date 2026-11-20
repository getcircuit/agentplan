// Assembles the nativeFiles surface for a generate run (design-05):
// it resolves the layer-tagged `extends` fold, reads the prior lock's
// native-file records, and plans the whole-file writes/removals — the config→
// plan half of the surface. The apply half (post-execution outcome-based ledger,
// the hoisted disjointness preflight) lives in apply.ts; this module produces
// exactly the inputs apply.ts's `nativeFilesOutputs` parameter consumes.
//
// It reuses the same declared-config reader (`configLayer`/`loadInheritedConfig`/
// `mergeLayers`) every other surface uses, so a base config's native entries are
// inherited identically to its instructions, skills, and MCP servers. The fold
// (`resolveNativeFiles`) is the one place native entries do NOT ride the blind
// array concat, because a downstream config must be able to repoint or drop an
// inherited pair (design-05, "Override and suppression under extends").

import {
  configLayer,
  loadInheritedConfig,
  mergeLayers,
} from './declared-config.ts'
import type { AgentId } from './agents/contract.ts'
import type { UserConfig } from './generate.ts'
import { resolveNativeFiles } from './native-files-resolve.ts'
import type { ResolvedNativeFile } from './native-files-resolve.ts'
import { planNativeFiles } from './native-files-plan.ts'
import type { NativeFileArtifact } from './artifacts/native-file-ledger.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import type { ArtifactOperations } from './artifacts/materialize.ts'
import { emptyOperations } from './artifacts/materialize.ts'
import { hasErrors } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'

/**
 * The nativeFiles surface's contribution to a generate run: the apply-time
 * operations (whole-file writes and stale removals), the desired ledger records
 * proving them, the prior records driving retain/drop transitions, and every
 * diagnostic the fold and the plan raised. `diagnostics` is fatal on an
 * error-severity member — the caller aborts before apply, exactly as it does for
 * the source↔output guard.
 */
type NativeFilesOutputs = {
  operations: ArtifactOperations
  desired: NativeFileArtifact[]
  prior: NativeFileArtifact[]
  diagnostics: Diagnostic[]
}

/**
 * The fold-resolved effective source→destination pairs for a config, plus the
 * fold's own diagnostics (entry-shape errors, same-layer duplicate `to`,
 * no-match drops). Shared by the surface builder here AND the source↔output
 * overlap guard (`guard-materializable-sources.ts`), so both reason over the
 * exact same effective set. The guard discards these diagnostics — they are
 * surfaced once, by the surface builder — and reads only the `from`/`to` pairs.
 */
function resolveEffectiveNativeFiles(
  rootDir: string,
  userConfig: unknown,
): { effective: ResolvedNativeFile[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = []
  const extendsValue =
    typeof userConfig === 'object' && userConfig !== null
      ? (userConfig as { extends?: unknown }).extends
      : undefined

  // Merge base…self, preserving each entry's `layer` tag, then fold by declared
  // `to`. mergeLayers concatenates the native entries without erasing which
  // layer each came from, which is what lets the fold tell a same-layer
  // duplicate (a mistake) from a cross-layer override (legal).
  const merged = mergeLayers(
    loadInheritedConfig(rootDir, extendsValue, diagnostics),
    configLayer(userConfig ?? {}),
  )

  const resolved = resolveNativeFiles(merged.nativeFiles)

  return {
    effective: resolved.effective,
    diagnostics: [...diagnostics, ...resolved.diagnostics],
  }
}

/**
 * The prior lock's native-file records, filtered from the unified ledger and
 * DEDUPED by path (first occurrence wins).
 *
 * `parseOwnedArtifacts` keeps every syntactically valid record, so a
 * hand-edited or corrupted lock can carry two `native-file` records for one
 * path. Left as-is that duplicate would reach `deriveNativeFileLedger` (which
 * fail-loud-throws on a duplicate path) or produce two removals for one path —
 * but the throw fires AFTER AGENTS.md and every pre-lock surface already
 * executed, aborting mid-apply with no new lock written. Deduping here keeps a
 * malformed lock from ever poisoning planning or the ledger derivation; the
 * first record is a fine representative (both claim the same path).
 */
function nativeFilePriorRecords(
  previousArtifacts: OwnedArtifact[],
): NativeFileArtifact[] {
  const byPath = new Map<string, NativeFileArtifact>()

  for (const artifact of previousArtifacts) {
    if (artifact.kind !== 'native-file') continue
    if (!byPath.has(artifact.path)) byPath.set(artifact.path, artifact)
  }

  return [...byPath.values()]
}

/**
 * Builds the nativeFiles surface from a config and the prior ledger, or null
 * when there is nothing to do (no declared entries anywhere AND no prior
 * native-file records). The null short-circuit keeps a run without native files
 * operationally identical to before: no planning, no filesystem case probe, no
 * empty surface threaded into apply.
 *
 * Reads native source files from disk (to hash them and read their exec bit) but
 * writes nothing and touches no lock — apply.ts owns materialization. The prior
 * records come from the UNIFIED lock reader (`readLockOwnedArtifacts`) filtered
 * to `native-file`, never the narrow instructions-only reader, so a repoint or a
 * config removal correctly derives its removals against everything previously
 * owned.
 *
 * `enabledTargets` is the resolved harness gate (the SAME set the settings
 * surface gates on). A `to` whose owning harness is disabled is not-desired: it
 * is not materialized, and any prior one is orphan-removed — exactly like every
 * other whole-file surface (design-05 gate, deferred there, implemented here).
 */
function buildNativeFilesOutputs({
  rootDir,
  userConfig,
  previousArtifacts,
  enabledTargets,
}: {
  rootDir: string
  userConfig: UserConfig
  previousArtifacts: OwnedArtifact[]
  enabledTargets: Set<AgentId>
}): NativeFilesOutputs | null {
  const { effective, diagnostics: foldDiagnostics } =
    resolveEffectiveNativeFiles(rootDir, userConfig)
  const prior = nativeFilePriorRecords(previousArtifacts)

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

  const plan = planNativeFiles({
    rootDir,
    effective,
    priorRecords: prior,
    enabledTargets,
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

export { buildNativeFilesOutputs, resolveEffectiveNativeFiles }
export type { NativeFilesOutputs }
