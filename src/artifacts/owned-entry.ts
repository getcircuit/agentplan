import fs from 'node:fs'
import path from 'node:path'

import { canonicalizeRootRelativePath } from '../paths.ts'
import { writeAtomic } from '../write-atomic.ts'
import type { OwnedEntryHashes, OwnedEntryArtifact } from './ledger.ts'
import { serializeOwnedEntryRecord } from './ledger.ts'
import {
  directoryCanExist,
  parentRealpathWithinRoot,
  staysWithinRoot,
} from './materialize.ts'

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
 * Production strategies use JSONC via jsonc-parser and TOML via smol-toml.
 * Tests also inject a plain-JSON strategy. Every operation must be pure and
 * fail-closed: `parse` returns `undefined` on unparseable input rather than
 * throwing or returning a partial result, and `applyEntries`/`birthDocument`
 * never touch the filesystem.
 */
type OwnedEntryFormatStrategy = {
  /**
   * The container the managed entries live under, as a path of top-level keys
   * from the document root. `['mcpServers']` / `['mcp']` / `['mcp_servers']` for
   * an MCP surface (its entries are members of that one key); `[]` for a settings
   * surface (its entries ARE the document's top-level keys). Exposed so the
   * cross-op disjointness check can compute an operation's TOP-LEVEL footprint —
   * a nested container occupies exactly its first segment, a root container
   * occupies each managed entry name — and let two ops co-host one file only when
   * those footprints are disjoint. Read-only; the same value passed to
   * the strategy factory, so it is the single source of truth for placement and
   * cannot drift from what `applyEntries`/`extractEntryValue` actually edit.
   */
  containerPath: string[]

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

  /** Distinguishes a legacy entry or ambiguous name from a current entry. */
  entryPlacement?: (
    doc: ParsedDocument,
    name: string,
  ) => 'previous' | 'conflict' | 'current'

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
   * comparison above, and the ledger records built from the
   * returned outcomes. Two values that are semantically equal for this format
   * must hash identically, so a harness re-serialization (reordered keys,
   * dropped comments) does not spuriously divorce.
   */
  hashCanonicalValue: (value: unknown) => string

  /**
   * Surgical, path-level splice primitives for the element-level array
   * merge. A strategy that can edit a value at an EXACT document
   * path while preserving all surrounding user content and COMMENTS (the JSONC
   * strategy, via position-aware `modify`) provides these. A strategy without
   * position-aware path editing (the TOML strategy this phase) OMITS them, so the
   * settings merge routes its files through the whole-value `applyEntries` path
   * instead. Present here on the shared strategy — not a settings-only type — so
   * the settings merge can ask "can this format splice surgically?" without
   * knowing the format, and a future TOML surgical splicer flips the routing by
   * simply supplying this field.
   */
  splice?: OwnedEntrySplice
}

/**
 * The surgical path-level edit primitives the array-merge write path uses to
 * splice array elements (and scalar leaves) at an EXACT document path, preserving
 * the user's untouched element nodes and their comments. This is the layering
 * boundary the settings merge edits through: it never reaches into the vendored
 * jsonc-parser, it asks the strategy to "set value at path", "remove at path",
 * "remove array element at path index", or "append array element at path".
 *
 * Every primitive takes the CURRENT file text and returns NEW text with one edit
 * applied. `path` is an ABSOLUTE document path from the root (a settings surface's
 * container IS the root, so its leaf paths are absolute). Each call re-parses the
 * text it is handed and recomputes positions, so a caller applies a sequence of
 * edits by threading the returned text into the next call. A malformed path (a
 * segment against the wrong node kind) may throw; the caller nets and declines.
 */
