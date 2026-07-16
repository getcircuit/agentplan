import path from 'node:path'

import { isRecord } from '../validation.ts'

/**
 * One artifact ownership record read back from `agentplan.lock.json`. This is
 * the only part of the lock that carries authority: an artifact may be
 * updated or removed when its on-disk state matches the recorded proof.
 * Records without a proof are reporting leftovers and prove nothing.
 *
 * The field names mirror the lock file's current on-disk shape; `targetId`
 * identifies which surface owns the artifact.
 */
type ArtifactLedgerRecord = {
  targetId: string
  artifactPath: string
  contentHash?: string
}

/**
 * The per-server entry hashes an owned-entry record proves ownership by: a map
 * from managed server name to the hash of that entry's canonical serialization.
 * Ownership is per entry, not per file, so a user-added server beside these
 * cohabits without touching agentplan's claim (see design-04). An empty map is
 * not authority: a record must claim at least one entry to be read back.
 */
type OwnedEntryHashes = Record<string, string>

/**
 * The KIND-tagged proof one array-merge path is owned by (design-08). A path is
 * owned either as an `array` (one content hash per owned ELEMENT, one or more) or
 * as a `scalar` (a single whole-value hash). Recording the kind is what stops
 * teardown from confusing the two: an array's element hash must never authorize
 * deleting a scalar node whose value happens to hash the same (the BLOCKER-1 data
 * loss), and a scalar proof must never be read against an array's element list.
 */
type OwnedArrayPathRecord = { kind: 'array' | 'scalar'; hashes: string[] }

/**
 * The per-path ownership proofs a settings array-merge record carries (design-08):
 * a map from a canonical JSON-path string (e.g. `["permissions", "allow"]`) to the
 * KIND-tagged hash proof agentplan owns at that path. One grain below
 * `OwnedEntryHashes` — there the identity is a KEY name, here it is a per-path
 * `OwnedArrayPathRecord` (an array of element hashes, or a single scalar hash). The
 * user's own elements never enter this set, so they are never removed on a later
 * run. An empty map is not authority, exactly like `OwnedEntryHashes`.
 */
type OwnedArrayEntryPaths = Record<string, OwnedArrayPathRecord>

/**
 * One entry in the unified `artifacts` lock section. Four ownership shapes, all
 * discriminated by `kind`:
 *
 * - `file`: agentplan wrote the whole file; ownership proven by content hash.
 * - `symlink`: agentplan created the link; proven by the exact link target it
 *   created (a hash cannot describe a link).
 * - `package`: agentplan copied a complete skill package; proven by one hash
 *   over every non-marker file in that directory. The marker repeats this hash
 *   on disk so package replacement and deletion can reject user additions.
 * - `owned-entries`: agentplan owns only individual MCP server entries inside a
 *   user-owned native config file (opencode.json, .gemini/settings.json,
 *   .codex/config.toml). The file belongs to the user; `entries` proves which
 *   server entries are agentplan's, each by the hash of its canonical
 *   serialization (design-04). No whole-file hash exists for these targets.
 * - `native-file`: like `file` (whole-file content ownership proven by content
 *   hash) PLUS a recorded `executable` flag, since a native file's exec bit is a
 *   managed property that can drift on its own (design-05). Ownership semantics
 *   are identical to `file`; the extra flag only drives exec-bit reconciliation.
 * - `owned-array-entries`: agentplan owns individual ELEMENTS of arrays inside an
 *   owned settings key of a user-owned config file (design-08). The file belongs
 *   to the user; `paths` proves which array elements (and scalar/object leaves)
 *   are agentplan's, each by its canonical content hash, keyed by the JSON path
 *   of the array leaf. A DISTINCT namespace from `owned-entries` (which proves a
 *   whole KEY value), so a key that is a scalar today and an array tomorrow
 *   migrates cleanly between the two record kinds.
 *
 * Anything on disk that fails its proof belongs to the user. This shape is
 * additive under `schemaVersion` 1 (no bump), mirroring the whole-file to
 * unified-`artifacts[]` migration: an older reader that only knows `file` and
 * `symlink` drops the `owned-entries`, `native-file`, and `owned-array-entries`
 * records as unknown kinds and resolves those targets as user-owned, degrading to
 * preserve rather than corrupting.
 */
type OwnedArtifact =
  | { id: string; path: string; kind: 'file'; contentHash: string }
  | { id: string; path: string; kind: 'symlink'; linkTarget: string }
  | { id: string; path: string; kind: 'package'; packageSha256: string }
  | {
      id: string
      path: string
      kind: 'owned-entries'
      entries: OwnedEntryHashes
    }
  | {
      id: string
      path: string
      kind: 'native-file'
      contentHash: string
      executable: boolean
    }
  | {
      id: string
      path: string
      kind: 'owned-array-entries'
      paths: OwnedArrayEntryPaths
    }

