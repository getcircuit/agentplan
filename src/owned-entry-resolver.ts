// The combined owned-entry strategy resolver: the default clean and doctor inject.
// clean and doctor resolve a lock's owned-entry records from the LOCK ALONE, and
// each surface family namespaces its records with a disjoint ledger-id prefix
// (`mcp-entries:` for MCP servers, `settings-entries:` for settings keys). This
// chains each family's own resolver so a caller resolves ANY owned-entry record
// through one function, while each surface keeps sole ownership of its prefix's
// strategy — the "an X resolver keyed on its prefix, injected into doctor and
// clean" step of the owned-entry recipe.

import type { OwnedEntryArtifact } from './artifacts/ledger.ts'
import type { OwnedEntryFormatStrategy } from './artifacts/owned-entry.ts'
import { resolveMcpOwnedEntryStrategy } from './mcp/owned-entry-resolver.ts'
import { resolveSettingsOwnedEntryStrategy } from './settings/settings-resolver.ts'

/**
 * Resolves the format strategy for any owned-entry lock record by trying each
 * surface family's prefix-keyed resolver in turn, or `undefined` when no family
 * recognizes the record (an unknown/tampered id or path, or a surface — Codex's
 * TOML in an older build — with no strategy). Every consumer fails closed on
 * `undefined`: clean retains the lock, doctor reports `strategy-unresolvable`. The
 * prefixes are disjoint, so at most one resolver ever returns a strategy.
 */
function resolveOwnedEntryStrategy(
  record: OwnedEntryArtifact,
): OwnedEntryFormatStrategy | undefined {
  return (
    resolveMcpOwnedEntryStrategy(record) ??
    resolveSettingsOwnedEntryStrategy(record)
  )
}

export { resolveOwnedEntryStrategy }
