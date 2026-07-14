// The registry of settings-target files and the `attributeSettingsTarget`
// matcher (design-06, "Riding the harness adapters"). A settings entry declares
// `{ from, to, keys }`; its owning harness, splice format, and the keys it must
// NOT target are DERIVED from `to` against this registry, exactly as the
// nativeFiles surface derives a harness from a path against the agent registry
// (see native-target.ts). This module is DATA plus the pure matcher only — the
// per-key splice strategy (bead .3), the resolution fold (.4), and the planner
// (.5) consume what it returns; none live here.
//
// Settings targets are the SAME class of file the MCP owned-entry surfaces edit:
// a co-authored harness config the user also writes into. The difference is the
// container. An MCP surface owns entries under ONE key (`mcpServers.<name>`); a
// settings entry owns arbitrary top-level keys at the document ROOT. Three of the
// five targets (`.codex/config.toml`, `opencode.json`, `.gemini/settings.json`)
// are therefore BOTH an MCP owned-entry file and a settings target: the two
// surfaces cohabit one file and stay disjoint by key. That is exactly why the MCP
// block key is reserved here — sourced from the owned-entry MCP registry, never
// re-typed — so a settings entry can never claim the key the MCP surface owns.
//
// This registry is a DERIVATION, not a literal (design-07 `.4`). Every settings
// FACT — path, format, targetId, file-specific reserved extras — now lives on the
// harness ADAPTER as a `kind: 'settings'` surface in `AGENTS[].surfaces`
// (`src/agents/index.ts`). This module scans those surfaces by kind and projects
// them into the settings-target shape the consumers expect, sorted by `surfaceId`
// (a deterministic law, not declaration order), so the adapter is the single
// source of truth and adding a settings harness touches only its adapter.

import { settingsSurfaces } from '../agents/index.ts'
import type { AgentId } from '../agents/index.ts'
import { OWNED_ENTRY_MCP_TARGETS } from '../mcp/owned-entry-targets.ts'
import { canonicalizeRootRelativePath } from '../paths.ts'

/**
 * The splice format of a settings target file: JSON for every settings target
 * but codex, TOML for `.codex/config.toml`. The container is always the document
 * ROOT (no container key, unlike an MCP surface), so a settings surface records
 * only the format enum; bead .3 picks the JSON or TOML splicer from it.
 */
type SettingsFormat = 'json' | 'toml'

/**
 * One harness config file that can host owned settings keys.
 *
 * - `surfaceId` is the surface identity (equal to the owning agent id for every
 *   harness today) and is what `attributeSettingsTarget` returns.
 * - `targetId` is the AgentId whose `targets.<agentId>` entry gates this surface —
 *   the same coarse gate every surface honors (design-06 §"the gate"). Decoupled
 *   from `surfaceId` to mirror the MCP surface's `surfaceId`/`targetId` split.
 * - `artifactPath` is the co-authored config file, root-relative and already
 *   canonical. Cross-harness by construction — never a Claude assumption.
 * - `format` picks the splicer (bead .3).
 * - `reservedKeys` are the top-level keys a settings entry must NOT target: the
 *   MCP block key when this file is also an MCP owned-entry file (derived from
 *   `OWNED_ENTRY_MCP_TARGETS`, never re-typed) plus any file-specific extra the
 *   user must keep. `.4` enforces per-key rejection against this set; the matcher
 *   only resolves the file.
 */
type SettingsTarget = {
  surfaceId: string
  targetId: AgentId
  artifactPath: string
  format: SettingsFormat
  reservedKeys: string[]
}

/**
 * The result of attributing a settings `to` path, a discriminated union on the
 * presence of `rejected` so a caller must handle both arms. A known settings
 * target resolves to `{ surfaceId, format, reservedKeys }` — everything .3/.4/.5
 * need to splice, gate, and reject reserved keys — while any other `to` carries
 * `{ rejected: 'not-a-settings-file' }`. Whether a specific DECLARED key is
 * reserved is enforced at plan/validate time (.4) using `reservedKeys`; this
 * matcher resolves only the file.
 */
type SettingsTargetAttribution =
  | { surfaceId: string; format: SettingsFormat; reservedKeys: string[] }
  | { rejected: 'not-a-settings-file' }

/**
 * The MCP container key owned in each MCP owned-entry file, keyed by that file's
 * CANONICAL root-relative path. Built from the owned-entry MCP registry so the
 * settings registry reserves the SAME key the MCP surface owns, with no second
 * hardcoded copy of `mcp`/`mcpServers`/`mcp_servers`. The key is canonicalized
 * (mirroring owned-entry-paths.ts) so the by-path scan matches on canonical
 * identity, not a spelling accident. A settings target absent from this map
 * (`.claude/settings.json`, `.vscode/settings.json`) is not an MCP file and
 * reserves no MCP key.
 */
