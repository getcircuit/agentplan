import fs from 'node:fs'
import path from 'node:path'

import { writeAtomic } from '../write-atomic.ts'
import type { OwnedEntryHashes, OwnedEntryArtifact } from './ledger.ts'
import { serializeOwnedEntryRecord } from './ledger.ts'
import { parentRealpathWithinRoot, staysWithinRoot } from './materialize.ts'

/**
 * The desired end state of one managed entry inside a user-owned native config
 * file. `value` is the entry's canonical value (already normalized by the caller
 * to the shape a strategy will serialize); `removed` marks an entry that fell out
 * of the canonical config and must be spliced out of the file, leaving everything
 * else intact.
 */
type OwnedEntryDesire =
  | { name: string; removed: false; value: unknown }
  | { name: string; removed: true }

/**
 * A parsed native config file, opaque to the executor. Each format strategy
 * decides its own representation (a JSONC document, a TOML value tree, a plain
 * object for the test strategy). The executor only ever hands a `ParsedDocument`
 * back to the same strategy that produced it, so the concrete shape never
 * escapes the strategy boundary.
 */
type ParsedDocument = unknown

/**
 * A format strategy adapts one native config syntax (JSONC, TOML, ...) to the
 * owned-entry executor. It owns every syntax concern; the executor owns the
 * ownership discipline (touch-time re-proof, the post-edit invariant, atomic
 * writes, containment) and calls only these operations.
 *
 * Real strategies (JSONC via jsonc-parser, TOML via smol-toml) are later beads.
 * Tests inject a plain-JSON strategy. Every operation must be pure and
 * fail-closed: `parse` returns `undefined` on unparseable input rather than
 * throwing or returning a partial result, and `applyEntries`/`birthDocument`
 * never touch the filesystem.
 */
type OwnedEntryFormatStrategy = {
  /**
   * Parses file text into an opaque document, or `undefined` when the text is
   * not valid for this format. Fail-closed: an unparseable file declines the
   * whole operation, so a partial or throwing parse is never acceptable.
   */
  parse: (text: string) => ParsedDocument | undefined

  /**
   * The canonical value of the named managed entry within a parsed document, or
   * `undefined` when the entry is absent. "Canonical" means the same normalized
   * representation the caller used to build `OwnedEntryDesire.value`, so
   * `hashCanonicalValue` of this and of the desired value are directly
   * comparable for the touch-time proof.
   */
  extractEntryValue: (doc: ParsedDocument, name: string) => unknown | undefined

  /**
   * Produces new file text with the given entries upserted (name -> canonical
   * value) and removed (by name), preserving all non-managed content. The input
   * text is authoritative; the executor always calls this against freshly-read
   * bytes, never against stale planned text. Whether removing the last entry
   * also drops the now-empty container key (`mcp`/`mcpServers`) is this
   * strategy's decision — the executor only requires that non-managed content
   * survives and the file itself is never deleted.
   */
  applyEntries: (
    text: string,
    upserts: { name: string; value: unknown }[],
    removals: string[],
  ) => string

  /**
   * Builds the initial file text for the no-file case: a user-owned document
   * containing only the given managed entries (plus any format-specific birth
   * scaffolding such as opencode's `$schema`). Composed directly rather than by
   * editing an empty file, so birth-only scaffolding needs no second edit pass.
   */
  birthDocument: (upserts: { name: string; value: unknown }[]) => string

  /**
   * A fresh parsed document representing "no content at all" for this format:
   * the baseline the post-edit invariant compares a birth document against. Made
   * explicit rather than derived from `parse('')` because real parsers may
   * reject empty text; the strategy knows its own empty shape.
   */
  emptyDocument: () => ParsedDocument

  /**
   * A canonically comparable projection of the parsed document with every named
   * managed entry removed. Two documents that differ only in their managed
   * entries must produce residues that `hashCanonicalValue` hashes identically;
   * a change to any non-managed key, sibling entry, or preserved structure must
   * change the residue. This is what the post-edit invariant compares across the
   * splice — the executor never inspects the residue's shape, only its hash.
   */
  residueWithoutEntries: (doc: ParsedDocument, names: string[]) => unknown

  /**
   * The canonical hash of a value. Used for the touch-time proof (does the
   * on-disk entry still hash to the ledger's previous hash?), the residue
   * comparison above, and the ledger records the next bead builds from the
   * returned outcomes. Two values that are semantically equal for this format
   * must hash identically, so a harness re-serialization (reordered keys,
   * dropped comments) does not spuriously divorce.
   */
  hashCanonicalValue: (value: unknown) => string
}

