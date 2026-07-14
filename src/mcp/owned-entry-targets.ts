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
// This registry is a DERIVATION, not a literal (design-07 `.3`/`.11`). Every
// operational fact — the entry LOCATION (container path + format + opencode birth
// scaffolding), per-server mapper, and env-reference regex — now lives on the
// harness ADAPTER, populated onto that harness's `McpSurface` in `AGENTS[].surfaces`
// (`src/agents/index.ts`). The entry location is ONE descriptor from which both
// the splice strategy (`buildMcpStrategy`) and the reserved container key
// (`mcpContainerKey`) derive, so they can no longer drift (design-07 `.11`). This
// module scans those surfaces by kind and projects them into the
// `OwnedEntryMcpTarget` shape, sorted by `surfaceId` (a deterministic law, not
// declaration order), so the adapter is the single source of truth and
// `surfaceId`/`artifactPath` are stated exactly once. Adding a harness touches
// only its adapter.
//
// The JSONC surfaces carry a per-server mapper and env predicate and plan through
// the generic planner: opencode (`opencode.json`), Gemini (`.gemini/settings.json`),
// Claude Code (`.mcp.json`), Cursor (`.cursor/mcp.json`), Junie
// (`.junie/mcp/mcp.json`), and Copilot/VS Code (`.vscode/mcp.json`, container key
// `servers`). Codex (`.codex/config.toml`, TOML) is resolver-only — it plans
// through its own mapMcpToCodexEntries path and runs its own TOML secrets gate, so
// its surface omits `mapServer`/`envReference`.

import { mcpSurfaces } from '../agents/index.ts'
import type { AgentId } from '../agents/index.ts'
import { createJsoncOwnedEntryStrategy } from '../artifacts/jsonc-strategy.ts'
import { createTomlOwnedEntryStrategy } from '../artifacts/toml-strategy.ts'
import type { OwnedEntryFormatStrategy } from '../artifacts/owned-entry.ts'
import type { McpServer } from './validator.ts'

/**
 * Maps one canonical MCP server to the value this surface writes under its
 * container, or `undefined` to OMIT the server entirely. Undefined is how a
 * harness that cannot persist a disabled server (Gemini: enablement lives in a
 * separate file) drops it — the planner then removes any previously-claimed
 * entry for it and never upserts one. opencode instead maps a disabled server to
 * `{ enabled: false }` (never undefined), because it persists disablement in the
 * config. The returned value is byte-identical to the per-server shape the
 * whole-file renderer emitted, so the harness-visible schema is unchanged.
 */
type OwnedEntryServerMapper = (server: McpServer) => unknown

/**
 * Where a harness keeps its MCP server entries inside its co-authored config
 * file — the SINGLE source both the splice strategy and the reserved container
 * key derive from. Before this descriptor a surface stated a `containerKey`
 * string AND a `createStrategy` factory that internally re-passed the same key as
 * `containerPath`; nothing forced them equal, so they could silently drift. Now
 * the adapter states the entry location once and both the strategy (via
 * {@link buildMcpStrategy}) and the projected `mcpContainerKey` derive from it.
 *
 * - `containerPath` is the owned container path (`['mcp']`, `['mcpServers']`,
 *   `['servers']`, `['mcp_servers']`). Every MCP surface is single-segment today;
 *   the document root (`[]`) is a valid engine value but no MCP surface uses it.
 * - `format` picks the JSON (`createJsoncOwnedEntryStrategy`) or TOML
 *   (`createTomlOwnedEntryStrategy`) splicer.
 * - `birth` is opencode-only birth scaffolding: a from-scratch `opencode.json`
 *   carries opencode's `$schema`. Omitted for every other surface.
 */
type McpEntryLocation = {
  containerPath: string[]
  format: 'json' | 'toml'
  birth?: { schema: string }
}

