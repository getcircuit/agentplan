// The production MCP owned-entry strategy resolver. clean and doctor must decide
// how to parse and splice a user-owned native config file from the LOCK ALONE —
// the lock's owned-entry records are all they have (no surface config is in scope
// at clean/doctor time). This maps an MCP record to its format strategy by the
// record's ledger id (namespaced `mcp-entries:<surfaceId>`) and target path.
//
// It resolves ONLY MCP records; a settings record (`settings-entries:<id>`) or any
// other prefix returns `undefined` here and is resolved by its own surface's
// resolver. The combined default (`src/owned-entry-resolver.ts`) chains the two so
// clean/doctor resolve any owned-entry record.
//
// The strategy factories live in the shared OWNED_ENTRY_MCP_TARGETS registry, so
// the strategy clean/doctor read with is the exact one the planner wrote with.
//
// All three surfaces resolve here: opencode + Gemini (JSONC) and codex (TOML). An
// id/path that matches no registered surface resolves to `undefined` and every
// consumer fails closed on it — clean retains the lock, doctor reports it
// `strategy-unresolvable` — exactly as an unknown surface should degrade.

import type { OwnedEntryArtifact } from '../artifacts/ledger.ts'
import type { OwnedEntryFormatStrategy } from '../artifacts/owned-entry.ts'
import { OWNED_ENTRY_MCP_TARGET_BY_ID } from './owned-entry-targets.ts'
import { MCP_OWNED_ENTRIES_LEDGER_PREFIX } from './targets.ts'

/**
 * Resolves the format strategy for an owned-entry lock record, or `undefined`
 * when this build has no strategy for it (Codex/TOML, or an unrecognized
 * id/path). Derives the surface id from the record's `mcp-entries:` ledger id
 * and requires the record's path to match the registered surface's path, so the
 * strategy chosen is always the one that authored the file — never inferred from
 * a path a stale or tampered lock could point elsewhere.
 *
 * The combined default resolver (`src/owned-entry-resolver.ts`) chains this with
 * the settings resolver, so a caller injecting the combined default resolves both
 * kinds; this function alone resolves only MCP records.
 */
function resolveMcpOwnedEntryStrategy(
  record: OwnedEntryArtifact,
): OwnedEntryFormatStrategy | undefined {
  if (!record.id.startsWith(MCP_OWNED_ENTRIES_LEDGER_PREFIX)) return undefined
  const surfaceId = record.id.slice(MCP_OWNED_ENTRIES_LEDGER_PREFIX.length)
  const surface = OWNED_ENTRY_MCP_TARGET_BY_ID.get(surfaceId)
  if (!surface || surface.artifactPath !== record.path) return undefined
  return surface.createStrategy()
}

export { resolveMcpOwnedEntryStrategy }