/**
 * One grouped owned-entry operation: every managed entry for a single target
 * file, executed in one read-modify-write. `previousHashes` is the ledger's
 * per-entry proof map (server name -> canonical-value hash) from the prior run;
 * an entry absent from it has never been written by agentplan. `ledgerId` is the
 * stable lock id the outcome-aware ledger record is written under (e.g.
 * `mcpOwnedEntriesLedgerId(surfaceId)`); the producing surface owns the id so
 * apply stays surface-generic and never re-derives it.
 */
type OwnedEntryOperation = {
  ledgerId: string
  rootRelativePath: string
  desiredEntries: OwnedEntryDesire[]
  previousHashes: OwnedEntryHashes
  strategy: OwnedEntryFormatStrategy
}

/**
 * The per-entry result of an owned-entry operation, in the same outcome
 * vocabulary the whole-file executor uses:
 *
 * - `applied`: the entry was written (upserted or spliced out) into the file.
 * - `unchanged`: the entry already matched its desired canonical value (upsert)
 *   or was already absent from the file (removal), so nothing was written for it.
 * - `declined`: the touch-time proof failed — the on-disk entry drifted from the
 *   ledger hash, so it is the user's and was left exactly as found.
 * - `missing`: a removal for an entry that was never in the file, the desired
 *   end state reached another way.
 *
 * The next bead builds the outcome-aware lock from these: only `applied` and
 * `unchanged` entries may be claimed in the per-entry ledger record.
 */
type OwnedEntryResult = 'applied' | 'unchanged' | 'declined' | 'missing'

type OwnedEntryChange = {
  name: string
  result: OwnedEntryResult
  /**
   * Whether this entry's DESIRE was a removal (true) or an upsert (false),
   * copied from the operation so report layers can verb an `applied` outcome
   * correctly ("removed" vs "written") without re-joining against the plan.
   */
  removed: boolean
}

/**
 * What happened to one grouped owned-entry operation. `fileResult` is the
 * file-level verdict:
 *
 * - `applied`: the file was written (at least one entry changed).
 * - `unchanged`: proofs passed but no entry needed a write, so the file was not
 *   touched (mtime preserved).
 * - `declined`: the whole operation was refused before any write — the existing
 *   file did not parse, the post-edit invariant was violated, or a containment
 *   guard refused the path. Zero bytes written; every entry is `declined`.
 * - `missing`: the file did not exist and only removals were desired, so there
 *   was nothing to create; the desired end state already holds.
 *
 * `entries` carries the per-entry verdicts in the operation's desired order.
 * When `fileResult` is `declined`, every entry is `declined` too, so a consumer
 * building the lock can read either level and reach the same "which entries may
 * be claimed" answer.
 */
type OwnedEntryOutcome = {
  rootRelativePath: string
  fileResult: OwnedEntryResult
  entries: OwnedEntryChange[]
}

/**
 * True when the on-disk entry may be replaced or removed: it is absent, or its
 * current canonical value hashes to exactly the previous hash the ledger
 * recorded. A drifted entry (user edited inside it) fails this and stays the
 * user's. An entry with no previous hash may only be claimed when it is absent —
 * writing over an unproven pre-existing entry would clobber a user-authored one.
 */