type OwnedEntrySplice = {
  /**
   * Set (create or replace) the value at `path`, creating any missing
   * intermediate objects along the way. Used to CREATE an absent array leaf with
   * its whole merged value (no user content to preserve there) and to write a
   * scalar leaf.
   */
  setValueAtPath: (text: string, path: string[], value: unknown) => string

  /** Remove the value at `path` (deleting its key from the parent object). */
  removeValueAtPath: (text: string, path: string[]) => string

  /**
   * Remove the element at `index` from the array at `path`, leaving every other
   * element node (and the surrounding array, even when it empties) intact.
   */
  removeArrayElementAtPath: (
    text: string,
    path: string[],
    index: number,
  ) => string

  /** Append `value` as a new element at the END of the array at `path`. */
  appendArrayElementAtPath: (
    text: string,
    path: string[],
    value: unknown,
  ) => string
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
 * The outcome-aware lock is built from these: only `applied` and
 * `unchanged` entries may be claimed in the per-entry ledger record.
 */
type OwnedEntryResult = 'applied' | 'unchanged' | 'declined' | 'missing'

type OwnedEntryChange = {
  name: string
  result: OwnedEntryResult
  /** Explains a refusal that is not caused by a changed value. */
  reason?: 'location-conflict'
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
  if (strategy.entryPlacement?.(doc, name) === 'conflict') return false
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

/** What one operation computes against a working text: its outcome and the text
 * the NEXT operation on the same file should see. `nextContent` is `null` only when
 * the file does not exist and this operation left it that way (a decline, or a
 * removal-only birth). */
type OwnedEntryEdit = {
  outcome: OwnedEntryOutcome
  nextContent: string | null
}

/**
 * The pure heart of one owned-entry operation: given the file's CURRENT content
 * (a string, or `null` when the file does not exist) it computes the operation's
 * outcome and the NEXT content, TOUCHING NOTHING on disk. Chaining several
 * owned-entry operations on one co-hosted file (one containing-file write per
 * apply) is exactly folding this — thread each returned `nextContent`
 * into the next operation's `currentContent`, then write once at the end. This is
 * equivalent to the old write-then-reread path because a legitimate edit returns
 * exactly the bytes `strategy.applyEntries` produced, which is precisely what the
 * next operation used to re-read off disk.
 *
 * Guarantees that keep in-memory chaining byte-identical to successive writes:
 * - A declined or unchanged operation returns `nextContent === currentContent`,
 *   so it never perturbs the text the next operation sees.
 * - An applied edit returns the spliced text verbatim; an applied birth returns
 *   the birth document verbatim.
 *
 * `canBirth` gates the no-file birth path with the one filesystem fact the pure
 * step cannot see: whether the target's parent path is free to become a directory
 * (a regular file squatting where `.gemini/` should be means the config has no
 * home, so a birth-with-upserts declines, mirroring the whole-file executor's
 * parent check). It is irrelevant when the file already exists.
 *
 * Semantics:
 * - Unparseable existing file: decline the whole operation, `nextContent` unchanged.
 * - Per entry: an upsert or removal applies only when its proof passes; a failed
 *   proof declines THAT entry (its on-disk content stays) while proven siblings
 *   still apply.
 * - File absent + entries to write: birth the strategy's document.
 *   File absent + only removals: outcome `missing`, nothing born.
 * - When no proven entry needs an edit, `nextContent` equals the input, so the
 *   coordinator writes nothing and the file's mtime stays truthful.
 */
function computeOwnedEntryEdit(
  operation: OwnedEntryOperation,
  currentContent: string | null,
  canBirth: boolean,
): OwnedEntryEdit {
  return currentContent === null
    ? computeBirth(operation, canBirth)
    : computeEdit(operation, currentContent)
}

/**
 * The no-file case, pure. With entries to write, compose the birth document
 * directly (still subject to the edit-landed postcondition and the post-edit
 * invariant against the strategy's empty-document baseline, so a birth builder
 * that omits an entry or emits non-managed junk is refused). With only removals,
 * there is nothing to create: report every entry `missing`. `canBirth` false (a
 * regular file squats on the parent path) declines a birth-with-upserts.
 */
function computeBirth(
  operation: OwnedEntryOperation,
  canBirth: boolean,
): OwnedEntryEdit {
  const { rootRelativePath, desiredEntries, strategy } = operation
  const upserts = desiredEntries.filter(
    (entry): entry is Extract<OwnedEntryDesire, { removed: false }> =>
      !entry.removed,
  )

  if (upserts.length === 0) {
    // Only removals against a non-existent file: the desired end state holds.
    return {
      outcome: {
        rootRelativePath,
        fileResult: 'missing',
        entries: desiredEntries.map((entry) => ({
          name: entry.name,
          result: 'missing',
          removed: entry.removed,
        })),
      },
      nextContent: null,
    }
  }

  if (!canBirth) {
    return { outcome: declineWholeOperation(operation), nextContent: null }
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
    return { outcome: declineWholeOperation(operation), nextContent: null }
  }

  return {
    outcome: {
      rootRelativePath,
      fileResult: 'applied',
      entries: desiredEntries.map((entry) => ({
        name: entry.name,
        // A removal desired at birth had nothing to remove; everything else was
        // written into the newborn file.
        result: entry.removed ? 'missing' : 'applied',
        removed: entry.removed,
      })),
    },
    nextContent: birthText,
  }
}

/** The file-exists case, pure: parse, re-prove each entry, splice, and net the
 * splice against the three post-edit checks. Returns the spliced text as
 * `nextContent` when it applies, otherwise the input text unchanged. */
function computeEdit(
  operation: OwnedEntryOperation,
  existingText: string,
): OwnedEntryEdit {
  const { rootRelativePath, desiredEntries, previousHashes, strategy } =
    operation

  const inputDoc = strategy.parse(existingText)
  // Fail-closed: an unparseable existing file declines the whole surface,
  // touching nothing. The invariant net cannot run without a parsed input.
  if (inputDoc === undefined) {
    return {
      outcome: declineWholeOperation(operation),
      nextContent: existingText,
    }
  }

  // Touch-time re-proof per entry, PROVENANCE FIRST (the same
  // squatter-protection-over-crash-recovery choice harness files make). An
  // entry is agentplan's to touch ONLY when it can
  // PROVE it wrote the current on-disk value: the entry is absent, or its
  // canonical value hashes to the ledger's previous hash. Semantic value-equality
  // proves CONTINUED ownership (what we wrote is still there), NEVER INITIAL
  // ownership (that we wrote it), so it can never license a claim on its own — a
  // user's pre-existing entry that coincidentally equals the desired value is the
  // user's, and adopting it would let a later declaration REMOVE their data.
  const upserts: { name: string; value: unknown }[] = []
  const removals: string[] = []
  const changes: OwnedEntryChange[] = []

  for (const desire of desiredEntries) {
    const current = strategy.extractEntryValue(inputDoc, desire.name)
    const currentHash =
      current === undefined ? undefined : strategy.hashCanonicalValue(current)

    const proven = entryProofPasses(
      strategy,
      inputDoc,
      desire.name,
      previousHashes[desire.name],
    )
    if (!proven) {
      // No provenance: the on-disk entry is the user's — a drifted entry, an
      // unrecorded squatter (even one whose value coincidentally equals ours),
      // or a crash-before-lock entry we can no longer prove is ours. Decline it
      // and leave it exactly as found; a proven sibling still applies.
      changes.push({
        name: desire.name,
        result: 'declined',
        removed: desire.removed,
        ...(strategy.entryPlacement?.(inputDoc, desire.name) === 'conflict'
          ? { reason: 'location-conflict' }
          : {}),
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

    // Proven upsert whose on-disk value already equals the desired canonical
    // value needs no write: reported unchanged, kept out of the edit set. This is
    // the self-heal optimization, now GATED on provenance — it only skips the
    // no-op rewrite for an entry we already proved we own (including the
    // proven crash-before-lock case: a previous hash that still matches the
    // on-disk value), never adopts an unproven one.
    if (
      currentHash !== undefined &&
      currentHash === strategy.hashCanonicalValue(desire.value) &&
      strategy.entryPlacement?.(inputDoc, desire.name) !== 'previous'
    ) {
      changes.push({ name: desire.name, result: 'unchanged', removed: false })
      continue
    }

    upserts.push({ name: desire.name, value: desire.value })
    changes.push({ name: desire.name, result: 'applied', removed: false })
  }

  // No proven change: leave the file untouched so its mtime stays truthful.
  if (upserts.length === 0 && removals.length === 0) {
    return {
      outcome: { rootRelativePath, fileResult: 'unchanged', entries: changes },
      nextContent: existingText,
    }
  }

  const outputText = strategy.applyEntries(existingText, upserts, removals)

  // Three checks before any bytes land, each a splicer-bug net that declines
  // the whole operation and leaves the file exactly as found:
  // 1. The output must re-parse (an unparseable splice is corruption).
  // 2. Every scheduled edit must have LANDED: each upsert extracts to its
  //    desired canonical hash, each removal extracts to absent. Without this a
  //    no-op splicer would return 'applied' outcomes for entries that never
  //    reached disk, and the lock would claim them.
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
    return {
      outcome: declineWholeOperation(operation),
      nextContent: existingText,
    }
  }

  // No byte-identical branch is needed here: a verified nonempty edit set
  // implies the output differs semantically from the input (an upsert was
  // scheduled only because the on-disk value differed, a removal only because
  // the entry was present), and identical bytes parse to identical extractions,
  // so a byte-identical output would have failed check 2 above and declined.
  return {
    outcome: { rootRelativePath, fileResult: 'applied', entries: changes },
    nextContent: outputText,
  }
}

/**
 * Executes every owned-entry operation targeting ONE file in a single containing-
 * file write, never independent edits against successively stale text. All
 * `operations` must target the same physical file; the caller
 * groups them. The file is read once, the pure edits are folded in order (each
 * operation sees the previous one's in-memory result — exactly the text it used to
 * re-read off disk in the old two-write path), and the final text is written at
 * most once, only when it differs from what was read. A crash before that single
 * write leaves the file exactly as found, so a co-hosted file can never be left
 * half-materialized between two operations.
 *
 * The whole-file executor's discipline is preserved: the containment guards
 * (staysWithinRoot + parentRealpathWithinRoot) and the squatter check run once for
 * the shared path, and each operation re-proves ownership per entry and nets its
 * splice against the post-edit invariant inside `computeOwnedEntryEdit`. Parent
 * directories are never pruned (the containing tree is user-owned).
 *
 * All operations MUST target the same physical file; a guard canonicalizes each
 * one's `rootRelativePath` and THROWS on a mismatch. The apply.ts caller groups
 * by file so this never fires in the real flow, but the function is exported: a
 * mistaken caller passing mixed-file operations would otherwise fold them all
 * against `operations[0]`'s file — silently editing the first file with the
 * others' content and never touching theirs. That is a programming error, so it
 * fails loud rather than corrupting config.
 *
 * Two intentional semantic differences from the old per-operation sequential path:
 *
 * - **All-or-nothing on a strategy THROW.** The group computes every op's edit in
 *   memory, then writes once. Strategies are fail-CLOSED (they must return
 *   `undefined` on bad input, never throw); if a strategy callback nonetheless
 *   THROWS — a contract violation — the whole group's write is skipped and the
 *   file is left exactly as read. This DIFFERS from the old path, which could
 *   have committed op1's write before op2 threw. All-or-nothing is safer (no
 *   half-materialized co-hosted file) and only differs on a should-never-happen
 *   throw; the normal fail-closed DECLINE path still lands op1's edit and
 *   declines op2's.
 * - **Touch-time proof is at group-read-time; concurrent external mutation
 *   mid-run is out of scope.** The file is read ONCE per apply and every op is
 *   proved against that working text. agentplan holds no file lock and does not
 *   guarantee safety against ANOTHER process mutating the same file DURING a
 *   generate run (the old two-write path only protected that sub-window
 *   incidentally). Between-RUN drift is still fully protected by the per-entry
 *   touch-time proof — that is unchanged.
 */
function executeOwnedEntryOperationsForFile(
  operations: OwnedEntryOperation[],
  rootDir: string,
): OwnedEntryOutcome[] {
  return executeFileSteps(
    operations.map((operation) => ({
      rootRelativePath: operation.rootRelativePath,
      declined: () => declineWholeOperation(operation),
      compute: (content: string | null, canBirth: boolean) => {
        const edit = computeOwnedEntryEdit(operation, content, canBirth)
        return { payload: edit.outcome, nextContent: edit.nextContent }
      },
    })),
    rootDir,
  )
}

/**
 * One pure per-file edit step in a `executeFileSteps` fold. Generic over the
 * payload `P` the step reports out, so heterogeneous steps can co-host one file:
 * a whole-value owned-entry step reports an `OwnedEntryOutcome`, while the
 * settings array-merge step reports its own richer result. `compute`
 * threads the file content forward (returning the NEXT content the following step
 * sees), and `declined` is the payload used when the file is untouchable (a
 * containment or squatter refusal) so no step's compute is even called.
 */
type FileStep<P> = {
  rootRelativePath: string
  declined: () => P
  compute: (
    currentContent: string | null,
    canBirth: boolean,
  ) => { payload: P; nextContent: string | null }
}

/**
 * Executes a set of heterogeneous pure edit steps against ONE file in a single
 * read-modify-write (one containing-file write per apply), returning
 * each step's payload in order. This is the generalization of the owned-entry
 * file coordinator: the file is read once, each step folds in order (seeing the
 * previous step's in-memory result), and the final text is written at most once,
 * only when it differs from what was read. All steps MUST target the same physical
 * file; a guard canonicalizes each path and THROWS on a mismatch, since the fold
 * edits `steps[0]`'s file with every step's content — a mixed-file group would
 * clobber the wrong file. The containment guards (staysWithinRoot +
 * parentRealpathWithinRoot) and the squatter check run once for the shared path;
 * each step re-proves its own ownership inside `compute`.
 */
function executeFileSteps<P>(
  steps: FileStep<P>[],
  rootDir: string,
  { dryRun = false }: { dryRun?: boolean } = {},
): P[] {
  if (steps.length === 0) return []

  // Every step targets the same physical file, so the path-level guards and reads
  // are done once for the shared path.
  const { rootRelativePath } = steps[0]

  // Fail loud on a mixed-file group: the fold below edits steps[0]'s file with
  // every step's content, so a stray different-target step would clobber the wrong
  // file. Canonicalize (folding `./`, `//`, and `.` aliases) so two spellings of
  // one path do not read as a mismatch.
  const canonicalTarget = canonicalizeRootRelativePath(rootRelativePath)
  for (const step of steps) {
    if (
      canonicalizeRootRelativePath(step.rootRelativePath) !== canonicalTarget
    ) {
      throw new Error(
        'executeFileSteps requires all steps to target one file, but got ' +
          `"${rootRelativePath}" and "${step.rootRelativePath}"`,
      )
    }
  }

  const absolutePath = path.join(rootDir, rootRelativePath)

  // Containment: a path escaping the root, or reachable only through a symlinked
  // ancestor that redirects outside the root, is refused exactly as the whole-file
  // executor refuses it. Both guards, in the same order. Every step declines.
  if (
    !staysWithinRoot(rootDir, rootRelativePath) ||
    !parentRealpathWithinRoot(rootDir, absolutePath)
  ) {
    return steps.map((step) => step.declined())
  }

  const existing = readFileState(absolutePath)

  if (existing.state === 'squatter') {
    // A symlink, directory, or special file sits at the path. It is the user's;
    // editing through it (or clobbering it) is never ours to do. Decline whole.
    return steps.map((step) => step.declined())
  }

  const initialContent = existing.state === 'file' ? existing.text : null
  // The parent-path check the pure birth step cannot make for itself: only
  // relevant when the file is absent and a step wants to birth it.
  const canBirth =
    initialContent !== null || directoryCanExist(path.dirname(absolutePath))

  // A dry run folds the same steps and returns the same payloads, and only
  // skips the final write, so it reports exactly what a real run would do.
  let content = initialContent
  const payloads: P[] = []
  for (const step of steps) {
    const result = step.compute(content, canBirth)
    payloads.push(result.payload)
    content = result.nextContent
  }

  // One atomic write for the whole file, only when the folded text differs from
  // what was read. Birthing a new file creates its parent tree first, matching the
  // old per-operation birth. An all-declined / all-unchanged run writes nothing,
  // so the file's mtime stays truthful.
  if (!dryRun && content !== null && content !== initialContent) {
    if (initialContent === null) {
      fs.mkdirSync(path.dirname(absolutePath), { recursive: true })
    }
    writeAtomic(absolutePath, content)
  }

  return payloads
}

/**
 * Executes one grouped owned-entry operation against the filesystem. A thin
 * wrapper over the file coordinator with a one-element group, so a single-op
 * caller (clean, doctor, tests) is byte-for-byte identical to a co-hosted file's
 * first (and only) operation. Matches the whole-file executor's discipline:
 * ownership re-proven per entry at touch time, one atomic write for the whole
 * file, the mandatory post-edit invariant before any bytes land, and the same
 * containment guards.
 *
 * Semantics:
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
  return executeOwnedEntryOperationsForFile([operation], rootDir)[0]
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
    const placement = strategy.entryPlacement?.(outputDoc, name)
    if (
      landed === undefined ||
      (placement !== undefined && placement !== 'current') ||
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
 * This is the outcome-aware lock rule, the per-entry analogue of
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
  options?: { retainOnFileDecline: boolean },
): OwnedEntryArtifact | undefined {
  if (options?.retainOnFileDecline && outcome.fileResult === 'declined') {
    if (Object.keys(operation.previousHashes).length === 0) return undefined
    return serializeOwnedEntryRecord({
      id: operation.ledgerId,
      path: operation.rootRelativePath,
      entries: operation.previousHashes,
    })
  }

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
  computeOwnedEntryEdit,
  declineWholeOperation,
  entryProofPasses,
  executeFileSteps,
  executeOwnedEntryOperation,
  executeOwnedEntryOperationsForFile,
  postEditInvariantHolds,
}
export type {
  FileStep,
  OwnedEntryChange,
  OwnedEntryEdit,
  OwnedEntryDesire,
  OwnedEntryFormatStrategy,
  OwnedEntryOperation,
  OwnedEntryOutcome,
  OwnedEntryResult,
  OwnedEntrySplice,
  ParsedDocument,
}
