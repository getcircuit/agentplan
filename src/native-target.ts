// Target attribution for the nativeFiles surface (design-05, "Harness
// attribution (registry, not config)"). A native file declares no `target`: its
// owning harness is DERIVED from the destination path against the agent
// registry, which is why the config has no target field. This module is the pure
// matcher only; `.5` (validation/planning) calls it over each expanded `to`.
//
// The rule restricts targets to known harness directories (the anti-dumping
// guard) and refuses the two path classes a whole-file copy cannot safely own: a
// per-entry MCP config file (its content travels via the MCP owned-entry
// surface) and a cross-read custom-agent dir (opaque bytes the registry cannot
// prove valid for the other harnesses that also read it).

import { AGENTS, customAgentsSurfaces } from './agents/index.ts'
import type { AgentId, CustomAgentsSurface } from './agents/index.ts'
import { isOwnedEntrySurfacePath } from './owned-entry-paths.ts'
import { canonicalizeRootRelativePath, isUnderDir } from './paths.ts'

/**
 * Why a native `to` is not a legal target:
 * - `owned-entry`: the path is an entry-owned MCP config file (`.mcp.json`,
 *   `opencode.json`, `.codex/config.toml`, `.cursor/mcp.json`, …). agentplan
 *   splices individual MCP server entries into these (design-04); a whole-file
 *   native copy would fight that owner, so its content must travel via the MCP
 *   surface, never this one.
 * - `cross-read-agent-dir`: the path is inside a custom-agent directory that
 *   another harness also auto-reads (`.claude/agents`, `.codex/agents`). See the
 *   v1-scoping note on `crossReadAgentDirs`.
 * - `not-a-harness-dir`: the path is under no known harness dot-dir at all (a
 *   `.prettierrc`, a `.devcontainer/…`, a `.vscode/…`, a bare root file). This is
 *   the anti-dumping-ground guard: nativeFiles targets harness dirs only.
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
 * `readers` is the forward-compat hook for a later per-reader-tolerance policy
 * (design-05: "model readers, not just owners"). In v1 it is EMPTY for every
 * allowed path: the only cross-reads the registry models are the agent dirs, and
 * those are rejected outright (`cross-read-agent-dir`) before attribution, so no
 * surviving path has a reader.
 */
type NativeTargetAttribution =
  | { owner: AgentId; readers: AgentId[] }
  | { rejected: NativeTargetRejection }

/**
 * Each attributable native root (a harness dot-dir) → its owning AgentId, as a
 * PURE PROJECTION of the registry's `nativeFiles` surfaces (design-07's
 * adapter-owned-surface invariant, applied to the last surface family). Each
 * harness that owns a native root declares it explicitly as a
 * `kind: 'nativeFiles'` surface carrying `{ root, targetId }`; this scans
 * `AGENTS[].surfaces`, keeps that kind, and maps each to `{ dotDir, owner }`.
 *
 * This REPLACES the former derivation (leading dot-segment of each harness's
 * `customAgents.dir`/`skills.path`) and its hardcoded `.github` exception. The
 * attribution fact now lives ON the adapter, where every other surface fact
 * lives: a harness with a native root declares one, and Copilot — whose only
 * dot-nested surface is `.github/agents` (shared repo infra, never a native
 * home) — simply declares none. No heuristic, no exception.
 *
 * Each declared `root` is a distinct dot-dir, so iteration order does not affect
 * attribution (the registry-invariant test pins no-duplicate-root).
 */
function nativeRootOwners(): Array<{ dotDir: string; owner: AgentId }> {
  const rows: Array<{ dotDir: string; owner: AgentId }> = []

  for (const agent of AGENTS) {
    for (const surface of agent.surfaces) {
      if (surface.kind !== 'nativeFiles') continue
      rows.push({ dotDir: surface.root, owner: surface.targetId })
    }
  }

  return rows
}

/**
 * The custom-agent directories that at least one OTHER harness auto-reads,
 * derived from the registry: the union of every harness's `crossReadsSurfaceIds`,
 * each resolved to the owning surface's `dir`. Concretely `.claude/agents` and
 * `.codex/agents` (Cursor cross-reads both). A `to` inside one of these is
 * rejected in v1.
 *
 * This is a SAFETY denylist, so an unresolved cross-read id FAILS LOUD: a
 * misspelled or renamed `crossReadsSurfaceIds` reference throws (mirroring
 * scan-graph's `resolveSurfaceDir`) rather than silently dropping the exclusion
 * and letting a cross-read dir become attributable.
 *
 * RATIONALE (why exclude rather than admit): a native file is opaque bytes. The
 * registry can NAME the readers of a shared dir but cannot prove a Claude-native
 * `.claude/agents/Explore.md` (carrying `model`/`permissionMode` fields the
 * portable schema rejects) is valid for Cursor and Codex, which read the same
 * dir. The existing reader-aware check works only because custom agents are
 * PARSED; a verbatim copy is not. v1 excludes these; a later per-reader-tolerance
 * policy (a registry entry asserting "readers tolerate the owner's format") can
 * admit them without touching this shape.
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

function crossReadAgentDirs(): string[] {
  return crossReadAgentDirsFrom(
    customAgentsSurfaces().map(({ surface }) => surface),
  )
}

/**
 * Attributes a root-relative native destination path to its owning harness, or
 * rejects it. `.5` (validation/planning) calls this over each EXPANDED `to` to
 * enforce the design-05 allowlist (harness dirs only) and derive the owner a
 * future per-harness materialization gate reads.
 *
 * Evaluated in this order — FIRST match wins, and the order is load-bearing —
 * over the CANONICAL form of `to` (so path aliases cannot bypass a rejection):
 *  1. owned-entry: `to` is an entry-owned MCP config path. Checked FIRST so a
 *     path that is both a harness path and an owned-entry file (e.g.
 *     `.cursor/mcp.json`, under `.cursor` yet entry-owned) rejects as
 *     `owned-entry`, never attributes to the harness.
 *  2. cross-read-agent-dir: `to` is inside `.claude/agents` / `.codex/agents`.
 *     Checked before owner attribution so `.claude/agents/x.md` rejects rather
 *     than attributing to Claude.
 *  3. owner attribution: the harness whose native root dot-dir is a
 *     segment-boundary prefix of `to` owns it; `readers` is `[]` in v1 (see
 *     NativeTargetAttribution).
 *  4. not-a-harness-dir: no root matched — reject.
 *
 * `.5` validates containment (`to` stays inside the repo) and the reserved
 * agentplan-output set separately; this matcher assumes a contained,
 * root-relative `to`.
 */
function attributeNativeTarget(to: string): NativeTargetAttribution {
  const canonical = canonicalizeRootRelativePath(to)

  if (isOwnedEntrySurfacePath(canonical)) {
    return { rejected: 'owned-entry' }
  }

  for (const dir of crossReadAgentDirs()) {
    if (isUnderDir(canonical, dir)) {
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

export { attributeNativeTarget, crossReadAgentDirsFrom }
export type { NativeTargetAttribution, NativeTargetRejection }