function entryProofPasses(
  strategy: OwnedEntryFormatStrategy,
  doc: ParsedDocument,
  name: string,
  previousHash: string | undefined,
): boolean {
  const current = strategy.extractEntryValue(doc, name)
  if (current === undefined) return true
  if (previousHash === undefined) return false
  return strategy.hashCanonicalValue(current) === previousHash
}

/**
 * True when the mandatory post-edit invariant holds: the parsed output minus the
 * EDITED entries semantically equals the parsed input minus the same edited
 * entries. Only an entry the executor actually scheduled an edit for (a proven
 * upsert or removal) may legitimately appear, change, or disappear; everything
 * else — user content, cohabiting servers, AND managed entries whose write was
 * declined or skipped — is residue the invariant protects. Subtracting a
 * declined entry here would blind the net to a splicer bug that corrupts the
 * very content the decline promised to leave alone. A violation declines the
 * whole operation, bounding the blast radius to a refused write instead of
 * corrupted user config.
 */
function postEditInvariantHolds(
  strategy: OwnedEntryFormatStrategy,
  inputDoc: ParsedDocument,
  outputDoc: ParsedDocument,
  editedNames: string[],
): boolean {
  const inputResidue = strategy.hashCanonicalValue(
    strategy.residueWithoutEntries(inputDoc, editedNames),
  )
  const outputResidue = strategy.hashCanonicalValue(
    strategy.residueWithoutEntries(outputDoc, editedNames),
  )
  return inputResidue === outputResidue
}

/**
 * Builds the declined outcome for a whole operation: every desired entry is
 * declined, the file is untouched. Used for unparseable input, invariant
 * violations, and containment refusals — the three "touch nothing" verdicts.
 */
function declineWholeOperation(
  operation: OwnedEntryOperation,
): OwnedEntryOutcome {
  return {
    rootRelativePath: operation.rootRelativePath,
    fileResult: 'declined',
    entries: operation.desiredEntries.map((entry) => ({
      name: entry.name,
      result: 'declined',
      removed: entry.removed,
    })),
  }
}

/**
 * Executes one grouped owned-entry operation against the filesystem, matching
 * the whole-file executor's discipline: ownership re-proven per entry at touch
 * time, a single atomic read-modify-write for the whole file, the mandatory
 * post-edit invariant enforced before any bytes land, and the same containment
 * guards (staysWithinRoot + parentRealpathWithinRoot) so a symlinked or escaping
 * path can never redirect the write outside the workspace root.
 *
 * Semantics (design-04 "Write mechanics" / "Post-edit invariant"):
 * - Unparseable existing file: decline the whole operation, zero writes.
 * - Per entry: an upsert or removal applies only when its proof passes; a failed
 *   proof declines THAT entry (its on-disk content stays) while proven siblings
 *   still apply.
 * - File absent + entries to write: create via the strategy's birth document.
 *   File absent + only removals: outcome `missing`, nothing created.
 * - Removing the last managed entry leaves the file otherwise intact; the file
 *   is never deleted and parent directories are never pruned (user-owned tree).
 * - When no proven entry needs an edit, the file is not touched at all, so its
 *   mtime stays truthful.
 */
