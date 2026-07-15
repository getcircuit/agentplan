// The registry of MCP surfaces that own individual server entries inside a
// user-owned native config file, rather than owning the whole file (design-04).
// Two consumers read it:
//
// - the owned-entry PLANNER (generate) builds one grouped operation per surface,
//   upserting each desired server with the surface's per-server value mapper and
//   removing every previously-claimed entry that fell out of the config;
// - the owned-entry RESOLVER (clean/doctor) maps a lock record back to its format
//   strategy from the record's ledger id and path alone, no surface config in
//   scope.
//
// Keeping both off one registry means the strategy the planner writes with and the
// strategy clean/doctor read with can never diverge: same container key, same
// birth scaffolding, same canonicalization law.
//
// This registry is a derivation, not a second declaration (design-07 `.3`/`.11`).
// Each adapter owns its location, mapper, and optional env-reference rule. This
// module projects those facts into the planner/resolver shape and derives both
// the splice strategy and reserved container key from the same location.

import { mcpSurfaces } from '../agents/index.ts'
import type {
  AgentId,
  ConfigDoctorHook,
  McpEntryLocation,
  McpSecretReference,
  OwnedEntryServerMapper,
} from '../agents/contract.ts'
import { createJsoncOwnedEntryStrategy } from '../artifacts/jsonc-strategy.ts'
import { createTomlOwnedEntryStrategy } from '../artifacts/toml-strategy.ts'
import type { OwnedEntryFormatStrategy } from '../artifacts/owned-entry.ts'

/**
 * Builds the owned-entry splice strategy for an MCP entry location. The ONE
 * generic construction shared across every harness: the format selects the JSONC
 * or TOML factory, while the declared location carries format-specific options.
 */
function buildMcpStrategy(loc: McpEntryLocation): OwnedEntryFormatStrategy {
  return loc.format === 'toml'
    ? createTomlOwnedEntryStrategy({
        containerPath: loc.containerPath,
        fieldOrder: loc.fieldOrder,
      })
    : createJsoncOwnedEntryStrategy({
        containerPath: loc.containerPath,
        ...(loc.birth ? { birth: loc.birth } : {}),
      })
}

/**
 * One MCP surface whose ownership is per server entry inside a user-owned file.
 * `surfaceId` and `artifactPath` key the lock record (`mcp-entries:<surfaceId>`
 * at `artifactPath`); `createStrategy` parses and splices that file.
 *
 * This is the PROJECTION shape derived from each adapter's `McpSurface`: the
 * surface's `entryLocation` yields both `mcpContainerKey` (its first
 * `containerPath` segment, the accessor the settings-target registry reads) and
 * `createStrategy` (built from the same location via `buildMcpStrategy`), and
 * `mapServer`/`secretReference` are carried through from the adapter.
 *
 * `mapServer` drives the shared planner for every surface. `secretReference`
 * drives the generic secrets gate when the harness substitutes string values.
 *
 * `mapServer` produces each managed entry's canonical value; `secretReference`
 * carries THIS harness's documented substitution syntax and remediation
 * example. The gate must not accept another harness's syntax because the other
 * harness reads it as a literal. The scanner needs the pattern itself, not just
 * a boolean predicate:
 * a mixed value ("Bearer sk-literal ${TOKEN}") must have its references
 * STRIPPED so the residual literal is still judged, or the literal would ride
 * a reference through the gate.
 */
type OwnedEntryMcpTarget = {
  surfaceId: string
  /**
   * The agent id whose `targets.<agentId>` entry gates this surface. Decoupled
   * from `surfaceId` (which keys the lock record) so one agent can own several
   * MCP surfaces; equals `surfaceId` for every harness today. The planner gates
   * on THIS, never on `surfaceId`, so a surface whose identity differs from its
   * gate is still controlled by the right `targets` key.
   */
  targetId: AgentId
  artifactPath: string
  /**
   * The top-level key this surface owns its MCP server entries under. Derived
   * from the same adapter location used to build `createStrategy`, so the
   * settings reservation and splicer cannot drift.
   */
  mcpContainerKey: string
  createStrategy: () => OwnedEntryFormatStrategy
  mapServer: OwnedEntryServerMapper
  secretReference?: McpSecretReference
  doctor?: ConfigDoctorHook
}

/**
 * Projects one adapter `McpSurface` into the owned-entry surface shape. The
 * surface's `entryLocation` is the single source both derived fields read: the
 * container key is its first `containerPath` segment (exposed as
 * `mcpContainerKey`), and `createStrategy` builds the splice strategy from the
 * SAME location via {@link buildMcpStrategy}. `mapServer` and `secretReference`
 * carry through from the adapter.
 */
const OWNED_ENTRY_MCP_TARGETS: OwnedEntryMcpTarget[] = mcpSurfaces()
  .map(({ agent, surface }): OwnedEntryMcpTarget => {
    // Every MCP container is a single top-level key today, so the container key
    // is the first — and only — path segment. A future nested container would need a different
    // reserved-key derivation, so assert the single-segment shape rather than
    // silently taking the head of a longer path.
    if (surface.entryLocation.containerPath.length !== 1) {
      throw new Error(
        `mcp surface '${surface.surfaceId}' has a ${surface.entryLocation.containerPath.length}-segment containerPath; the reserved-key derivation assumes a single top-level container key.`,
      )
    }
    const projected: OwnedEntryMcpTarget = {
      surfaceId: surface.surfaceId,
      targetId: agent.id,
      artifactPath: surface.artifactPath,
      mcpContainerKey: surface.entryLocation.containerPath[0],
      createStrategy: () => buildMcpStrategy(surface.entryLocation),
      mapServer: surface.mapServer,
    }
    if (surface.secretReference) {
      projected.secretReference = surface.secretReference
    }
    if (surface.doctor) projected.doctor = surface.doctor
    return projected
  })
  // Sorted by `surfaceId` — a deterministic law, not declaration position. A
  // scan-by-kind cannot reproduce the old hand-written order, and reordering
  // AGENTS is forbidden (it drives target ids), so order becomes a stable rule.
  // This changes list/report row order and the lock's artifacts-array order only;
  // no generated config-file byte depends on it (each surface writes its own file,
  // and entries within a file are sorted by server name). (design-07 `.3`)
  .sort((left, right) => left.surfaceId.localeCompare(right.surfaceId))

const OWNED_ENTRY_MCP_TARGET_BY_ID = new Map(
  OWNED_ENTRY_MCP_TARGETS.map((surface) => [surface.surfaceId, surface]),
)

/** The set of surface ids that own MCP entries rather than the whole file. */
const OWNED_ENTRY_MCP_TARGET_IDS = new Set(
  OWNED_ENTRY_MCP_TARGETS.map((surface) => surface.surfaceId),
)

// The never-whole-file-delete path denylist that once lived here (MCP paths
// only) is now the SHARED union of MCP surface paths AND settings surface paths
// in `../owned-entry-paths.ts`, so a stale record over a settings-only file
// (`.claude/settings.json`, `.vscode/settings.json`) is guarded too. Consumers
// import `OWNED_ENTRY_SURFACE_PATHS` from that module.

export {
  buildMcpStrategy,
  OWNED_ENTRY_MCP_TARGETS,
  OWNED_ENTRY_MCP_TARGET_BY_ID,
  OWNED_ENTRY_MCP_TARGET_IDS,
}
export type { OwnedEntryMcpTarget }
