import path from 'node:path'

import * as v from '../vendor/valibot.mjs'

import { jsonRecord } from '../json-shapes.ts'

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

/** A non-empty string-to-string map; the first type issue declines it. */
function nonEmptyMap<const TValue extends v.GenericSchema>(
  key: v.BaseSchema<string, string, v.BaseIssue<unknown>>,
  value: TValue,
) {
  return v.pipe(
    jsonRecord(key, value),
    v.check((map) => Object.keys(map).length > 0),
  )
}

/**
 * The per-server entry hashes an owned-entry record proves ownership by: a map
 * from managed server name to the hash of that entry's canonical serialization.
 * Ownership is per entry, not per file, so a user-added server beside these
 * cohabits without touching agentplan's claim. An empty map is not authority: a
 * record must claim at least one entry to be read back, and a single non-string
 * hash poisons the whole record, because a partially readable proof map cannot
 * be trusted to describe what agentplan owns.
 */
const ownedEntryHashesSchema = nonEmptyMap(v.string(), v.string())

/**
 * The KIND-tagged proof one array-merge path is owned by. A path is owned
 * either as an `array` (one content hash per owned ELEMENT, one or more) or as
 * a `scalar` (a single whole-value hash). Recording the kind is what stops
 * teardown from confusing the two: an array's element hash must never
 * authorize deleting a scalar node whose value happens to hash the same (that
 * would lose user data), and a scalar proof must never be read against an
 * array's element list. The hashes are non-empty, distinct, and non-empty
 * strings; a scalar carries exactly one.
 */
const ownedArrayPathRecordSchema = v.pipe(
  v.object({
    kind: v.picklist(['array', 'scalar']),
    hashes: v.pipe(
      v.array(v.pipe(v.string(), v.minLength(1))),
      v.minLength(1),
      v.check((hashes) => new Set(hashes).size === hashes.length),
    ),
  }),
  v.check((record) => record.kind !== 'scalar' || record.hashes.length === 1),
)

/**
 * True when a path key is the canonical JSON stringification of a non-empty
 * string array, so a forged or non-canonical encoding (`[ "a" ]`, `["a",]`)
 * cannot alias, escape, or smuggle authority.
 */
function isCanonicalJsonPath(pathKey: string): boolean {
  let parsedPath: unknown

  try {
    parsedPath = JSON.parse(pathKey)
  } catch {
    return false
  }

  return (
    Array.isArray(parsedPath) &&
    parsedPath.length > 0 &&
    parsedPath.every((segment) => typeof segment === 'string') &&
    JSON.stringify(parsedPath) === pathKey
  )
}

/**
 * The per-path ownership proofs a settings array-merge record carries: a map
 * from a canonical JSON-path string (e.g. `["permissions", "allow"]`) to the
 * KIND-tagged hash proof agentplan owns at that path. One grain below
 * {@link ownedEntryHashesSchema}: there the identity is a KEY name, here it is
 * a per-path record. The user's own elements never enter this set, so they are
 * never removed on a later run. A record that survives this is trustworthy
 * authority to remove elements from a user's file, so one malformed path or
 * proof declines the whole record, and an empty map is not authority.
 */
const ownedArrayEntryPathsSchema = nonEmptyMap(
  v.pipe(v.string(), v.check(isCanonicalJsonPath)),
  ownedArrayPathRecordSchema,
)

/** A ledger path: relative and inside the root, since it is later joined and written or unlinked. */
const ledgerPathSchema = v.pipe(v.string(), v.check(isContainedRelativePath))

