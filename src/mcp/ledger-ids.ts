// MCP lock-ledger identity. Every MCP surface owns per-server entries inside a
// user-owned native config file: the owned-entry planner materializes them and
// records one `mcp-entries:<id>` ledger entry per surface.

/**
 * Lock ledger ids for owned-entry MCP surfaces (per-server ownership inside a
 * user-owned native config file) are namespaced with this prefix.
 */
const MCP_OWNED_ENTRIES_LEDGER_PREFIX = 'mcp-entries:'

/** The ledger id an owned-entry MCP surface records its per-server ownership under. */
function mcpOwnedEntriesLedgerId(surfaceId: string): string {
  return `${MCP_OWNED_ENTRIES_LEDGER_PREFIX}${surfaceId}`
}

export { MCP_OWNED_ENTRIES_LEDGER_PREFIX, mcpOwnedEntriesLedgerId }