function executeOwnedEntryOperation(
  operation: OwnedEntryOperation,
  rootDir: string,
): OwnedEntryOutcome {
  const { rootRelativePath, desiredEntries, previousHashes, strategy } =
    operation

  // Containment: a path escaping the root, or reachable only through a symlinked
  // ancestor that redirects outside the root, is refused exactly as the
  // whole-file executor refuses it. Both guards, in the same order.
  const absolutePath = path.join(rootDir, rootRelativePath)
  if (
    !staysWithinRoot(rootDir, rootRelativePath) ||
    !parentRealpathWithinRoot(rootDir, absolutePath)
  ) {
    return declineWholeOperation(operation)
  }

  const existing = readFileState(absolutePath)

  if (existing.state === 'squatter') {
    // A symlink, directory, or special file sits at the path. It is the user's;
    // editing through it (or clobbering it) is never ours to do. Decline whole.
    return declineWholeOperation(operation)
  }

  if (existing.state === 'absent') {
    return executeBirth(operation, absolutePath)
  }

  const existingText = existing.text
  const inputDoc = strategy.parse(existingText)
  // Fail-closed: an unparseable existing file declines the whole surface,
  // touching nothing. The invariant net cannot run without a parsed input.
  if (inputDoc === undefined) {
    return declineWholeOperation(operation)
  }

  // Touch-time re-proof per entry, with the whole-file self-heal reimplemented
  // per entry (design-04 "Proofs are semantic"): an on-disk entry that already
  // equals the desired canonical value is ADOPTED as unchanged even without a
  // previous hash, so a crash between file write and lock write does not divorce.
  // Only after that self-heal does a failed proof decline the entry.
  const upserts: { name: string; value: unknown }[] = []
  const removals: string[] = []
  const changes: OwnedEntryChange[] = []

  for (const desire of desiredEntries) {
    const current = strategy.extractEntryValue(inputDoc, desire.name)
    const currentHash =
      current === undefined ? undefined : strategy.hashCanonicalValue(current)

    // Self-heal adoption: an upsert whose on-disk value already equals the
    // desired canonical value needs no write and no proof — it is already our
    // output. Reported unchanged, kept out of the edit set. This is the per-entry
    // analogue of the whole-file "adopt byte-identical content" branch.
    if (
      !desire.removed &&
      currentHash !== undefined &&
      currentHash === strategy.hashCanonicalValue(desire.value)
    ) {
      changes.push({ name: desire.name, result: 'unchanged', removed: false })
      continue
    }

    const previousHash = previousHashes[desire.name]
    const proven = entryProofPasses(
      strategy,
      inputDoc,
      desire.name,
      previousHash,
    )
    if (!proven) {
      // The on-disk entry drifted from the ledger hash (or is a user-authored
      // entry we never wrote): it is the user's and stays exactly as found.
      changes.push({
        name: desire.name,
        result: 'declined',
        removed: desire.removed,
      })
      continue
    }

    if (desire.removed) {
      if (current === undefined) {
        // Nothing to remove: the desired end state already holds.
        changes.push({ name: desire.name, result: 'missing', removed: true })
        continue
      }
      removals.push(desire.name)
      changes.push({ name: desire.name, result: 'applied', removed: true })
      continue
    }

    upserts.push({ name: desire.name, value: desire.value })
    changes.push({ name: desire.name, result: 'applied', removed: false })
  }

  // No proven change: leave the file untouched so its mtime stays truthful.
  if (upserts.length === 0 && removals.length === 0) {
    return {
      rootRelativePath,
      fileResult: 'unchanged',
      entries: changes,
    }
  }

  const outputText = strategy.applyEntries(existingText, upserts, removals)

  // Three checks before any bytes land, each a splicer-bug net that declines
  // the whole operation and leaves the file exactly as found:
  // 1. The output must re-parse (an unparseable splice is corruption).
  // 2. Every scheduled edit must have LANDED: each upsert extracts to its
  //    desired canonical hash, each removal extracts to absent. Without this a
  //    no-op splicer would return 'applied' outcomes for entries that never
  //    reached disk, and the next bead's lock would claim them.
  // 3. The residue minus the EDITED names must be untouched (the post-edit
  //    invariant). Declined and unchanged entries are part of that protected
  //    residue, not subtracted from it.
  const outputDoc = strategy.parse(outputText)
  if (
    outputDoc === undefined ||
    !scheduledEditsLanded(strategy, outputDoc, upserts, removals) ||
    !postEditInvariantHolds(strategy, inputDoc, outputDoc, [
      ...upserts.map((edit) => edit.name),
      ...removals,
    ])
  ) {
    return declineWholeOperation(operation)
  }

  // No byte-identical branch is needed here: a verified nonempty edit set
  // implies the output differs semantically from the input (an upsert was
  // scheduled only because the on-disk value differed, a removal only because
  // the entry was present), and identical bytes parse to identical extractions,
  // so a byte-identical output would have failed check 2 above and declined.
  writeAtomic(absolutePath, outputText)
  return {
    rootRelativePath,
    fileResult: 'applied',
    entries: changes,
  }
}

