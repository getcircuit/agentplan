// Derives settings targets from adapter surfaces. When MCP and settings share a
// file, the MCP container key is reserved by matching the two declared paths;
// settings own only disjoint root keys.

import { settingsSurfaces } from '../agents/index.ts'
import type { HarnessId } from '../agents/contract.ts'
import { OWNED_ENTRY_MCP_TARGETS } from '../mcp/owned-entry-targets.ts'
import { canonicalizeRootRelativePath } from '../paths.ts'

/** The splice format for root-level settings keys. */
type SettingsFormat = 'json' | 'toml'

/** Consumer shape for one adapter-declared settings surface. */
type SettingsTarget = {
  surfaceId: string
  targetId: HarnessId
  artifactPath: string
  format: SettingsFormat
  reservedKeys: string[]
}

/** Attribution succeeds with splice facts or rejects an unknown settings file. */
type SettingsTargetAttribution =
  | { surfaceId: string; format: SettingsFormat; reservedKeys: string[] }
  | { rejected: 'not-a-settings-file' }

/** MCP container keys by canonical co-hosted file path. */
const MCP_CONTAINER_KEY_BY_CANONICAL_PATH = new Map(
  OWNED_ENTRY_MCP_TARGETS.map((surface) => [
    canonicalizeRootRelativePath(surface.artifactPath),
    surface.mcpContainerKey,
  ]),
)

/** Reserves the co-hosted MCP container, if present. */
function reservedKeysFor(artifactPath: string): string[] {
  const mcpContainerKey = MCP_CONTAINER_KEY_BY_CANONICAL_PATH.get(
    canonicalizeRootRelativePath(artifactPath),
  )
  return mcpContainerKey === undefined ? [] : [mcpContainerKey]
}

/** Deterministic projection of every adapter-owned settings surface. */
const SETTINGS_TARGETS: SettingsTarget[] = settingsSurfaces()
  .map(
    ({ harness, surface }): SettingsTarget => ({
      surfaceId: surface.surfaceId,
      targetId: harness.id,
      artifactPath: surface.artifactPath,
      format: surface.format,
      reservedKeys: reservedKeysFor(surface.artifactPath),
    }),
  )
  .sort((left, right) => left.surfaceId.localeCompare(right.surfaceId))

/** Canonical paths prevent aliases from bypassing target matching. */
const SETTINGS_TARGET_BY_PATH = new Map(
  SETTINGS_TARGETS.map((surface) => [
    canonicalizeRootRelativePath(surface.artifactPath),
    surface,
  ]),
)

/** Shared planner and resolver lookup by stable surface identity. */
const SETTINGS_TARGET_BY_ID = new Map(
  SETTINGS_TARGETS.map((surface) => [surface.surfaceId, surface]),
)

/** Attributes a contained root-relative `to` after canonicalizing path aliases. */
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
