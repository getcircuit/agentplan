// The agentplan.lock.json contract: its shape, and the one reader every
// command uses to decide whether the lock carries ownership.

import fs from 'node:fs'

import * as v from './vendor/valibot.mjs'

import { ownedArtifactSchema, parseOwnedArtifacts } from './artifacts/ledger.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import { instructionBridgesSchema } from './instruction-config.ts'
import { openObject } from './json-shapes.ts'
import { siblingGeneratedPath } from './paths.ts'
import { isRecord } from './validation.ts'

/**
 * The lock `schemaVersion` this build writes and trusts. A lock with any other
 * version carries no ownership in any command. Generate replaces an older
 * lock, taking over its records only when src/upgrade-from-1x translates them;
 * a newer one is never rewritten, so every command that writes the lock
 * refuses it. Doctor and list ignore the records of either, and clean removes
 * nothing.
 */
const LOCK_SCHEMA_VERSION = 2

/** One resolved instruction source in the lock. */
const resolvedInstructionSourceSchema = openObject({
  path: v.string(),
  origin: v.picklist(['base', 'user']),
  matchedBy: v.optional(v.string()),
  /** Present only for a bridge-only source; absent means universal. */
  harnesses: v.optional(instructionBridgesSchema),
})

/**
 * The whole lock. Its readers tolerate keys a newer version adds, so every
 * object is open.
 */
const lockSchema = openObject({
  schemaVersion: v.literal(LOCK_SCHEMA_VERSION),
  instructions: openObject({
    sources: v.array(resolvedInstructionSourceSchema),
  }),
  /**
   * The lock's only persisted state, and the sole authority: the unified
   * ownership ledger for every surface — MCP and settings entries (`owned-entries`),
   * bridges (instruction bridges, skills bridge symlinks), skills runtime
   * packages (copied and proxied), custom-agent files, and harness files. Entries exist
   * only for owned artifacts and carry only the proof read back. Live state
   * (what is enabled, which harnesses are detected) is never snapshotted here;
   * it is recomputed by rerunning the plan, which list and doctor already do.
   *
   * When `github:` sourcing ships, the resolved network facts it needs (SHA
   * pins for fetched sources) will live in a single general `resolutions`
   * table, keyed by source reference — not in a per-surface section.
   */
  artifacts: v.array(ownedArtifactSchema),
})

/**
 * The lock with its `artifacts` records left unparsed, so one malformed record
 * is dropped on its own instead of voiding the whole lock.
 */
const lockEnvelopeSchema = openObject({
  ...lockSchema.entries,
  artifacts: v.array(v.unknown()),
})

type ResolvedInstructionSource = v.InferOutput<
  typeof resolvedInstructionSourceSchema
>

type Lock = v.InferOutput<typeof lockSchema>

/**
 * A parsed lock document, classified by what it may be trusted for.
 *
 * - `unreadable`: not a JSON object, no numeric `schemaVersion`, or a
 *   current-version lock that fails {@link lockSchema} outside its
 *   `artifacts` records.
 * - `older-version`: a `schemaVersion` below {@link LOCK_SCHEMA_VERSION},
 *   such as agentplan 1.x's. It carries no ownership, and generate may
 *   replace it. `document` is the object as written, for generate to
 *   translate.
 * - `newer-version`: a `schemaVersion` above {@link LOCK_SCHEMA_VERSION},
 *   written by a newer agentplan. It carries no ownership, and no command may
 *   rewrite it as an older version.
 * - `current`: this version's lock. `document` is the object as written and
 *   `sources` its validated instruction sources. `artifacts` holds the records
 *   that parse with a usable proof; `rawArtifacts` holds every record as written, so a
 *   caller can tell when some were dropped and can write them back unchanged.
 */
type LockDocument =
  | { status: 'unreadable' }
  | {
      status: 'older-version'
      schemaVersion: number
      document: Record<string, unknown>
    }
  | { status: 'newer-version'; schemaVersion: number }
  | {
      status: 'current'
      document: Record<string, unknown>
      sources: ResolvedInstructionSource[]
      artifacts: OwnedArtifact[]
      rawArtifacts: unknown[]
    }

/**
 * The lock file as read from disk: {@link LockDocument} plus `missing`, and
 * the exact bytes of a current lock.
 */
type LockRead =
  | { status: 'missing' }
  | Exclude<LockDocument, { status: 'current' }>
  | (Extract<LockDocument, { status: 'current' }> & { bytes: string })

