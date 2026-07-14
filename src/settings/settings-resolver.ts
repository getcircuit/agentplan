// The production settings owned-entry strategy resolver (design-06, bead .5). Like
// the MCP resolver, clean and doctor must decide how to parse and splice a
// settings target from the LOCK ALONE — no surface config is in scope at
// clean/doctor time. This maps a `settings-entries:<surfaceId>` record to its ROOT
// strategy by the record's ledger id and path, using the shared settings registry
// and strategy factory, so the strategy clean/doctor read with is the exact one
// the planner wrote with.
//
// A record whose id/path matches no registered settings surface resolves to
// `undefined`; every consumer fails closed on it — clean retains the lock, doctor
// reports it `strategy-unresolvable` — exactly as an unknown surface should
// degrade.

import type {
  OwnedArrayArtifact,
  OwnedEntryArtifact,
} from '../artifacts/ledger.ts'
import type { OwnedEntryFormatStrategy } from '../artifacts/owned-entry.ts'
import type { SettingsMergeOperation } from './settings-merge.ts'
import {
  createSettingsStrategy,
  SETTINGS_ARRAY_LEDGER_PREFIX,
  SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX,
} from './settings-owned-entry.ts'
import { SETTINGS_TARGET_BY_ID } from './settings-targets.ts'

/**
 * Resolves the format strategy for a settings owned-entry lock record, or
 * `undefined` when this record is not a settings record or names no registered
 * surface. Derives the surface id from the record's `settings-entries:` ledger id
 * and requires the record's path to match the registered surface's path, so the
 * strategy chosen is always the one that authored the file — never inferred from a
 * path a stale or tampered lock could point elsewhere.
 */
function resolveSettingsOwnedEntryStrategy(
  record: OwnedEntryArtifact,
): OwnedEntryFormatStrategy | undefined {
  if (!record.id.startsWith(SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX)) {
    return undefined
  }
  const surfaceId = record.id.slice(SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX.length)
  const surface = SETTINGS_TARGET_BY_ID.get(surfaceId)
  if (!surface || surface.artifactPath !== record.path) return undefined
  return createSettingsStrategy(surface.format)
}

/**
 * Builds the array-element STRIP operation `clean` runs against one
 * `settings-array:<surfaceId>` record (design-08), or `undefined` when the record
 * names no registered surface (an unknown/tampered id or path). The operation has
 * an EMPTY `desired`, so the merge reconciles every owned array leaf against
 * nothing — splicing agentplan's owned elements out while preserving the user's
 * elements and never deleting the file — and `previousArrays` is the record's own
 * proof map. Same id-and-path guard as the whole-value resolver: the strategy is
 * always the one that authored the file, never inferred from a path a stale or
 * tampered lock could point elsewhere.
 */
function resolveSettingsArrayCleanOperation(
  record: OwnedArrayArtifact,
): SettingsMergeOperation | undefined {
  if (!record.id.startsWith(SETTINGS_ARRAY_LEDGER_PREFIX)) return undefined
  const surfaceId = record.id.slice(SETTINGS_ARRAY_LEDGER_PREFIX.length)
  const surface = SETTINGS_TARGET_BY_ID.get(surfaceId)
  if (!surface || surface.artifactPath !== record.path) return undefined
  return {
    ledgerId: record.id,
    surfaceId,
    rootRelativePath: record.path,
    strategy: createSettingsStrategy(surface.format),
    desired: [],
    previousArrays: record.paths,
  }
}

export { resolveSettingsArrayCleanOperation, resolveSettingsOwnedEntryStrategy }
