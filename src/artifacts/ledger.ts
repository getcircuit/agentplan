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
 * One entry in the unified `artifacts` lock section. Three ownership shapes, all
 * discriminated by `kind`:
 *
 * - `file`: agentplan wrote the whole file; ownership proven by content hash.
 * - `symlink`: agentplan created the link; proven by the exact link target it
 *   created (a hash cannot describe a link).
 * - `owned-entries`: agentplan owns only individual MCP server entries inside a
 *   user-owned native config file (opencode.json, .gemini/settings.json,
 *   .codex/config.toml). The file belongs to the user; `entries` proves which
 *   server entries are agentplan's, each by the hash of its canonical
 *   serialization (design-04). No whole-file hash exists for these targets.
 *
 * Anything on disk that fails its proof belongs to the user. This shape is
 * additive under `schemaVersion` 1 (no bump), mirroring the whole-file to
 * unified-`artifacts[]` migration: an older reader that only knows `file` and
 * `symlink` drops the `owned-entries` record as an unknown kind and resolves
 * those targets as user-owned, degrading to preserve rather than corrupting.
 */
type OwnedArtifact =
  | { id: string; path: string; kind: 'file'; contentHash: string }
  | { id: string; path: string; kind: 'symlink'; linkTarget: string }
  | {
      id: string
      path: string
      kind: 'owned-entries'
      entries: OwnedEntryHashes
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
    } else if (record.kind === 'owned-entries') {
      const parsedEntries = parseOwnedEntryHashes(record.entries)
      if (!parsedEntries) continue
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'owned-entries',
        entries: parsedEntries,
      })
    }
  }
  return entries
}

/** The owned-entries variant of the ledger union, narrowed for its builder. */
type OwnedEntryArtifact = Extract<OwnedArtifact, { kind: 'owned-entries' }>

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

export {
  isContainedRelativePath,
  isSafeRuntimeName,
  parseOwnedArtifacts,
  parseOwnedEntryHashes,
  serializeOwnedEntryRecord,
}
export type {
  ArtifactLedgerRecord,
  OwnedArtifact,
  OwnedEntryArtifact,
  OwnedEntryHashes,
}