/**
 * One entry in the unified `artifacts` lock section, discriminated by `kind`:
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
 *   serialization. No whole-file hash exists for these targets.
 * - `harness-file`: like `file` (whole-file content ownership proven by content
 *   hash) PLUS a recorded `executable` flag, since a harness file's exec bit is a
 *   managed property that can drift on its own. Both proofs are required.
 * - `owned-array-entries`: agentplan owns individual ELEMENTS of arrays inside an
 *   owned settings key of a user-owned config file. The file belongs
 *   to the user; `paths` proves which array elements (and scalar/object leaves)
 *   are agentplan's, each by its canonical content hash, keyed by the JSON path
 *   of the array leaf. A DISTINCT namespace from `owned-entries` (which proves a
 *   whole KEY value), so a key that is a scalar today and an array tomorrow
 *   migrates cleanly between the two record kinds.
 *
 * Anything on disk that fails its proof belongs to the user. Records are read
 * only from a lock whose `schemaVersion` is this build's `LOCK_SCHEMA_VERSION`;
 * no command reads records from a lock another version wrote. Adding a kind or
 * changing a record's shape therefore needs a new `LOCK_SCHEMA_VERSION`.
 * Parsing keeps only the declared fields, in this order.
 */
const ownedArtifactSchema = v.variant('kind', [
  v.object({
    id: v.string(),
    path: ledgerPathSchema,
    kind: v.literal('file'),
    contentHash: v.string(),
  }),
  v.object({
    id: v.string(),
    path: ledgerPathSchema,
    kind: v.literal('symlink'),
    linkTarget: v.string(),
  }),
  v.object({
    id: v.string(),
    path: ledgerPathSchema,
    kind: v.literal('package'),
    packageSha256: v.string(),
  }),
  v.object({
    id: v.string(),
    path: ledgerPathSchema,
    kind: v.literal('owned-entries'),
    entries: ownedEntryHashesSchema,
  }),
  v.object({
    id: v.string(),
    path: ledgerPathSchema,
    kind: v.literal('harness-file'),
    contentHash: v.string(),
    executable: v.boolean(),
  }),
  v.object({
    id: v.string(),
    path: ledgerPathSchema,
    kind: v.literal('owned-array-entries'),
    paths: ownedArrayEntryPathsSchema,
  }),
])

type OwnedEntryHashes = v.InferOutput<typeof ownedEntryHashesSchema>

type OwnedArrayPathRecord = v.InferOutput<typeof ownedArrayPathRecordSchema>

type OwnedArrayEntryPaths = v.InferOutput<typeof ownedArrayEntryPathsSchema>

type OwnedArtifact = v.InferOutput<typeof ownedArtifactSchema>

/** Parses an owned-entry proof map, or returns `undefined` (no authority). */
function parseOwnedEntryHashes(value: unknown): OwnedEntryHashes | undefined {
  const result = v.safeParse(ownedEntryHashesSchema, value)

  return result.success ? result.output : undefined
}

/** Parses a settings array-merge proof map, or returns `undefined` (no authority). */
function parseOwnedArrayEntryPaths(
  value: unknown,
): OwnedArrayEntryPaths | undefined {
  const result = v.safeParse(ownedArrayEntryPathsSchema, value)

  return result.success ? result.output : undefined
}

/**
 * Parses the lock's unified artifacts section structurally. Entries missing
 * their proof field, malformed entries, entries of an unknown kind, and
 * entries whose path escapes the root are dropped: they carry no authority, so
 * their paths count as the user's. Call it only on a lock `parseLockDocument`
 * classified as this version's.
 */
function parseOwnedArtifacts(value: unknown): OwnedArtifact[] {
  if (!Array.isArray(value)) return []

  return value.flatMap((entry) => {
    const result = v.safeParse(ownedArtifactSchema, entry)

    return result.success ? [result.output] : []
  })
}

/** The owned-entries variant of the ledger union, narrowed for its builder. */
type OwnedEntryArtifact = Extract<OwnedArtifact, { kind: 'owned-entries' }>

/** The owned-array-entries variant of the ledger union. */
type OwnedArrayArtifact = Extract<
  OwnedArtifact,
  { kind: 'owned-array-entries' }
>

/**
 * Serializes an owned-entry ledger record into its stable on-disk shape: server
 * names sorted so the emitted proof map is deterministic across runs, which
 * keeps the lock diff-clean when a user commits these files. The input's own
 * key order is never trusted.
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
 * these files. Element order is semantic in the FILE but not in this proof set, so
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
  ownedArtifactSchema,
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
