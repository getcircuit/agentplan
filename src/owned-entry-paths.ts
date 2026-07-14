// The single shared set of root-relative paths agentplan owns PER ENTRY (or
// per key), never as a whole file. It is the UNION of two co-authored-file
// registries:
//
//   - the MCP owned-entry surfaces (`OWNED_ENTRY_MCP_TARGETS`), which splice
//     individual `mcpServers.<name>` entries into a user-owned config file
//     (design-04); and
//   - the settings targets (`SETTINGS_TARGETS`), which splice individual
//     top-level keys into a user-owned config file (design-06).
//
// Both classes are the SAME hazard for any whole-file remover: the file is the
// user's, agentplan only edits declared entries/keys inside it, so NO code path
// may EVER plan a whole-file unlink of one of these paths — whatever a lock
// record's id or kind says. The invariant is enforced by PATH, not by
// recognizing a well-formed id, so a malformed or renamed ledger id (e.g.
// `mcp:opencode-old`) pointing at `opencode.json`, or a stale `native-file`
// record pointing at `.claude/settings.json`, still cannot route the user's file
// into a removal.
//
// Three consumers read this one set, so they can never disagree about which
// files are off-limits to a whole-file operation:
//   - clean's never-whole-file-delete guard (both `file` AND `native-file`
//     whole-file removals);
//   - generate's MCP orphan-cleanup guard;
//   - native-file target attribution (a `sources.files` whole-file copy may not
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
 * path. Every member is stored CANONICAL so membership is decided on canonical
 * identity, not the exact spelling a caller happens to hold.
 */
const OWNED_ENTRY_SURFACE_PATHS: ReadonlySet<string> = new Set([
  ...OWNED_ENTRY_MCP_TARGETS.map((surface) =>
    canonicalizeRootRelativePath(surface.artifactPath),
  ),
  ...SETTINGS_TARGETS.map((surface) =>
    canonicalizeRootRelativePath(surface.artifactPath),
  ),
])

/**
 * Whether a root-relative path is one of the co-authored files agentplan owns
 * per entry/key and must NEVER whole-file remove or whole-file target.
 *
 * The argument is canonicalized before the membership test, so an aliased
 * spelling — a leading `./`, an embedded `.` segment, doubled slashes — resolves
 * to the same member as its canonical form. This is load-bearing: the set holds
 * canonical paths, but its consumers feed it paths of MIXED provenance. Native
 * attribution passes an already-canonical `to`, while clean and the MCP
 * orphan-cleanup pass a lock record's `path`/`artifactPath` VERBATIM — and the
 * ledger parser preserves whatever spelling a record carries (it only checks
 * containment, not canonical form). A raw `.has()` on such a path would let an
 * aliased whole-file record (`./.claude/settings.json`) slip past the guard and
 * unlink the user's file. Canonicalizing here makes the by-path invariant hold
 * for every consumer regardless of the spelling it holds.
 *
 * ponytail: identity is canonical, not filesystem-aware. On a case-insensitive
 * filesystem a case-variant spelling (`.Claude/settings.json`) is a distinct
 * member and would still miss. agentplan never emits such a record; closing that
 * needs the repo's real filesystem path identity, out of scope for this guard.
 */
function isOwnedEntrySurfacePath(path: string): boolean {
  return OWNED_ENTRY_SURFACE_PATHS.has(canonicalizeRootRelativePath(path))
}

export { OWNED_ENTRY_SURFACE_PATHS, isOwnedEntrySurfacePath }
