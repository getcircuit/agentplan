// MCP lock-ledger identity and previous-ownership readers.
//
// Every MCP surface owns per-server entries inside a user-owned native config
// file now (design-04): the owned-entry planner materializes them and records
// `mcp-entries:<id>` ledger entries. This module carries the two ledger-id
// namespaces plus the readers that recover a lock's *whole-file* MCP ownership,
// which survives only to clean up after retired whole-file surfaces and to feed
// the owned-entry migration.

import {
  isContainedRelativePath,
  parseOwnedArtifacts,
} from '../artifacts/ledger.ts'
import type { ArtifactLedgerRecord } from '../artifacts/ledger.ts'
import { isRecord } from '../validation.ts'
import { OWNED_ENTRY_MCP_TARGET_IDS } from './owned-entry-targets.ts'

/** Lock ledger ids for whole-file MCP surfaces are namespaced with this prefix. */
const MCP_LEDGER_PREFIX = 'mcp:'

/**
 * Lock ledger ids for owned-entry MCP surfaces (per-server ownership inside a
 * user-owned native config file) are namespaced with this prefix.
 *
 * It is disjoint from `MCP_LEDGER_PREFIX` by construction: an id starting with
 * `mcp-entries:` cannot also start with `mcp:` (the fourth character is `-`, not
 * `:`) and vice versa. That disjointness is the mixed-rollout guarantee from
 * design-04 — while an old lock still carries whole-file `mcp:<id>` records and
 * new runs write per-entry `mcp-entries:<id>` records into the same lock, the
 * ownership reader can never double-count a surface across the two shapes.
 */
const MCP_OWNED_ENTRIES_LEDGER_PREFIX = 'mcp-entries:'

/** The ledger id a whole-file MCP surface owned its artifact under in the unified ledger. */
function mcpLedgerId(surfaceId: string): string {
  return `${MCP_LEDGER_PREFIX}${surfaceId}`
}

/**
 * The ledger id an owned-entry MCP surface records its per-server ownership
 * under. Disjoint from `mcpLedgerId` by the prefix construction above, so a
 * whole-file `mcp:<id>` record and a per-entry `mcp-entries:<id>` record for the
 * same surface never alias during a mixed rollout (design-04).
 */
function mcpOwnedEntriesLedgerId(surfaceId: string): string {
  return `${MCP_OWNED_ENTRIES_LEDGER_PREFIX}${surfaceId}`
}

/**
 * Reads the whole-file MCP previous-ownership records from a parsed lock,
 * unioning the unified ledger with the legacy `mcp.targets[]` section.
 *
 * No MCP surface owns a whole file any longer, so every record this returns is a
 * RETIRED whole-file claim: generate schedules it for a lock-owned removal so the
 * old file is not orphaned. A record for a surface that has since become
 * owned-entry (opencode, Gemini, codex, ...) is excluded here — the owned-entry
 * migration guard owns those, leaving the file untouched.
 *
 * The unified ledger (`artifacts[]` entries whose id starts with `mcp:`) is the
 * authoritative source; a surface recorded only in the legacy section is filled
 * in so an old lock is never orphaned. Every record carries a content hash: that
 * is the proof the removal is gated on, and `parseOwnedArtifacts` already drops
 * file entries without one.
 */
function readUnifiedMcpOwnership(lock: unknown): ArtifactLedgerRecord[] {
  const bySurface = new Map<string, ArtifactLedgerRecord>()

  // Unified ledger first: parse structurally (the shared parser drops paths
  // that escape the root and entries missing their proof), then keep only the
  // MCP-namespaced file entries, deriving the surface id from the ledger id.
  const unified = isRecord(lock) ? parseOwnedArtifacts(lock.artifacts) : []

  for (const entry of unified) {
    if (entry.kind !== 'file') continue
    if (!entry.id.startsWith(MCP_LEDGER_PREFIX)) continue
    const surfaceId = entry.id.slice(MCP_LEDGER_PREFIX.length)
    // A stale whole-file record for a surface that now owns entries (opencode,
    // Gemini, ...) must NOT flow into the whole-file ownership set: it would be
    // scheduled as a removal that deletes the user's file. The owned-entry
    // migration guard owns those records instead — it leaves the file untouched
    // and tells the user to migrate.
    if (OWNED_ENTRY_MCP_TARGET_IDS.has(surfaceId)) continue

    bySurface.set(surfaceId, {
      targetId: surfaceId,
      artifactPath: entry.path,
      contentHash: entry.contentHash,
    })
  }

  // Legacy fill-missing: add any surface present only in `mcp.targets[]`, with
  // the same owned-entry exclusion so a legacy whole-file record for one of
  // those surfaces is not resurrected as a removable whole-file orphan.
  for (const record of readLegacyMcpTargets(lock)) {
    if (bySurface.has(record.targetId)) continue
    if (OWNED_ENTRY_MCP_TARGET_IDS.has(record.targetId)) continue
    bySurface.set(record.targetId, record)
  }

  return [...bySurface.values()]
}

/**
 * Parses the legacy `mcp.targets[]` lock section into ownership records. Only
 * entries with a string targetId, a contained relative path, and a content hash
 * carry ownership; hashless entries are reporting residue with no authority.
 * The migration into the unified ledger reads through here.
 */
function readLegacyMcpTargets(lock: unknown): ArtifactLedgerRecord[] {
  if (
    !isRecord(lock) ||
    !isRecord(lock.mcp) ||
    !Array.isArray(lock.mcp.targets)
  ) {
    return []
  }

  const records: ArtifactLedgerRecord[] = []

  for (const target of lock.mcp.targets) {
    if (!isRecord(target)) continue
    if (typeof target.targetId !== 'string') continue
    if (typeof target.artifactPath !== 'string') continue
    // The lock arrives from disk and can carry any path (e.g. via a pulled
    // branch); the materializer joins and unlinks these, so refuse paths that
    // resolve outside the workspace root.
    if (!isContainedRelativePath(target.artifactPath)) continue
    if (typeof target.contentHash !== 'string') continue
    records.push({
      targetId: target.targetId,
      artifactPath: target.artifactPath,
      contentHash: target.contentHash,
    })
  }

  return records
}

export {
  MCP_OWNED_ENTRIES_LEDGER_PREFIX,
  mcpLedgerId,
  mcpOwnedEntriesLedgerId,
  readLegacyMcpTargets,
  readUnifiedMcpOwnership,
}
