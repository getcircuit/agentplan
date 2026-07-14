// The shared owned-entry primitives for the settings surface (design-06, bead
// .5): the ledger-id namespace, and the ROOT-container strategy factory. Both the
// planner (`settings-plan.ts`, which writes the operations and their lock records)
// and the resolver (`settings-resolver.ts`, which clean/doctor use to splice a
// `settings-entries:*` record from the lock alone) read from here, so the strategy
// the planner wrote with and the strategy clean/doctor read with can never
// diverge — exactly the invariant the MCP surface keeps by sharing
// `OWNED_ENTRY_MCP_TARGETS`.
//
// A settings surface owns arbitrary TOP-LEVEL keys of a co-authored config file,
// so its container is always the document ROOT (`containerPath: []`), unlike an
// MCP surface which owns members of one block key. The format (JSON vs TOML) picks
// the JSONC or TOML root strategy; nothing else differs per surface.

import { createJsoncOwnedEntryStrategy } from '../artifacts/jsonc-strategy.ts'
import { createTomlOwnedEntryStrategy } from '../artifacts/toml-strategy.ts'
import type { OwnedEntryFormatStrategy } from '../artifacts/owned-entry.ts'
import type { SettingsFormat } from './settings-targets.ts'

/**
 * The ledger id prefix every owned-entry SETTINGS record is namespaced with,
 * DISJOINT from the MCP surface's `mcp-entries:` prefix. On a co-hosted file
 * (`.codex/config.toml`, `opencode.json`, `.gemini/settings.json`) the lock holds
 * two owned-entry records for one path — `mcp-entries:<id>` for the MCP block and
 * `settings-entries:<id>` for the top-level keys — and the disjoint prefixes are
 * what let each reader (planner, resolver, doctor secrets gate) claim only its own
 * records without double-counting the other surface's.
 */
const SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX = 'settings-entries:'

/**
 * The ledger id a settings surface records its per-key ownership under. Disjoint
 * from `mcpOwnedEntriesLedgerId` by the prefix above, so the MCP `mcp-entries:<id>`
 * record and the settings `settings-entries:<id>` record for the SAME co-hosted
 * file never alias.
 */
function settingsOwnedEntriesLedgerId(surfaceId: string): string {
  return `${SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX}${surfaceId}`
}

/**
 * The ledger id prefix every settings ARRAY-MERGE record is namespaced with
 * (design-08), DISJOINT from both `settings-entries:` (whole-key ownership) and
 * the MCP surface's `mcp-entries:`. A settings key whose value contains an array
 * records its owned ELEMENTS here, while an array-free key records its whole
 * value under `settings-entries:` — the disjoint prefixes are what let a key
 * migrate from scalar to array (and back) across runs without the two record
 * kinds aliasing on one path.
 */
const SETTINGS_ARRAY_LEDGER_PREFIX = 'settings-array:'

/**
 * The ledger id a settings surface records its per-element array ownership under
 * (design-08). Disjoint from `settingsOwnedEntriesLedgerId` by the prefix above,
 * so the whole-key `settings-entries:<id>` record and the element-level
 * `settings-array:<id>` record for the SAME file never alias.
 */
function settingsArrayLedgerId(surfaceId: string): string {
  return `${SETTINGS_ARRAY_LEDGER_PREFIX}${surfaceId}`
}

/**
 * The root-container owned-entry strategy for one settings target, picked by its
 * format: the TOML splicer for `.codex/config.toml`, the JSONC splicer for every
 * other target. `containerPath: []` means the managed entries ARE the document's
 * top-level keys (no block key), which is how a settings surface owns declared
 * keys like `model` or `theme`. No birth scaffolding: a settings target is born
 * holding only its owned keys.
 */
function createSettingsStrategy(
  format: SettingsFormat,
): OwnedEntryFormatStrategy {
  return format === 'toml'
    ? createTomlOwnedEntryStrategy({ containerPath: [] })
    : createJsoncOwnedEntryStrategy({ containerPath: [] })
}

export {
  createSettingsStrategy,
  settingsArrayLedgerId,
  settingsOwnedEntriesLedgerId,
  SETTINGS_ARRAY_LEDGER_PREFIX,
  SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX,
}