/**
 * True when the path is relative and stays inside the directory it is joined
 * with: not absolute, and not escaping upward after normalization. Ledger
 * paths arrive from disk (possibly via a pulled branch) and are later joined
 * and written or unlinked, so escapes are dropped at parse time.
 */
function isContainedRelativePath(value: string): boolean {
  if (path.isAbsolute(value)) return false
  const normalized = path.normalize(value)
  return normalized !== '..' && !normalized.startsWith(`..${path.sep}`)
}

/**
 * True when a value is a safe single runtime directory segment: a non-empty
 * name with no path separators and not `.`/`..`. A runtime name is derived from
 * a `skill:`-prefixed ledger id and later joined to the runtime root to build a
 * filesystem path that may be removed, so anything that could escape the root
 * (a separator, an `..` component, an absolute path) must never reach that join.
 * Skill names are `[a-z0-9][a-z0-9-]*`, so a legitimate runtime name always
 * clears this; a forged, traversing id does not.
 */
function isSafeRuntimeName(value: string): boolean {
  if (value === '' || value === '.' || value === '..') return false
  if (value.includes('/') || value.includes('\\')) return false
  // A single, non-traversing segment normalizes back to itself.
  return path.normalize(value) === value
}

/**
 * Parses an owned-entry proof map: a record whose every value is a string hash.
 * Returns `undefined` (no authority) for a non-record, or an empty map — a
 * record that claims no server entries proves nothing and is dropped like a
 * hashless file entry. A single non-string hash value poisons the whole record:
 * a partially-parseable proof map cannot be trusted to describe what agentplan
 * owns, so the record is declined rather than silently narrowed.
 */
function parseOwnedEntryHashes(value: unknown): OwnedEntryHashes | undefined {
  if (!isRecord(value)) return undefined
  const entries: OwnedEntryHashes = {}
  for (const [serverName, hash] of Object.entries(value)) {
    if (typeof hash !== 'string') return undefined
    entries[serverName] = hash
  }
  return Object.keys(entries).length > 0 ? entries : undefined
}

/**
 * Parses a settings array-merge proof map: a record from a canonical JSON-path key
 * to the NONEMPTY set of element hashes agentplan owns at that path. Returns
 * `undefined` (no authority) for a non-record or empty map. Every path key AND its
 * hash list is validated; a single malformed member poisons the whole record
 * (declined, not silently narrowed), mirroring `parseOwnedEntryHashes`. A record
 * that survives this is trustworthy authority to remove elements from a user's
 * file, so the bar is strict:
 *
 * - each path key must `JSON.parse` to a NONEMPTY array of strings AND be in
 *   canonical `JSON.stringify` form (re-stringify equals the key), so a forged or
 *   non-canonical encoding cannot alias, escape, or smuggle authority;
 * - each value must be a KIND-tagged record: a `kind` of exactly `'array'` or
 *   `'scalar'`, and a NONEMPTY, DE-DUPLICATED array of NONEMPTY string `hashes`, so
 *   an empty-hash path (which `[].every(...)` used to accept as authority to delete
 *   a whole key) is rejected as the no-authority record it is; and
 * - a `scalar` path must carry EXACTLY ONE hash (a whole-value proof) while an
 *   `array` path carries one or more (per-element proofs), so the kind and the hash
 *   count can never disagree.
 */
function parseOwnedArrayEntryPaths(
  value: unknown,
): OwnedArrayEntryPaths | undefined {
  if (!isRecord(value)) return undefined
  const paths: OwnedArrayEntryPaths = {}
  for (const [pathKey, rawRecord] of Object.entries(value)) {
    // The path key must be the canonical JSON stringification of a nonempty
    // string array. Parse it, require that shape, and require the re-stringified
    // form to equal the key exactly (rejects `[ "a" ]`, `["a",]`, and friends).
    let parsedPath: unknown
    try {
      parsedPath = JSON.parse(pathKey)
    } catch {
      return undefined
    }
    if (!Array.isArray(parsedPath) || parsedPath.length === 0) return undefined
    if (!parsedPath.every((seg): seg is string => typeof seg === 'string')) {
      return undefined
    }
    if (JSON.stringify(parsedPath) !== pathKey) return undefined

    // The value must be a KIND-tagged proof: `{ kind, hashes }` with a valid kind
    // and a nonempty, de-duplicated list of nonempty string hashes. An empty list,
    // an empty-string hash, a non-string member, a duplicate, a bad/missing kind,
    // or a scalar carrying more than one hash all poison the whole record.
    if (!isRecord(rawRecord)) return undefined
    const kind = rawRecord.kind
    if (kind !== 'array' && kind !== 'scalar') return undefined
    const hashes = rawRecord.hashes
    if (!Array.isArray(hashes) || hashes.length === 0) return undefined
    if (
      !hashes.every(
        (hash): hash is string => typeof hash === 'string' && hash.length > 0,
      )
    ) {
      return undefined
    }
    if (new Set(hashes).size !== hashes.length) return undefined
    if (kind === 'scalar' && hashes.length !== 1) return undefined

    paths[pathKey] = { kind, hashes }
  }
  return Object.keys(paths).length > 0 ? paths : undefined
}

