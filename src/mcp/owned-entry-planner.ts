// The owned-entry MCP planner (design-04, increment 2). For each surface that
// owns individual server entries inside a user-owned native config file
// (opencode, Gemini), it builds ONE grouped OwnedEntryOperation:
//
// - one upsert per DESIRED server (its canonical value is the surface's
//   per-server mapper output — byte-identical to the whole-file renderer);
// - one removal per PREVIOUSLY-CLAIMED entry (a name in the surface's prior
//   `mcp-entries:<id>` ledger record) that is no longer desired.
//
// These surfaces emit NO whole-file writes or removals for their path (they were
// dropped from MCP_TARGETS), so the owned-entry operation is the only thing that
// touches the file, and the executor splices managed entries in place while
// leaving the user's file otherwise intact.
//
// The lock the planner reads has already been through the pre-plan migration
// (owned-entry-migration.ts), so a surface upgrading from whole-file ownership
// arrives here with per-entry records in `previousHashes` — the planner never sees
// a raw whole-file claim and needs no guard.

import { parseOwnedArtifacts } from '../artifacts/ledger.ts'
import type { OwnedEntryHashes } from '../artifacts/ledger.ts'
import type {
  OwnedEntryDesire,
  OwnedEntryOperation,
} from '../artifacts/owned-entry.ts'
import { resolveAgentGate } from '../gate.ts'
import type { TargetPreference } from '../gate.ts'
import { isRecord } from '../validation.ts'
import type { AgentId } from '../agents/index.ts'
import { OWNED_ENTRY_MCP_TARGETS } from './owned-entry-targets.ts'
import type { OwnedEntryMcpTarget } from './owned-entry-targets.ts'
import {
  MCP_OWNED_ENTRIES_LEDGER_PREFIX,
  mcpOwnedEntriesLedgerId,
} from './targets.ts'
import type { McpConfig } from './validator.ts'

type OwnedEntryMcpPlan = {
  /**
   * One grouped operation per active owned-entry surface. A surface with nothing
   * to do (no desired servers and no prior record) contributes none, so an empty
   * array is a valid, no-write plan.
   */
  operations: OwnedEntryOperation[]
}

type OwnedEntryMcpPlanInput = {
  mcp: McpConfig
  targets: Record<string, TargetPreference>
  detectedTargets: Set<AgentId>
  /**
   * The parsed lock document, or null when absent / schema-gated. Already migrated
   * (owned-entry-migration.ts), so each surface's prior per-entry hashes are read
   * here for removal derivation and touch-time proofs.
   */
  lock: unknown
  /**
   * The surfaces to plan over. Defaults to the registered owned-entry MCP
   * surfaces, so production behavior is unchanged. A test injects a synthetic
   * surface (e.g. `surfaceId !== targetId`) to prove the gate keys on `targetId`,
   * not `surfaceId`.
   */
  surfaces?: readonly OwnedEntryMcpTarget[]
}

/**
 * The desired managed entries for one owned-entry surface, in sorted order: an
 * upsert for every server the surface's mapper produces a value for, skipping
 * the ones it omits (a disabled server on a harness that cannot persist
 * disablement). Sorted by server name so the operation, and any lock record
 * built from it, is deterministic and diff-clean.
 */
function desiredUpserts(
  surface: (typeof OWNED_ENTRY_MCP_TARGETS)[number],
  mcp: McpConfig,
): Array<{ name: string; value: unknown }> {
  const upserts: Array<{ name: string; value: unknown }> = []
  const { mapServer } = surface
  // Only generic (JSONC) surfaces reach the generic planner; codex has no
  // per-server mapper and plans through its own path.
  if (!mapServer) return upserts

  for (const name of Object.keys(mcp.servers).sort()) {
    const value = mapServer(mcp.servers[name])
    // undefined means "omit": the surface does not persist this server (e.g. a
    // disabled server on Gemini). It is neither upserted nor, unless previously
    // claimed, otherwise touched.
    if (value === undefined) continue
    upserts.push({ name, value })
  }

  return upserts
}

/**
 * The per-entry hashes the surface claimed in the prior lock, or an empty map
 * when it has no prior owned-entry record. Read structurally through the shared
 * ledger parser (which drops escaping paths and proofless records), then matched
 * to this surface by its `mcp-entries:<surfaceId>` id and its artifact path — so
 * a record whose path was tampered to point elsewhere does not resolve here.
 */
function previousEntryHashes(
  surfaceId: string,
  artifactPath: string,
  lock: unknown,
): OwnedEntryHashes {
  const artifacts = isRecord(lock) ? parseOwnedArtifacts(lock.artifacts) : []
  const wantedId = `${MCP_OWNED_ENTRIES_LEDGER_PREFIX}${surfaceId}`

  for (const record of artifacts) {
    if (record.kind !== 'owned-entries') continue
    if (record.id !== wantedId) continue
    if (record.path !== artifactPath) continue
    return record.entries
  }

  return {}
}