/**
 * True when every scheduled edit is observable in the spliced output: each
 * upsert's entry extracts to exactly the desired canonical value, and each
 * removal's entry is absent. This is the executor's edit-set postcondition —
 * the outcome may only say `applied` for content that is provably on its way to
 * disk, because the outcome-aware lock claims entries from these results.
 */
function scheduledEditsLanded(
  strategy: OwnedEntryFormatStrategy,
  outputDoc: ParsedDocument,
  upserts: { name: string; value: unknown }[],
  removals: string[],
): boolean {
  for (const { name, value } of upserts) {
    const landed = strategy.extractEntryValue(outputDoc, name)
    if (
      landed === undefined ||
      strategy.hashCanonicalValue(landed) !== strategy.hashCanonicalValue(value)
    ) {
      return false
    }
  }
  for (const name of removals) {
    if (strategy.extractEntryValue(outputDoc, name) !== undefined) {
      return false
    }
  }
  return true
}

/**
 * The no-file case. With entries to write, compose the birth document directly
 * and create the file (still subject to the edit-landed postcondition and the
 * post-edit invariant against the strategy's empty-document baseline, so a birth
 * builder that omits an entry or emits non-managed junk is refused). With only
 * removals, there is nothing to create: report every entry `missing`.
 */
function executeBirth(
  operation: OwnedEntryOperation,
  absolutePath: string,
): OwnedEntryOutcome {
  const { rootRelativePath, desiredEntries, strategy } = operation
  const upserts = desiredEntries.filter(
    (entry): entry is Extract<OwnedEntryDesire, { removed: false }> =>
      !entry.removed,
  )

  if (upserts.length === 0) {
    // Only removals against a non-existent file: the desired end state holds.
    return {
      rootRelativePath,
      fileResult: 'missing',
      entries: desiredEntries.map((entry) => ({
        name: entry.name,
        result: 'missing',
        removed: entry.removed,
      })),
    }
  }

  // A non-directory squatting on the parent path (e.g. a regular file where
  // `.gemini` should be a directory) means the config's home cannot exist; the
  // squatter is the user's. Mirrors the whole-file executor's parent check —
  // without it the mkdirSync below would throw instead of declining.
  const parentDir = path.dirname(absolutePath)
  if (fs.existsSync(parentDir) && !fs.statSync(parentDir).isDirectory()) {
    return declineWholeOperation(operation)
  }

  const birthUpserts = upserts.map((entry) => ({
    name: entry.name,
    value: entry.value,
  }))
  const birthText = strategy.birthDocument(birthUpserts)

  // The birth document gets the same three nets as an edit, against the
  // strategy's explicit empty-document baseline: it must parse, every upserted
  // entry must have landed in it, and its residue minus the upserted names must
  // equal the empty baseline's residue — a birth builder is not licensed to
  // invent non-managed content beyond format-neutral scaffolding the strategy
  // itself treats as residue-free. Any violation declines, zero writes.
  const birthDoc = strategy.parse(birthText)
  if (
    birthDoc === undefined ||
    !scheduledEditsLanded(strategy, birthDoc, birthUpserts, []) ||
    !postEditInvariantHolds(
      strategy,
      strategy.emptyDocument(),
      birthDoc,
      birthUpserts.map((entry) => entry.name),
    )
  ) {
    return declineWholeOperation(operation)
  }

  fs.mkdirSync(parentDir, { recursive: true })
  writeAtomic(absolutePath, birthText)
  return {
    rootRelativePath,
    fileResult: 'applied',
    entries: desiredEntries.map((entry) => ({
      name: entry.name,
      // A removal desired at birth had nothing to remove; everything else was
      // written into the newborn file.
      result: entry.removed ? 'missing' : 'applied',
      removed: entry.removed,
    })),
  }
}