/**
 * Classifies a parsed lock document. Only a `current` lock carries ownership;
 * every reader of the ledger goes through here so a lock another version wrote
 * never grants ownership in any command.
 */
function parseLockDocument(document: unknown): LockDocument {
  // A lock that names no version cannot be told apart from a corrupt one.
  if (!isRecord(document) || typeof document.schemaVersion !== 'number') {
    return { status: 'unreadable' }
  }

  const { schemaVersion } = document

  if (schemaVersion < LOCK_SCHEMA_VERSION) {
    return { status: 'older-version', schemaVersion, document }
  }
  if (schemaVersion > LOCK_SCHEMA_VERSION) {
    return { status: 'newer-version', schemaVersion }
  }

  const envelope = v.safeParse(lockEnvelopeSchema, document)

  if (!envelope.success) return { status: 'unreadable' }

  return {
    status: 'current',
    document,
    sources: envelope.output.instructions.sources,
    artifacts: parseOwnedArtifacts(envelope.output.artifacts),
    rawArtifacts: envelope.output.artifacts,
  }
}

/**
 * Reads and classifies the lock at `lockPath`. A file that cannot be read or
 * is not JSON is `unreadable`, and so is a symlink whose target is missing:
 * only a path with nothing at it is `missing`.
 */
function readLock(lockPath: string): LockRead {
  if (!fs.lstatSync(lockPath, { throwIfNoEntry: false })) {
    return { status: 'missing' }
  }

  let bytes: string
  let document: unknown

  try {
    bytes = fs.readFileSync(lockPath, 'utf8')
    document = JSON.parse(bytes)
  } catch {
    return { status: 'unreadable' }
  }

  const parsed = parseLockDocument(document)

  return parsed.status === 'current' ? { ...parsed, bytes } : parsed
}

/**
 * The ownership records of a parsed lock document: its parsed `artifacts` when
 * it is this version's lock, otherwise none.
 */
function lockOwnedArtifacts(document: unknown): OwnedArtifact[] {
  const parsed = parseLockDocument(document)

  return parsed.status === 'current' ? parsed.artifacts : []
}

/**
 * The ownership records of the lock beside `configPath`: its parsed
 * `artifacts` when it is this version's lock, otherwise none.
 */
function readLockOwnedArtifacts(configPath: string): OwnedArtifact[] {
  const read = readLock(siblingGeneratedPath(configPath, 'lock.json'))

  return read.status === 'current' ? read.artifacts : []
}

/**
 * Describes a lock `schemaVersion` this build does not write, for the warning
 * and error messages that reject it. The version is named as an older or a
 * newer agentplan's, so the reader knows an upgrade or a downgrade caused it.
 */
function foreignLockVersionText(version: number): string {
  const writes = `(this version writes ${LOCK_SCHEMA_VERSION})`

  if (version > LOCK_SCHEMA_VERSION) {
    return `schemaVersion ${version} from a newer agentplan ${writes}`
  }

  return `schemaVersion ${version} from an older agentplan ${writes}`
}

/**
 * The refusal of a command that would write the lock at `lockPath` when a
 * newer agentplan wrote it. Rewriting it would turn it into an older version
 * and drop the ownership records only the newer version can read.
 */
function newerLockRefusal(lockPath: string, version: number): string {
  return `${lockPath} has ${foreignLockVersionText(version)}. Upgrade agentplan with 'agentplan update', then rerun this command.`
}

/**
 * The refusal of a command that would write the lock at `lockPath` when the
 * file cannot be read as a lock. Writing a fresh one would silently drop every
 * ownership record it held.
 */
function unreadableLockRefusal(lockPath: string): string {
  return `Cannot read ${lockPath}. Restore it from version control. Deleting it instead makes every MCP entry, settings key, custom agent, and harness file agentplan wrote yours.`
}

/**
 * What generate does with the files a lock from another version described,
 * for the `lock-schema-version` diagnostics of generate and doctor.
 */
const FOREIGN_LOCK_DETAIL =
  'generate adopts instruction files and skills bridge links that match its output, and skill packages that carry an .agentplan-owned marker. It reports MCP entries, settings keys, custom-agent files and harness files as preserved and leaves them as they are on every run, because no lock record proves agentplan wrote them.'

export {
  FOREIGN_LOCK_DETAIL,
  foreignLockVersionText,
  LOCK_SCHEMA_VERSION,
  lockOwnedArtifacts,
  newerLockRefusal,
  parseLockDocument,
  readLock,
  readLockOwnedArtifacts,
  unreadableLockRefusal,
}
export type { Lock, LockDocument, LockRead, ResolvedInstructionSource }