/**
 * Parses the lock's unified artifacts section structurally. Entries missing
 * their proof field, malformed entries, and entries whose path escapes the
 * root are dropped: they carry no authority. Kinds this reader does not know
 * are dropped the same way, which is the cross-version degrade-to-preserve
 * contract: a newer lock's records never corrupt an older reader's view.
 */
function parseOwnedArtifacts(value: unknown): OwnedArtifact[] {
  if (!Array.isArray(value)) return []
  const entries: OwnedArtifact[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const record = entry
    if (typeof record.id !== 'string') continue
    if (typeof record.path !== 'string') continue
    if (!isContainedRelativePath(record.path)) continue
    if (record.kind === 'file' && typeof record.contentHash === 'string') {
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'file',
        contentHash: record.contentHash,
      })
    } else if (
      record.kind === 'symlink' &&
      typeof record.linkTarget === 'string'
    ) {
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'symlink',
        linkTarget: record.linkTarget,
      })
    } else if (
      record.kind === 'package' &&
      typeof record.packageSha256 === 'string'
    ) {
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'package',
        packageSha256: record.packageSha256,
      })
    } else if (
      record.kind === 'native-file' &&
      typeof record.contentHash === 'string' &&
      typeof record.executable === 'boolean'
    ) {
      // A native-file record needs BOTH proofs: a content hash (whole-file
      // ownership) and the recorded exec bit. A malformed or missing either
      // drops the record, the same authority-or-nothing discipline the other
      // kinds follow.
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'native-file',
        contentHash: record.contentHash,
        executable: record.executable,
      })
    } else if (record.kind === 'owned-entries') {
      const parsedEntries = parseOwnedEntryHashes(record.entries)
      if (!parsedEntries) continue
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'owned-entries',
        entries: parsedEntries,
      })
    } else if (record.kind === 'owned-array-entries') {
      const parsedPaths = parseOwnedArrayEntryPaths(record.paths)
      if (!parsedPaths) continue
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'owned-array-entries',
        paths: parsedPaths,
      })
    }
  }
  return entries
}

/** The owned-entries variant of the ledger union, narrowed for its builder. */
type OwnedEntryArtifact = Extract<OwnedArtifact, { kind: 'owned-entries' }>

/** The owned-array-entries variant of the ledger union (design-08). */
type OwnedArrayArtifact = Extract<
  OwnedArtifact,
  { kind: 'owned-array-entries' }
>

/**
 * Serializes an owned-entry ledger record into its stable on-disk shape: server
 * names sorted so the emitted proof map is deterministic across runs, which
 * keeps the lock diff-clean when a user commits these files (design-04's "safe
 * to commit" guarantee). The input's own key order is never trusted.
 */
function serializeOwnedEntryRecord(record: {
  id: string
  path: string
  entries: OwnedEntryHashes
}): OwnedEntryArtifact {
  const sortedEntries: OwnedEntryHashes = {}
  for (const serverName of Object.keys(record.entries).sort()) {
    sortedEntries[serverName] = record.entries[serverName]
  }
  return {
    id: record.id,
    path: record.path,
    kind: 'owned-entries',
    entries: sortedEntries,
  }
}

/**
 * Serializes a settings array-merge record into its stable on-disk shape: path
 * keys sorted, and each path's element-hash set sorted, so the emitted proof map
 * is deterministic across runs and the lock stays diff-clean when a user commits
 * these files (design-04's "safe to commit" guarantee, at design-08's finer
 * grain). Element order is semantic in the FILE but not in this proof set, so
 * sorting the hashes here never affects what is written to the target.
 */
function serializeOwnedArrayEntryRecord(record: {
  id: string
  path: string
  paths: OwnedArrayEntryPaths
}): OwnedArrayArtifact {
  const sortedPaths: OwnedArrayEntryPaths = {}
  for (const pathKey of Object.keys(record.paths).sort()) {
    const entry = record.paths[pathKey]
    sortedPaths[pathKey] = {
      kind: entry.kind,
      hashes: [...entry.hashes].sort(),
    }
  }
  return {
    id: record.id,
    path: record.path,
    kind: 'owned-array-entries',
    paths: sortedPaths,
  }
}

export {
  isContainedRelativePath,
  isSafeRuntimeName,
  parseOwnedArtifacts,
  parseOwnedArrayEntryPaths,
  parseOwnedEntryHashes,
  serializeOwnedArrayEntryRecord,
  serializeOwnedEntryRecord,
}
export type {
  ArtifactLedgerRecord,
  OwnedArrayArtifact,
  OwnedArrayEntryPaths,
  OwnedArrayPathRecord,
  OwnedArtifact,
  OwnedEntryArtifact,
  OwnedEntryHashes,
}