/**
 * Builds the owned-entry splice strategy for an MCP entry location. The ONE
 * generic construction shared across every harness: the format selects the JSONC
 * or TOML factory and the same `containerPath` (plus opencode's `birth`) flows
 * in. This replaces the seven per-adapter `createXMcpStrategy` factories, which
 * were identical but for the container key each already carries on its
 * `entryLocation`. It produces a strategy byte-identical to those factories (each
 * just called `createJsonc`/`createTomlOwnedEntryStrategy` with the same
 * `containerPath` and birth), so no generated config byte changes.
 */
function buildMcpStrategy(loc: McpEntryLocation): OwnedEntryFormatStrategy {
  return loc.format === 'toml'
    ? createTomlOwnedEntryStrategy({ containerPath: loc.containerPath })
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
 * `mapServer`/`envReference` are carried through by reference from the adapter.
 *
 * `mapServer` and `envReference` drive the GENERIC (JSONC) planner and secrets
 * gate and are present only for surfaces those generic paths handle. Codex is
 * registered for `createStrategy` alone — the resolver (clean/doctor) must
 * reach its TOML strategy from the lock — but plans through its own
 * `mapMcpToCodexEntries` path and runs a richer TOML-specific secrets gate
 * (trust, blocked keys, `args`), so it omits both. The generic planner and
 * secrets scanner skip any surface lacking the field they need.
 *
 * `mapServer` produces each managed entry's canonical value; `envReference` is
 * THIS harness's documented env-reference syntax as a regex (the secrets gate
 * must not accept another harness's syntax — the other harness reads it as a
 * literal). The scanner needs the pattern itself, not just a boolean predicate:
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
   * The single top-level key this surface owns its MCP server entries under
   * (`mcp` for opencode, `mcpServers` for the Gemini/Claude family, `servers` for
   * VS Code, `mcp_servers` for codex TOML). Derived from the adapter surface's
   * `entryLocation.containerPath[0]` — the SAME location `createStrategy` builds
   * from — so the key the splicer edits is the key exposed here. The
   * settings-target registry reads this to reserve the MCP block of any file that
   * is also a settings target, rather than re-typing the literal.
   */
  mcpContainerKey: string
  createStrategy: () => OwnedEntryFormatStrategy
  mapServer?: OwnedEntryServerMapper
  envReference?: RegExp
}

/**
 * Projects one adapter `McpSurface` into the owned-entry surface shape. The
 * surface's `entryLocation` is the single source both derived fields read: the
 * container key is its first `containerPath` segment (exposed as
 * `mcpContainerKey`), and `createStrategy` builds the splice strategy from the
 * SAME location via {@link buildMcpStrategy}. They can no longer drift because
 * there is one source. `mapServer`/`envReference` carry through by reference (so
 * they are the exact ones the adapter declares); a surface with neither (Codex)
 * projects them as absent.
 */
const OWNED_ENTRY_MCP_TARGETS: OwnedEntryMcpTarget[] = mcpSurfaces()
  .map(({ surface }): OwnedEntryMcpTarget => {
    // Every MCP container is a single top-level key today (`mcp`, `mcpServers`,
    // `servers`, `mcp_servers`), so the container key is the first — and only —
    // path segment. A future nested-container MCP surface would need a different
    // reserved-key derivation, so assert the single-segment shape rather than
    // silently taking the head of a longer path.
    if (surface.entryLocation.containerPath.length !== 1) {
      throw new Error(
        `mcp surface '${surface.surfaceId}' has a ${surface.entryLocation.containerPath.length}-segment containerPath; the reserved-key derivation assumes a single top-level container key.`,
      )
    }
    const projected: OwnedEntryMcpTarget = {
      surfaceId: surface.surfaceId,
      targetId: surface.targetId,
      artifactPath: surface.artifactPath,
      mcpContainerKey: surface.entryLocation.containerPath[0],
      createStrategy: () => buildMcpStrategy(surface.entryLocation),
    }
    if (surface.mapServer) projected.mapServer = surface.mapServer
    if (surface.envReference) projected.envReference = surface.envReference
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
export type { McpEntryLocation, OwnedEntryMcpTarget, OwnedEntryServerMapper }
