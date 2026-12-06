// Attributes harness-file destinations to adapter-declared roots. Entry-owned
// files and cross-read custom-agent directories remain reserved because an
// opaque whole-file copy cannot safely share either ownership boundary.

import { HARNESSES, customAgentsSurfaces } from './agents/index.ts'
import type { HarnessId, CustomAgentsSurface } from './agents/contract.ts'
import {
  isOwnedEntrySurfacePath,
  reservedPathKey,
} from './owned-entry-paths.ts'
import { canonicalizeRootRelativePath, isUnderDir } from './paths.ts'

/**
 * Why a native `to` is not a legal target:
 * - `owned-entry`: the path is an entry-owned MCP config file (`.mcp.json`,
 *   `opencode.json`, `.codex/config.toml`, `.cursor/mcp.json`, …). agentplan
 *   splices individual MCP server entries into these; a whole-file
 *   native copy would fight that owner, so its content must travel via the MCP
 *   surface, never this one.
 * - `cross-read-agent-dir`: the path is inside a custom-agent directory that
 *   another harness also auto-reads (`.claude/agents`, `.codex/agents`). See the
 *   safety rule on `crossReadAgentDirs`.
 * - `not-a-harness-dir`: the path is under no known harness dot-dir at all (a
 *   `.prettierrc`, a `.devcontainer/…`, a `.vscode/…`, a bare root file). This is
 *   the anti-dumping-ground guard: harnessFiles targets harness dirs only.
 */
type NativeTargetRejection =
  | 'owned-entry'
  | 'cross-read-agent-dir'
  | 'not-a-harness-dir'

/**
 * The result of attributing a native `to` path. A legal target resolves to its
 * owning harness plus the harnesses that cross-read the same path; anything else
 * carries a rejection reason. Modeled as a discriminated union on the presence of
 * `rejected` so a caller must handle both arms.
 *
 * `readers` is empty for every allowed path: the only cross-reads the registry
 * models are custom-agent directories, and those are rejected before
 * attribution because their opaque files cannot be validated for every reader.
 */
type NativeTargetAttribution =
  | { owner: HarnessId; readers: HarnessId[] }
  | { rejected: NativeTargetRejection }

/** Projects each adapter-declared native root to its owning agent. */
function nativeRootOwners(): Array<{ dotDir: string; owner: HarnessId }> {
  const rows: Array<{ dotDir: string; owner: HarnessId }> = []

  for (const harness of HARNESSES) {
    for (const surface of harness.surfaces) {
      if (surface.kind !== 'harnessFiles') continue
      rows.push({ dotDir: surface.root, owner: harness.id })
    }
  }

  return rows
}

/**
 * The custom-agent directories that at least one OTHER harness auto-reads,
 * derived from the registry: the union of every harness's `crossReadsSurfaceIds`,
 * each resolved to the owning surface's `dir`. Concretely `.claude/agents` and
 * `.codex/agents` (Cursor cross-reads both). A `to` inside one of these is
 * rejected.
 *
 * This is a SAFETY denylist, so an unresolved cross-read id FAILS LOUD: a
 * misspelled or renamed `crossReadsSurfaceIds` reference throws (mirroring
 * scan-graph's `resolveSurfaceDir`) rather than silently dropping the exclusion
 * and letting a cross-read dir become attributable.
 *
 * RATIONALE (why exclude rather than admit): a harness file is opaque bytes. The
 * registry can NAME the readers of a shared dir but cannot prove a Claude-native
 * `.claude/agents/Explore.md` (carrying `model`/`permissionMode` fields the
 * portable schema rejects) is valid for Cursor and Codex, which read the same
 * dir. The reader-aware check works only for parsed custom agents, so opaque
 * harness files in cross-read directories remain outside this surface.
 */
function crossReadAgentDirsFrom(surfaces: CustomAgentsSurface[]): string[] {
  const dirBySurfaceId = new Map(
    surfaces.map((surface) => [surface.surfaceId, surface.dir]),
  )

  const dirs = new Set<string>()
  for (const surface of surfaces) {
    for (const readSurfaceId of surface.crossReadsSurfaceIds) {
      const dir = dirBySurfaceId.get(readSurfaceId)
      if (dir == null) {
        throw new Error(
          `native-target: crossReadsSurfaceIds references unknown customAgents surfaceId "${readSurfaceId}"`,
        )
      }
      dirs.add(dir)
    }
  }

  return [...dirs]
}

/** The registry's cross-read custom-agent directories; see {@link crossReadAgentDirsFrom}. */
function crossReadAgentDirs(): string[] {
  return crossReadAgentDirsFrom(
    customAgentsSurfaces().map(({ surface }) => surface),
  )
}

/**
 * Attributes a contained root-relative path. Order is load-bearing: reserved
 * owned-entry paths, then cross-read agent dirs, then native-root ownership,
 * then rejection when no harness root matches. Both reserved checks ignore
 * letter case (see `reservedPathKey`); root ownership matches case exactly, so
 * a case variant of a harness root is rejected as not-a-harness-dir.
 */
function attributeNativeTarget(to: string): NativeTargetAttribution {
  const canonical = canonicalizeRootRelativePath(to)

  if (isOwnedEntrySurfacePath(canonical)) {
    return { rejected: 'owned-entry' }
  }

  const reservedKey = reservedPathKey(canonical)
  for (const dir of crossReadAgentDirs()) {
    if (isUnderDir(reservedKey, reservedPathKey(dir))) {
      return { rejected: 'cross-read-agent-dir' }
    }
  }

  for (const { dotDir, owner } of nativeRootOwners()) {
    if (isUnderDir(canonical, dotDir)) {
      return { owner, readers: [] }
    }
  }

  return { rejected: 'not-a-harness-dir' }
}

export { attributeNativeTarget, crossReadAgentDirs, crossReadAgentDirsFrom }
export type { NativeTargetAttribution, NativeTargetRejection }
