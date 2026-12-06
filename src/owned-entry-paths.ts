// The single shared set of root-relative paths agentplan owns PER ENTRY (or
// per key), never as a whole file. It is the UNION of two co-authored-file
// registries:
//
//   - the MCP owned-entry surfaces (`OWNED_ENTRY_MCP_TARGETS`), which splice
//     individual `mcpServers.<name>` entries into a user-owned config file; and
//   - the settings targets (`SETTINGS_TARGETS`), which splice individual
//     top-level keys into a user-owned config file.
//
// Both classes are the SAME hazard for any whole-file remover: the file is the
// user's, agentplan only edits declared entries/keys inside it, so NO code path
// may EVER plan a whole-file unlink of one of these paths — whatever a lock
// record's id or kind says. The invariant is enforced by PATH, not by
// recognizing a well-formed id, so a malformed or renamed ledger id (e.g.
// `mcp:opencode-old`) pointing at `opencode.json`, or a stale `harness-file`
// record pointing at `.claude/settings.json`, still cannot route the user's file
// into a removal.
//
// These consumers read this one set, so they can never disagree about which
// files are off-limits to a whole-file operation:
//   - clean's never-whole-file-delete guard (both `file` AND `harness-file`
//     whole-file removals);
//   - the harness-file and custom-agent planners, which never remove a record
//     at one of these paths;
//   - harness-file target attribution (a `sources.harnessFiles` whole-file copy may not
//     target one of these co-authored files).
//
// The set lives in its OWN module, importing both registries, so the union has
// no circular import: `settings-targets.ts` already imports the MCP registry,
// and neither registry imports this module.

import { OWNED_ENTRY_MCP_TARGETS } from './mcp/owned-entry-targets.ts'
import { canonicalizeRootRelativePath } from './paths.ts'
import { SETTINGS_TARGETS } from './settings/settings-targets.ts'

/**
 * The root-relative paths agentplan owns per entry or per key, never as a whole
 * file: every MCP owned-entry surface path unioned with every settings surface
 * path. Every member is stored as its `reservedPathKey`, so membership is
 * decided on canonical, case-folded identity, not the exact spelling a caller
 * happens to hold.
 */
const OWNED_ENTRY_SURFACE_PATHS: ReadonlySet<string> = new Set([
  ...OWNED_ENTRY_MCP_TARGETS.map((surface) =>
    reservedPathKey(surface.artifactPath),
  ),
  ...SETTINGS_TARGETS.map((surface) => reservedPathKey(surface.artifactPath)),
])

/**
 * The comparison key for a reserved root-relative path: canonical and
 * lowercased. macOS and Windows volumes are case-insensitive by default, so
 * `.claude/Settings.json` there is the same file as `.claude/settings.json`.
 * On a case-sensitive volume the fold can only over-match a reserved path, and
 * refusing a whole-file write or removal there is the safe direction.
 */
function reservedPathKey(path: string): string {
  return canonicalizeRootRelativePath(path).toLowerCase()
}

/**
 * Whether a root-relative path is one of the co-authored files agentplan owns
 * per entry/key and must NEVER whole-file remove or whole-file target.
 *
 * The argument goes through `reservedPathKey` before the membership test, so
 * an aliased spelling (a leading `./`, an embedded `.` segment, doubled
 * slashes, different letter case) resolves to the same member. Consumers pass
 * paths of mixed provenance: native attribution passes a canonical `to`, while
 * clean and the planners pass a lock record's `path` verbatim, and the ledger
 * parser keeps whatever spelling a record carries. A raw `.has()` would let an
 * aliased whole-file record (`./.claude/settings.json`) slip past the guard and
 * unlink the user's file.
 */
function isOwnedEntrySurfacePath(path: string): boolean {
  return OWNED_ENTRY_SURFACE_PATHS.has(reservedPathKey(path))
}

export { OWNED_ENTRY_SURFACE_PATHS, isOwnedEntrySurfacePath, reservedPathKey }