/**
 * Builds the owned-entry operations for every owned-entry MCP surface, applying
 * the lifecycle rules from design-04's "decouple file-existence from
 * has-servers" ADR:
 *
 * - Surface gated DISABLED (explicit `targets.<id> = "disabled"`, or the default
 *   for an undetected agent): remove every previously-claimed entry, upsert
 *   none. The file stays; only the surface's own entries leave. (This is the
 *   owned-entry analogue of "a disabled target removes its artifact" — but never
 *   the file.) The SETTINGS planner now MATCHES this exactly (`settings-plan.ts`):
 *   a disabled settings target removes every previously-owned key too, so the
 *   disable lifecycle is uniform across every surface (design-06 §"the gate";
 *   design-07's abstraction-evaluation byproduct, resolved).
 * - Surface ENABLED with desired servers: upsert each, remove any previously
 *   claimed entry no longer desired.
 * - Surface ENABLED with zero desired servers but a prior record: removals only
 *   (entries leave, file stays).
 * - Surface ENABLED with zero desired servers and no prior record: NO operation
 *   at all — nothing to write, and no file is born for nothing.
 */
function buildOwnedEntryMcpPlan(
  input: OwnedEntryMcpPlanInput,
): OwnedEntryMcpPlan {
  const { mcp, targets, detectedTargets, lock } = input
  const surfaces = input.surfaces ?? OWNED_ENTRY_MCP_TARGETS
  const operations: OwnedEntryOperation[] = []

  for (const surface of surfaces) {
    // The generic planner handles only surfaces with a per-server mapper
    // (opencode, Gemini). Codex plans through its own mapMcpToCodexEntries path.
    if (!surface.mapServer) continue
    const { surfaceId, targetId, artifactPath } = surface

    const previousHashes = previousEntryHashes(surfaceId, artifactPath, lock)
    // Gate on `targetId` (the `targets.<agentId>` key), NEVER on `surfaceId`.
    // The lock record is keyed by `surfaceId`; the gate is keyed by the owning
    // agent. They coincide for every harness today but are deliberately
    // decoupled so one agent can own several surfaces.
    const gate = resolveAgentGate(
      targetId,
      targets,
      detectedTargets.has(targetId),
    )

    // A disabled surface upserts nothing; an enabled one upserts every desired
    // server. Either way, every previously-claimed entry NOT in the upsert set
    // becomes a removal.
    const upserts = gate.value === 'enabled' ? desiredUpserts(surface, mcp) : []
    const upsertNames = new Set(upserts.map((entry) => entry.name))

    const removals = Object.keys(previousHashes)
      .filter((name) => !upsertNames.has(name))
      .sort()

    // Nothing desired and nothing previously claimed: emit no operation, so no
    // empty file is born and no no-op write churns mtime.
    if (upserts.length === 0 && removals.length === 0) continue

    const desiredEntries: OwnedEntryDesire[] = [
      ...upserts.map((entry) => ({
        name: entry.name,
        removed: false as const,
        value: entry.value,
      })),
      ...removals.map((name) => ({ name, removed: true as const })),
    ]

    operations.push({
      ledgerId: mcpOwnedEntriesLedgerId(surfaceId),
      rootRelativePath: artifactPath,
      desiredEntries,
      previousHashes,
      strategy: surface.createStrategy(),
    })
  }

  return { operations }
}

/**
 * One owned-entry surface's target projection for list/report views: whether
 * its gate is enabled, and which declared servers it emits as managed entries
 * versus omits (a disabled server on a harness that cannot persist
 * disablement). Pure config projection — no lock, no filesystem — so list can
 * show opencode/Gemini as desired/materialized targets even though they no
 * longer appear in the whole-file MCP plan.
 */
type OwnedEntryTargetProjection = {
  surfaceId: string
  targetId: string
  artifactPath: string
  enabled: boolean
  emittedServers: string[]
  omittedServers: string[]
}

/** Projects every owned-entry MCP surface for the list/report views. */
function projectOwnedEntryMcpTargets(
  mcp: McpConfig,
  enabledTargets: Set<AgentId>,
): OwnedEntryTargetProjection[] {
  return OWNED_ENTRY_MCP_TARGETS.map((surface) => {
    const emittedServers: string[] = []
    const omittedServers: string[] = []

    const { mapServer } = surface
    for (const name of Object.keys(mcp.servers).sort()) {
      // A surface without a per-server mapper (codex) persists every server as a
      // table and omits none. A surface with one (opencode/Gemini) omits the
      // servers its mapper drops (a disabled server on Gemini).
      if (mapServer && mapServer(mcp.servers[name]) === undefined) {
        omittedServers.push(name)
      } else {
        emittedServers.push(name)
      }
    }

    return {
      surfaceId: surface.surfaceId,
      // Report (and gate `enabled`) on the surface's own `targetId`, not its
      // `surfaceId`. list keys its target rows by this, so a decoupled surface
      // is labelled and enabled by its owning agent.
      targetId: surface.targetId,
      artifactPath: surface.artifactPath,
      enabled: enabledTargets.has(surface.targetId),
      emittedServers,
      omittedServers,
    }
  })
}

export { buildOwnedEntryMcpPlan, projectOwnedEntryMcpTargets }
export type {
  OwnedEntryMcpPlan,
  OwnedEntryMcpPlanInput,
  OwnedEntryTargetProjection,
}
