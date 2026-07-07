// Wires the Codex MCP surface to the owned-entry executor (design-04). Instead of
// generating `.codex/config.toml` whole, agentplan owns only the
// `[mcp_servers.<name>]` tables it wrote; the user owns the file. This module
// turns the canonical MCP config plus the previous lock into ONE grouped
// owned-entry operation for `.codex/config.toml`:
//
//   - upserts: one per enabled/disabled server the canonical config declares,
//     valued by the SAME per-server shape the whole-file Codex mapper produces
//     (mapMcpToCodexEntries), so a spliced entry is byte-shaped like a generated
//     one and round-trips through the TOML strategy.
//   - removals: server names the lock's `mcp-entries:codex` record still claims
//     that the canonical config no longer declares — explicit splice-outs so a
//     removed server's table leaves the file.
//
// The lock this reads has already been through the pre-plan migration
// (owned-entry-migration.ts): a codex config upgrading from whole-file ownership
// arrives with a `mcp-entries:codex` record, so the removal derivation sees its
// previously-managed servers and no guard is needed.

import { parseOwnedArtifacts } from '../../artifacts/ledger.ts'
import type { OwnedEntryArtifact } from '../../artifacts/ledger.ts'
import type {
  OwnedEntryDesire,
  OwnedEntryOperation,
} from '../../artifacts/owned-entry.ts'
import { createTomlOwnedEntryStrategy } from '../../artifacts/toml-strategy.ts'
import { mcpOwnedEntriesLedgerId } from '../../mcp/targets.ts'
import type { McpConfig } from '../../mcp/validator.ts'
import { isRecord } from '../../validation.ts'
import { mapMcpToCodexEntries } from './index.ts'

/** The Codex MCP surface id and its user-owned config path (design-04). */
const CODEX_SURFACE_ID = 'codex'
const CODEX_CONFIG_PATH = '.codex/config.toml'

/**
 * The result of planning the Codex owned-entry surface for one generate run:
 *
 * - `operation`: the grouped owned-entry operation to attach to the MCP surface
 *   plan, or `null` when there is nothing to do (no servers AND no prior claim).
 */
type CodexOwnedEntryPlan = {
  operation: OwnedEntryOperation | null
}

/**
 * Extracts the previous per-entry proof map for `.codex/config.toml` from the
 * lock: the `mcp-entries:codex` owned-entry record's entry hashes, or `{}` when
 * absent. Routed through `parseOwnedArtifacts` so the same path-containment and
 * proof-shape guards apply here as everywhere the lock is read.
 */
function readPreviousCodexEntryHashes(lock: unknown): Record<string, string> {
  const artifacts = isRecord(lock) ? parseOwnedArtifacts(lock.artifacts) : []
  const ledgerId = mcpOwnedEntriesLedgerId(CODEX_SURFACE_ID)
  const record = artifacts.find(
    (entry): entry is OwnedEntryArtifact =>
      entry.kind === 'owned-entries' &&
      entry.id === ledgerId &&
      entry.path === CODEX_CONFIG_PATH,
  )
  return record ? { ...record.entries } : {}
}

/**
 * Builds the desired owned-entry set for Codex from the canonical MCP config and
 * the previous entry hashes: an upsert per declared server (valued by the Codex
 * mapper's per-server shape), plus a removal per previously-claimed server the
 * config no longer declares.
 */
function buildDesiredEntries(
  mcp: McpConfig,
  previousHashes: Record<string, string>,
  enabled: boolean,
): OwnedEntryDesire[] {
  const desired: OwnedEntryDesire[] = []
  const declared = new Set<string>()

  // A DISABLED surface upserts nothing (mirroring the generic opencode/Gemini
  // planner): every previously-claimed entry becomes a removal, so its
  // `[mcp_servers.*]` table is spliced out of the file rather than left as
  // orphaned residue while the lock drops the record.
  if (enabled) {
    for (const [name, value] of Object.entries(mapMcpToCodexEntries(mcp))) {
      declared.add(name)
      desired.push({ name, removed: false, value })
    }
  }

  // A server the lock still claims but is no longer desired (config dropped it,
  // or the surface is disabled): remove its table.
  for (const name of Object.keys(previousHashes)) {
    if (!declared.has(name)) {
      desired.push({ name, removed: true })
    }
  }

  return desired
}

/**
 * Plans the Codex owned-entry surface for one generate run. Returns the grouped
 * operation to attach to the MCP surface plan, or a null operation when there is
 * nothing to do (no servers AND no prior claim). The lock is already migrated, so
 * a config upgrading from whole-file ownership carries its `mcp-entries:codex`
 * record here and the removal derivation splices out servers the config dropped.
 *
 * `enabled` is the codex target gate. When disabled the surface upserts nothing
 * and emits removals for every previously-claimed entry, so a disabled codex
 * splices its managed tables OUT of the file (never leaves them orphaned). The
 * caller must append this operation even when disabled, so those removals execute.
 */
function planCodexOwnedEntrySurface(
  mcp: McpConfig,
  lock: unknown,
  enabled: boolean,
): CodexOwnedEntryPlan {
  const previousHashes = readPreviousCodexEntryHashes(lock)
  const desiredEntries = buildDesiredEntries(mcp, previousHashes, enabled)

  if (desiredEntries.length === 0) {
    return { operation: null }
  }

  return {
    operation: {
      ledgerId: mcpOwnedEntriesLedgerId(CODEX_SURFACE_ID),
      rootRelativePath: CODEX_CONFIG_PATH,
      desiredEntries,
      previousHashes,
      strategy: createTomlOwnedEntryStrategy(),
    },
  }
}

export {
  CODEX_CONFIG_PATH,
  CODEX_SURFACE_ID,
  planCodexOwnedEntrySurface,
  readPreviousCodexEntryHashes,
}
export type { CodexOwnedEntryPlan }