/**
 * The disk state at the target path, discriminated so the executor can tell
 * three cases apart: a real regular file to edit, nothing (route to birth), or a
 * squatter (symlink, directory, special file) that is the user's and must
 * decline the whole operation. Uses lstat so a symlink is NOT followed — a user
 * who replaced the config with a symlink keeps it, never edited through.
 */
type FileState =
  | { state: 'file'; text: string }
  | { state: 'absent' }
  | { state: 'squatter' }

function readFileState(absolutePath: string): FileState {
  let stats: fs.Stats
  try {
    stats = fs.lstatSync(absolutePath)
  } catch {
    return { state: 'absent' }
  }
  if (!stats.isFile()) {
    return { state: 'squatter' }
  }
  return { state: 'file', text: fs.readFileSync(absolutePath, 'utf8') }
}

/**
 * Builds the outcome-aware ledger record for one executed owned-entry
 * operation, or `undefined` when zero entries are claimable (the whole record
 * is then omitted from the lock, never written empty).
 *
 * This is the design-04 "outcome-aware lock" rule, the per-entry analogue of
 * the skills runtime's declined-op filter: an entry may be claimed only when its
 * write was `applied` or already matched (`unchanged`). A `declined` entry is
 * the user's (touch-time drift), a `missing`/removed entry is not present, and a
 * `declined` fileResult claims nothing at all — so none of those reach the
 * ledger, and a stale lock never mis-claims a file agentplan did not write. The
 * claimed hash is the DESIRED canonical value's hash (what is now on disk for an
 * applied upsert, or already there for an unchanged one), computed via the
 * operation's own strategy so it matches the touch-time proof next run reads.
 *
 * Removals never contribute a hash: an `applied` removal spliced the entry out,
 * so there is nothing on disk to prove ownership of. `serializeOwnedEntryRecord`
 * sorts the entries for a deterministic, diff-clean lock.
 */
function buildOwnedEntryLedgerRecord(
  operation: OwnedEntryOperation,
  outcome: OwnedEntryOutcome,
): OwnedEntryArtifact | undefined {
  const { strategy } = operation
  const desiredValueByName = new Map(
    operation.desiredEntries
      .filter(
        (entry): entry is Extract<OwnedEntryDesire, { removed: false }> =>
          !entry.removed,
      )
      .map((entry) => [entry.name, entry.value]),
  )

  const entries: OwnedEntryHashes = {}
  for (const change of outcome.entries) {
    if (change.result !== 'applied' && change.result !== 'unchanged') continue
    // Only a still-present entry (a proven upsert) has a value to hash; an
    // applied removal reports 'applied' but left nothing on disk to claim.
    if (!desiredValueByName.has(change.name)) continue
    entries[change.name] = strategy.hashCanonicalValue(
      desiredValueByName.get(change.name),
    )
  }

  if (Object.keys(entries).length === 0) return undefined

  return serializeOwnedEntryRecord({
    id: operation.ledgerId,
    path: operation.rootRelativePath,
    entries,
  })
}

export {
  buildOwnedEntryLedgerRecord,
  declineWholeOperation,
  entryProofPasses,
  executeOwnedEntryOperation,
  postEditInvariantHolds,
}
export type {
  OwnedEntryChange,
  OwnedEntryDesire,
  OwnedEntryFormatStrategy,
  OwnedEntryOperation,
  OwnedEntryOutcome,
  OwnedEntryResult,
  ParsedDocument,
}