const MCP_CONTAINER_KEY_BY_CANONICAL_PATH = new Map(
  OWNED_ENTRY_MCP_TARGETS.map((surface) => [
    canonicalizeRootRelativePath(surface.artifactPath),
    surface.mcpContainerKey,
  ]),
)

/**
 * Assembles a settings file's reserved key set by the canonical by-path scan: the
 * MCP block key of any mcp surface whose canonical `artifactPath` equals this
 * file's (derived from the owned-entry MCP registry) unioned with the surface's
 * own file-specific `reservedExtras`. Both paths are canonicalized before the
 * lookup. A `Set` dedupes the rare case where an extra names the MCP key too.
 */
function reservedKeysFor(artifactPath: string, extras: string[]): string[] {
  const keys = new Set(extras)
  const mcpContainerKey = MCP_CONTAINER_KEY_BY_CANONICAL_PATH.get(
    canonicalizeRootRelativePath(artifactPath),
  )
  if (mcpContainerKey !== undefined) keys.add(mcpContainerKey)
  return [...keys]
}

/**
 * One row per harness config file that can host owned settings keys (design-06),
 * DERIVED from the adapter-owned `kind: 'settings'` surfaces (design-07 `.4`):
 * each registry surface is projected into this shape — its `targetId` carries
 * through, and `reservedKeys` is computed here by the canonical by-path scan over
 * the mcp surfaces (co-hosted MCP block key) unioned with the surface's
 * `reservedExtras`. Sorted by `surfaceId` (a deterministic law, not declaration
 * order); order is not observable in settings behavior (every consumer keys by
 * path or surface id). `.claude/settings.json` and `.vscode/settings.json` are
 * settings-only (their MCP servers, if any, live in the separate `.mcp.json` /
 * `.vscode/mcp.json`); `.codex/config.toml`, `opencode.json`, and
 * `.gemini/settings.json` are also MCP owned-entry files, so their MCP block key
 * is reserved from the MCP registry.
 */
const SETTINGS_TARGETS: SettingsTarget[] = settingsSurfaces()
  .map(
    ({ surface }): SettingsTarget => ({
      surfaceId: surface.surfaceId,
      targetId: surface.targetId,
      artifactPath: surface.artifactPath,
      format: surface.format,
      reservedKeys: reservedKeysFor(
        surface.artifactPath,
        surface.reservedExtras,
      ),
    }),
  )
  .sort((left, right) => left.surfaceId.localeCompare(right.surfaceId))

/**
 * Each settings target keyed by its canonical root-relative path. The matcher
 * compares the canonicalized `to` against this, so a path alias
 * (`./opencode.json`, `.gemini/./settings.json`) cannot slip past a target.
 */
const SETTINGS_TARGET_BY_PATH = new Map(
  SETTINGS_TARGETS.map((surface) => [
    canonicalizeRootRelativePath(surface.artifactPath),
    surface,
  ]),
)

/**
 * Each settings target keyed by its surface id. The planner and the clean/doctor
 * resolver both need the full surface row (its `targetId` gate, canonical
 * `artifactPath`, and `format`) from a surface id — the planner after attributing
 * a declared `to`, the resolver after slicing a `settings-entries:<surfaceId>`
 * lock record id — so both read the SAME row and cannot disagree about a surface's
 * gate, path, or format.
 */
const SETTINGS_TARGET_BY_ID = new Map(
  SETTINGS_TARGETS.map((surface) => [surface.surfaceId, surface]),
)

/**
 * Attributes a root-relative settings `to` path to its target surface, or rejects
 * it. `.5` (validation/planning) calls this over each declared `to` to resolve
 * the format the splicer needs, the reserved keys `.4` rejects against, and the
 * surface identity. Canonicalizes `to` first (shared with native-file
 * attribution, so both fold `.`/`//`/leading-`./`/trailing-`/` aliases
 * identically), then looks it up. `.5` validates repo containment and the gate
 * separately; this matcher assumes a contained, root-relative `to`.
 */
function attributeSettingsTarget(to: string): SettingsTargetAttribution {
  const canonical = canonicalizeRootRelativePath(to)
  const surface = SETTINGS_TARGET_BY_PATH.get(canonical)
  if (surface === undefined) return { rejected: 'not-a-settings-file' }
  return {
    surfaceId: surface.surfaceId,
    format: surface.format,
    reservedKeys: surface.reservedKeys,
  }
}

export { attributeSettingsTarget, SETTINGS_TARGET_BY_ID, SETTINGS_TARGETS }
export type { SettingsFormat, SettingsTarget, SettingsTargetAttribution }
