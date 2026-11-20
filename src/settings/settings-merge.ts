// The settings-LOCAL array-element merge executor (design-08). An owned settings
// key whose value CONTAINS an array no longer rides the whole-value owned-entry
// path (`computeEdit`), which would own the whole array and clobber elements the
// user appended. It routes here instead: the file is read fresh, the desired
// value is deep-walked, each ARRAY leaf is reconciled element-by-element against
// agentplan's prior ownership (the pure `reconcileArray` core), each scalar leaf
// is proof-checked like a key, and the merged value is spliced back through the
// SAME format strategy the whole-value path uses. Ownership that cannot be proven
// is declined and reported, never guessed.
//
// This module is deliberately settings-local: it reuses the shared strategy
// (`applyEntries`, `parse`, `extractEntryValue`, the post-edit invariant) but
// never changes the shared `computeEdit`, so the MCP and custom-agent owned-entry
// paths are byte-for-byte unaffected. Its operations fold into the same
// per-file coordinator (`executeFileSteps`) as the whole-value settings op, so a
// co-hosted file — an array-free key AND an array-containing key — still lands in
// ONE read-modify-write.

import { reconcileArray } from './array-merge.ts'
import type { ArrayMergeReason } from './array-merge.ts'
import { hashCanonicalValue } from '../artifacts/canonical-value.ts'
import { serializeOwnedArrayEntryRecord } from '../artifacts/ledger.ts'
import type {
  OwnedArrayArtifact,
  OwnedArrayEntryPaths,
} from '../artifacts/ledger.ts'
import { postEditInvariantHolds } from '../artifacts/owned-entry.ts'
import type {
  OwnedEntryChange,
  OwnedEntryFormatStrategy,
  OwnedEntryOutcome,
  OwnedEntrySplice,
  ParsedDocument,
} from '../artifacts/owned-entry.ts'
import { warning } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { isPlainObject } from '../validation.ts'

/**
 * One array element the merge preserved and left to the user instead of merging,
 * carrying the full provenance design-08's structured diagnostic prescribes:
 * `key` is the owned TOP-LEVEL settings key, `path` is the JSON path of the array
 * leaf inside it, `reason` is the closed enum, `owned` is the hashes agentplan
 * owns at that path, and `conflict` is the specific element left alone.
 */
type SettingsArrayDeclined = {
  key: string
  path: string[]
  reason: ArrayMergeReason
  owned: string[]
  conflict: unknown
}

/** One array-containing top-level key the merge op wants to reconcile. */
type SettingsMergeDesire = { key: string; value: unknown }

/**
 * One grouped array-merge operation: every array-containing owned key for a
 * single target file, reconciled in one read-modify-write. `previousArrays` is
 * the prior `settings-array:<id>` record's per-path element hashes (empty for a
 * first run or a migrated key). `ledgerId` is the stable lock id the outcome
 * record is written under; `surfaceId` tags the outcome for the report. The
 * `strategy` is the SAME root-container strategy the whole-value settings op uses,
 * so the merged value is spliced with the file's real format.
 */
type SettingsMergeOperation = {
  ledgerId: string
  surfaceId: string
  rootRelativePath: string
  strategy: OwnedEntryFormatStrategy
  desired: SettingsMergeDesire[]
  previousArrays: OwnedArrayEntryPaths
}

/**
 * What one array-merge operation computes against a working text: the per-key
 * outcome (in the owned-entry vocabulary so it rides the shared settings report
 * path), the new `settings-array:<id>` lock record, the disputed elements left to
 * the user, and the NEXT content the following op on the same file should see.
 */
type SettingsMergeEdit = {
  outcome: OwnedEntryOutcome
  record: OwnedArrayArtifact | undefined
  declined: SettingsArrayDeclined[]
  /**
   * The owned top-level keys this op DECLINED because rewriting them would
   * re-serialize a TOML datetime (a `Date`/`TomlDate`) and lose its precision or
   * offset (design-08 fail-closed). Each is surfaced as a
   * `settings-array-merge-datetime-unsupported` WARNING; the key is never
   * rewritten, so the user's datetime survives byte-for-byte. Empty in the common
   * case (no owned key touches a datetime).
   */
  datetimeDeclined: string[]
  nextContent: string | null
  /**
   * True when `record` was computed against a PARSED document — a successful edit,
   * a birth, or a post-parse decline that re-proved ownership on disk — so `record`
   * is AUTHORITATIVE and a consumer may persist it in place of the prior claim.
   * False ONLY for an UNINSPECTED decline (an unparseable file, a containment
   * refusal, or a squatter), where `record` retained nothing because agentplan
   * could not read the file: the prior claim must be left as found (fail-closed),
   * never overwritten with this empty record. `clean` reads this to decide whether
   * to rewrite a surface's `settings-array:<id>` lock record with `record` (parsed
   * decline: BLOCKER-2 fix) or keep the prior one (uninspected: fail-closed).
   */
  reproven: boolean
}

/** A sentinel returned by {@link stripNode} for an owned scalar leaf to delete. */
const REMOVE_LEAF = Symbol('remove-leaf')

/** The canonical string key for one JSON path, e.g. `["permissions","allow"]`. */
function pathKey(path: string[]): string {
  return JSON.stringify(path)
}

/**
 * The distinct TOP-LEVEL keys named by a prior array record's path keys. The
 * ledger parser only admits canonical `JSON.stringify([...])` keys, so this
 * normally sees valid arrays; the parse is still guarded so a malformed key that
 * ever reached here can never throw (it is skipped, naming no key).
 */
function priorTopLevelKeys(previousArrays: OwnedArrayEntryPaths): string[] {
  const keys = new Set<string>()
  for (const key of Object.keys(previousArrays)) {
    const topKey = parsePathKey(key)?.[0]
    if (typeof topKey === 'string') keys.add(topKey)
  }
  return [...keys]
}

/**
 * The parsed segments of a canonical JSON-path key, or `undefined` when the key
 * does not parse to a string array. The ledger parser only admits canonical keys,
 * so this normally succeeds; the guarded parse means a malformed key that ever
 * reached here can never throw.
 */
function parsePathKey(encodedPath: string): string[] | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(encodedPath)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed)) return undefined
  if (!parsed.every((seg): seg is string => typeof seg === 'string')) {
    return undefined
  }
  return parsed
}

/**
 * The distinct IMMEDIATE child keys, directly under `path`, that a prior array
 * record owns something beneath — i.e. every canonical path key strictly longer
 * than `path` and sharing it as a prefix, projected to its next segment. Used to
 * find sub-paths a still-desired object dropped, so their owned content is torn
 * down instead of leaking (design-08 MAJOR-4).
 */
function ownedChildKeysUnder(
  path: string[],
  previousArrays: OwnedArrayEntryPaths,
): Set<string> {
  const childKeys = new Set<string>()
  for (const key of Object.keys(previousArrays)) {
    const parsed = parsePathKey(key)
    if (parsed === undefined || parsed.length <= path.length) continue
    const sharesPrefix = path.every(
      (segment, index) => parsed[index] === segment,
    )
    if (sharesPrefix) childKeys.add(parsed[path.length])
  }
  return childKeys
}

/**
 * True when a value contains a `Date`/`TomlDate` anywhere in its tree: the value
 * itself, an array element, or a plain-object member at any depth. agentplan
 * cannot re-serialize a TOML datetime without losing precision or offset (no
 * source literal is retained, and `toISOString` truncates to milliseconds and
 * normalizes the zone), so any owned key whose merged OR on-disk value contains
 * one is declined fail-closed rather than rewritten (design-08). Only plain
 * objects are recursed into — a `Date`'s own enumerable members are never walked,
 * it is the leaf being detected — matching the strict `isPlainObject` classifier
 * the deep-walk uses.
 */
function containsDate(value: unknown): boolean {
  if (value instanceof Date) return true
  if (Array.isArray(value)) return value.some(containsDate)
  if (isPlainObject(value)) return Object.values(value).some(containsDate)
  return false
}

/**
 * The result of deep-walking one owned top-level key: the merged value to write
 * back, the element hashes agentplan owns after this run (keyed by JSON path),
 * and every element the merge declined to touch.
 */
type WalkResult = {
  merged: unknown
  owned: OwnedArrayEntryPaths
  declined: SettingsArrayDeclined[]
}

/**
 * Deep-walks one desired node against the current on-disk node, implementing
 * design-08's structural rules: an ARRAY leaf reconciles element-by-element
 * (`reconcileArray`), an OBJECT recurses into its keys (preserving user-only
 * keys), and a scalar/null leaf is owned as a whole value proof-checked like a
 * key (written when absent or provably ours, preserved on drift). The merged
 * value it returns already contains BOTH the user's content and agentplan's, so
 * splicing it back wholesale never drops user data.
 */
function mergeNode(
  topKey: string,
  desiredNode: unknown,
  currentNode: unknown,
  path: string[],
  previousArrays: OwnedArrayEntryPaths,
): WalkResult {
  const owned: OwnedArrayEntryPaths = {}
  const declined: SettingsArrayDeclined[] = []

  // Node-kind mismatch: a PRESENT current value whose kind does not match the
  // desired node's kind is UNPROVEN DRIFT. agentplan never proved it wrote this
  // value, so it owns nothing here, does not recurse, and must never coerce-and-
  // overwrite it (the old `Array.isArray(current) ? current : []` /
  // `isRecord(current) ? current : {}` fallbacks silently discarded the user's
  // scalar). Preserve it verbatim. A CLEAN scalar->array/object migration still
  // works: apply.ts removes an OWNED whole-value scalar FIRST, so this step sees
  // `currentNode === undefined` and births below; only an UNPROVEN mismatch (a
  // user value, or a drifted owned one the whole-value removal declined) reaches
  // here and is left intact. (A scalar DESIRED node against an object/array current
  // is already preserved by the scalar-leaf branch, so only these two need it.)
  if (currentNode !== undefined) {
    // isPlainObject, not isRecord: a `Date`/`TomlDate` is NOT an object we recurse
    // into. Classing it as an object here would let an object-desired node coerce a
    // user's datetime, and would drive the object branch to rebuild the datetime as
    // `{}`. A datetime is a scalar leaf, handled below.
    const desiredArray = Array.isArray(desiredNode)
    const desiredObject = !desiredArray && isPlainObject(desiredNode)
    const currentArray = Array.isArray(currentNode)
    const currentObject = !currentArray && isPlainObject(currentNode)
    if ((desiredArray && !currentArray) || (desiredObject && !currentObject)) {
      return { merged: currentNode, owned, declined }
    }
  }

  if (Array.isArray(desiredNode)) {
    const current = Array.isArray(currentNode) ? currentNode : []
    // Only an ARRAY-kind prior record names elements this array previously owned.
    // A scalar-kind prior record (the path was a whole-value scalar last run) names
    // no element here, so it must not seed `previouslyOwned` — reading its single
    // hash as an element hash would mis-attribute ownership.
    const priorRecord = previousArrays[pathKey(path)]
    const previouslyOwned = new Set(
      priorRecord?.kind === 'array' ? priorRecord.hashes : [],
    )
    const result = reconcileArray({
      desired: desiredNode,
      current,
      previouslyOwned,
      hashElement: hashCanonicalValue,
    })
    // Only record a path agentplan actually owns an element at. A pure squatter
    // collision (we desire an element the user already wrote, own nothing) leaves
    // `owned` empty, and an empty-hash path is no authority — omit it so the lock
    // stays clean and a later run reads no phantom prior ownership.
    if (result.owned.length > 0) {
      owned[pathKey(path)] = { kind: 'array', hashes: result.owned }
    }
    for (const item of result.declined) {
      declined.push({
        key: topKey,
        path,
        reason: item.reason,
        owned: result.owned,
        conflict: item.element,
      })
    }
    return { merged: result.merged, owned, declined }
  }

  if (isPlainObject(desiredNode)) {
    const currentObj: Record<string, unknown> = isPlainObject(currentNode)
      ? currentNode
      : (Object.create(null) as Record<string, unknown>)
    // Start from the user's object so keys the fragment does not mention (a
    // sibling array the user co-authors, a user-only setting) survive untouched.
    // A NULL-PROTOTYPE accumulator: a user key literally named `__proto__` is then
    // an ordinary own data property, not a prototype rewrite that would drop it (the
    // same convention `src/artifacts/jsonc-strategy.ts` uses for parsed values).
    const merged: Record<string, unknown> = Object.assign(
      Object.create(null) as Record<string, unknown>,
      currentObj,
    )
    const desiredKeys = new Set(Object.keys(desiredNode))
    for (const key of desiredKeys) {
      const child = mergeNode(
        topKey,
        desiredNode[key],
        currentObj[key],
        [...path, key],
        previousArrays,
      )
      merged[key] = child.merged
      Object.assign(owned, child.owned)
      declined.push(...child.declined)
    }

    // Teardown of DROPPED sub-paths: a fragment that keeps this object but no
    // longer mentions a child it PREVIOUSLY owned (e.g. drops `permissions.deny`
    // while keeping `permissions.allow`) must still strip agentplan's proven owned
    // content there, or those elements leak forever — top-level teardown only runs
    // when the WHOLE key is undesired. Reconcile each prior-owned immediate child
    // the desired walk did not re-own: an array leaf against an EMPTY desired
    // (removes ours, keeps the user's), a scalar leaf removed if proven, user
    // siblings and elements preserved. These paths never re-enter `owned`, so the
    // rebuilt record drops them.
    for (const childKey of ownedChildKeysUnder(path, previousArrays)) {
      if (desiredKeys.has(childKey)) continue
      // Object.hasOwn, never `in`: an inherited name must not read as present, and
      // `merged` is null-prototype so `in` would be wrong for a `__proto__` child.
      if (!Object.hasOwn(merged, childKey)) continue
      const stripped = stripNode(
        merged[childKey],
        [...path, childKey],
        previousArrays,
      )
      if (stripped === REMOVE_LEAF) delete merged[childKey]
      else merged[childKey] = stripped
    }

    return { merged, owned, declined }
  }

  // Scalar/null leaf: owned as a whole value, proof-checked like a key. Absent ->
  // new, write and own. Present and provably ours (its hash is one we recorded)
  // -> updatable, write the desired value and re-own. Present but unproven ->
  // the user's (drift or a coincidental squatter), preserved, never adopted.
  const desiredHash = hashCanonicalValue(desiredNode)
  if (currentNode === undefined) {
    owned[pathKey(path)] = { kind: 'scalar', hashes: [desiredHash] }
    return { merged: desiredNode, owned, declined }
  }
  // A scalar node is proven ONLY by a SCALAR-kind prior record whose single hash
  // matches. An array-kind prior record's element hash can equal this scalar's hash
  // by coincidence, but it never proves agentplan wrote this scalar — so it is
  // preserved as unproven drift, never adopted.
  const previous = previousArrays[pathKey(path)]
  const proven =
    previous?.kind === 'scalar' &&
    previous.hashes.includes(hashCanonicalValue(currentNode))
  if (proven) {
    owned[pathKey(path)] = { kind: 'scalar', hashes: [desiredHash] }
    return { merged: desiredNode, owned, declined }
  }
  return { merged: currentNode, owned, declined }
}

/**
 * Strips agentplan's owned elements out of a no-longer-desired key's current
 * value, preserving all user content: an owned array leaf reconciles against an
 * EMPTY desired (removes our elements, keeps the user's), an object recurses, and
 * an owned scalar leaf becomes {@link REMOVE_LEAF} so its key is dropped. Returns
 * the reduced value, or `REMOVE_LEAF` when the whole node was a single owned
 * scalar.
 */
function stripNode(
  currentNode: unknown,
  path: string[],
  previousArrays: OwnedArrayEntryPaths,
): unknown | typeof REMOVE_LEAF {
  const previous = previousArrays[pathKey(path)]

  if (Array.isArray(currentNode)) {
    // Only an ARRAY-kind prior record authorizes stripping our elements out. A
    // scalar-kind record (or none) proves nothing about this array, so it is
    // unproven drift and is preserved verbatim.
    if (previous?.kind !== 'array') return currentNode
    return reconcileArray({
      desired: [],
      current: currentNode,
      previouslyOwned: new Set(previous.hashes),
      hashElement: hashCanonicalValue,
    }).merged
  }

  if (isPlainObject(currentNode)) {
    // A NULL-PROTOTYPE accumulator so a user key named `__proto__` is rebuilt as an
    // own data property, not a silent prototype rewrite that drops it. isPlainObject
    // (not isRecord) also keeps a `Date`/`TomlDate` out of this branch: it falls to
    // the scalar-leaf branch and is preserved whole, never rebuilt from zero keys.
    const reduced: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >
    for (const key of Object.keys(currentNode)) {
      const child = stripNode(currentNode[key], [...path, key], previousArrays)
      if (child !== REMOVE_LEAF) reduced[key] = child
    }
    return reduced
  }

  // Scalar/null leaf: remove ONLY when a SCALAR-kind prior record proves it. An
  // array-kind record owns ELEMENT hashes; if the user replaced that array with a
  // scalar whose value happens to hash the same as an owned element, that element
  // hash must NEVER authorize deleting the user's scalar (the BLOCKER-1 data loss).
  if (
    previous?.kind === 'scalar' &&
    previous.hashes.includes(hashCanonicalValue(currentNode))
  ) {
    return REMOVE_LEAF
  }
  return currentNode
}

/** Builds the `settings-array:<id>` record, or undefined when nothing is owned. */
function buildMergeRecord(
  operation: SettingsMergeOperation,
  ownedPaths: OwnedArrayEntryPaths,
): OwnedArrayArtifact | undefined {
  if (Object.keys(ownedPaths).length === 0) return undefined
  return serializeOwnedArrayEntryRecord({
    id: operation.ledgerId,
    path: operation.rootRelativePath,
    paths: ownedPaths,
  })
}

/**
 * True when every scheduled edit is observable in the spliced output: each
 * upsert's key extracts to exactly the merged value, each removal's key is
 * absent. The array-merge analogue of the executor's `scheduledEditsLanded`
 * postcondition — the outcome may only claim what is provably on its way to disk.
 */
function mergeEditsLanded(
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
    if (strategy.extractEntryValue(outputDoc, name) !== undefined) return false
  }
  return true
}

/**
 * The current value at a JSON path inside a parsed document: `extractEntryValue`
 * reads the TOP-LEVEL key (`path[0]`), then each remaining segment descends one
 * plain-object member. Returns `undefined` when the path does not resolve — a
 * missing top-level key, or a segment against a non-object (array leaves and
 * scalars are always terminal, so a path never descends INTO one). `Object.hasOwn`,
 * never `in`, so an inherited name never masquerades as present.
 */
function valueAtPath(
  strategy: OwnedEntryFormatStrategy,
  doc: ParsedDocument,
  path: string[],
): unknown {
  let current: unknown = strategy.extractEntryValue(doc, path[0])
  for (let i = 1; i < path.length; i++) {
    if (!isPlainObject(current) || !Object.hasOwn(current, path[i])) {
      return undefined
    }
    current = current[path[i]]
  }
  return current
}

/**
 * RE-PROVES agentplan's prior ownership against the LIVE parsed document on a
 * whole-operation decline (design-08 BLOCKER fix). A decline happens AFTER the
 * file was parsed and reconciled, so the file was NOT uninspected: reconciliation
 * may already have observed that an owned element is gone. Blindly restoring every
 * prior hash (the old blunt retention) would convert that invalidated evidence
 * back into deletion authority — a stale array-element hash could later mark a
 * user's re-added identical element as owned and delete it. So retain ONLY what
 * still proves out against the current document, exactly mirroring the
 * `reconcileArray` ambiguity rule:
 *
 * - ARRAY path: retain each prior hash that occurs EXACTLY ONCE in the current
 *   array (still unambiguously ours). A hash that is absent, changed, or duplicated
 *   is relinquished.
 * - SCALAR path: retain the hash only when the current scalar hashes to it (still
 *   the value we wrote); otherwise relinquish.
 * - A path absent in the current document, or whose current kind does not match the
 *   record kind, is dropped.
 *
 * Retaining nothing yields an empty map, which `buildMergeRecord` turns into an
 * `undefined` record (the claim is fully relinquished).
 */
function reproveOwnership(
  operation: SettingsMergeOperation,
  inputDoc: ParsedDocument,
): OwnedArrayEntryPaths {
  return reproveOwnershipPaths(
    operation.strategy,
    operation.previousArrays,
    inputDoc,
  )
}

/**
 * The path-scoped core of {@link reproveOwnership}: re-proves each entry of
 * `previousArrays` against the live `inputDoc` and returns only the paths still
 * provable on disk. Kept separate so the WHOLE-operation decline (all prior paths)
 * and a single datetime-declined KEY's retention ({@link retainReprovenArraysForKey},
 * a subset of prior paths) share ONE re-prove rule — an owned array hash present
 * exactly once, an owned scalar still equal — rather than forking the logic.
 */
function reproveOwnershipPaths(
  strategy: OwnedEntryFormatStrategy,
  previousArrays: OwnedArrayEntryPaths,
  inputDoc: ParsedDocument,
): OwnedArrayEntryPaths {
  const retained: OwnedArrayEntryPaths = {}

  for (const key of Object.keys(previousArrays)) {
    const path = parsePathKey(key)
    if (path === undefined || path.length === 0) continue
    const record = previousArrays[key]
    const current = valueAtPath(strategy, inputDoc, path)

    if (record.kind === 'array') {
      if (!Array.isArray(current)) continue
      const counts = new Map<string, number>()
      for (const element of current) {
        const hash = hashCanonicalValue(element)
        counts.set(hash, (counts.get(hash) ?? 0) + 1)
      }
      const retainedHashes = record.hashes.filter(
        (hash) => counts.get(hash) === 1,
      )
      if (retainedHashes.length > 0) {
        retained[key] = { kind: 'array', hashes: retainedHashes }
      }
      continue
    }

    // Scalar path: the current node must be a scalar/null leaf (never an array or
    // object) whose hash the prior record still lists.
    if (
      current === undefined ||
      Array.isArray(current) ||
      isPlainObject(current)
    ) {
      continue
    }
    const currentHash = hashCanonicalValue(current)
    if (record.hashes.includes(currentHash)) {
      retained[key] = { kind: 'scalar', hashes: [currentHash] }
    }
  }

  return retained
}

/**
 * Retains a DATETIME-DECLINED key's prior array ownership by RE-PROVING each of
 * that key's prior paths against the live parsed document, then merging what still
 * proves out into `into`. A datetime-declined key is left byte-for-byte untouched
 * (fail-closed), so agentplan still owns whatever elements are STILL on disk under
 * it — but ONLY those. The old blind copy restored EVERY prior hash unconditionally,
 * so an element the user had already removed (leaving the key to later
 * datetime-decline) kept its stale deletion authority and could delete the user's
 * own re-added identical element (the design-08 datetime-decline data-loss BLOCKER).
 * Scoped to `key`'s prior paths and routed through the SAME {@link reproveOwnershipPaths}
 * rule as a whole-operation decline, so retention is uniform: an owned array hash is
 * kept only when present EXACTLY ONCE in the current array, an owned scalar only when
 * the current scalar still matches; anything absent, changed, or duplicated is
 * relinquished.
 */
function retainReprovenArraysForKey(
  strategy: OwnedEntryFormatStrategy,
  key: string,
  previousArrays: OwnedArrayEntryPaths,
  inputDoc: ParsedDocument,
  into: OwnedArrayEntryPaths,
): void {
  const keyPaths: OwnedArrayEntryPaths = {}
  for (const priorKey of Object.keys(previousArrays)) {
    if (parsePathKey(priorKey)?.[0] === key) {
      keyPaths[priorKey] = previousArrays[priorKey]
    }
  }
  Object.assign(into, reproveOwnershipPaths(strategy, keyPaths, inputDoc))
}

/**
 * The declined-whole result: every desired key and every prior-only key is
 * declined and the file is untouched. Used for an unparseable file, a splice that
 * failed its nets or threw, or a containment refusal — the "touch nothing"
 * verdicts.
 *
 * Prior ownership is RE-PROVEN against the live document, not blindly restored
 * (design-08 BLOCKER fix). When the caller has a successfully parsed `inputDoc` (a
 * post-parse decline: a splice throw or a net failure over a file that DID parse),
 * `reproveOwnership` retains only the prior paths still provable on disk — an owned
 * array hash present exactly once, an owned scalar still equal — and relinquishes
 * anything reconciliation may have already invalidated (a gone or duplicated
 * element). This keeps a transient reformat decline idempotent (a multi-line TOML
 * array still parses, so its owned element re-proves and is RETAINED) while never
 * granting stale deletion authority over a user's element.
 *
 * When there is NO parsed document (`inputDoc` omitted — a genuinely uninspected
 * decline: a parse failure, a containment refusal, a squatter, or a no-file birth
 * failure) agentplan CANNOT re-prove, so it retains NOTHING and accepts the orphan
 * for that broken/untouchable file. Granting deletion authority over a file it
 * cannot read would be far more dangerous than relinquishing a claim. A first-run
 * decline stays `undefined` regardless (there are no prior paths to retain).
 */
function declinedMerge(
  operation: SettingsMergeOperation,
  content: string | null,
  inputDoc?: ParsedDocument,
): SettingsMergeEdit {
  const desiredKeys = new Set(operation.desired.map((desire) => desire.key))
  const entries: OwnedEntryChange[] = [
    ...operation.desired.map((desire) => ({
      name: desire.key,
      result: 'declined' as const,
      removed: false,
    })),
    ...priorTopLevelKeys(operation.previousArrays)
      .filter((key) => !desiredKeys.has(key))
      .map((key) => ({
        name: key,
        result: 'declined' as const,
        removed: true,
      })),
  ]
  return {
    outcome: {
      rootRelativePath: operation.rootRelativePath,
      fileResult: 'declined',
      entries,
    },
    // Re-prove the prior claim against the live document rather than blindly
    // restoring it: retain only paths still provable on disk (an uninspected
    // decline with no parsed doc retains nothing). Empty retained paths rebuild to
    // `undefined`.
    record: buildMergeRecord(
      operation,
      inputDoc === undefined ? {} : reproveOwnership(operation, inputDoc),
    ),
    declined: [],
    datetimeDeclined: [],
    nextContent: content,
    // The record is authoritative only when a parsed document backed the re-prove.
    // An uninspected decline (no `inputDoc`) retained nothing but must NOT be
    // persisted over the prior claim — the caller keeps the prior claim fail-closed.
    reproven: inputDoc !== undefined,
  }
}

/**
 * The pure heart of one array-merge operation: given the file's CURRENT content
 * (a string, or `null` when the file does not exist) it computes the outcome, the
 * new lock record, the declined elements, and the NEXT content, TOUCHING NOTHING
 * on disk — so several ops on one co-hosted file fold by threading `nextContent`,
 * exactly like the whole-value owned-entry path. `canBirth` gates the no-file
 * birth with the one filesystem fact the pure step cannot see (whether the parent
 * path is free to become a directory).
 */
function computeSettingsMergeEdit(
  operation: SettingsMergeOperation,
  currentContent: string | null,
  canBirth: boolean,
): SettingsMergeEdit {
  // A brand-new file has no user content or comments to preserve, so the merged
  // document is composed fresh through `birthDocument` for every format.
  if (currentContent === null) return computeMergeBirth(operation, canBirth)

  // File exists: every settings strategy (JSON via jsonc-parser, TOML via the
  // design-08 phase-2 splicer) can splice at an EXACT path, so the merge always
  // edits owned leaves in place — preserving the user's element nodes, comments on
  // other keys, datetime siblings, blank lines, and any co-authored container. A
  // strategy without `splice` cannot preserve that content on a rewrite, so it
  // declines fail-closed rather than clobber it. No settings strategy is splice-less
  // today; this is a defensive floor, not a live path.
  const splice = operation.strategy.splice
  if (splice === undefined) return declinedMerge(operation, currentContent)
  return computeSurgicalEdit(operation, splice, currentContent)
}

/** The no-file case: every desired element is new, birth the merged document. */
function computeMergeBirth(
  operation: SettingsMergeOperation,
  canBirth: boolean,
): SettingsMergeEdit {
  const { strategy, desired, rootRelativePath } = operation

  const ownedPaths: OwnedArrayEntryPaths = {}
  const declined: SettingsArrayDeclined[] = []
  const datetimeDeclined: string[] = []
  const upserts: { name: string; value: unknown }[] = []
  const changes: OwnedEntryChange[] = []

  for (const { key, value } of desired) {
    const walk = mergeNode(
      key,
      value,
      undefined,
      [key],
      operation.previousArrays,
    )
    // Fail-closed (design-08): a desired value that contains a datetime cannot be
    // written without a lossy re-serialize, so DECLINE the key — birth it into no
    // table (no empty `[key]`) and surface a warning. There is NO on-disk document
    // to re-prove against here (the file does not exist), and a missing file cannot
    // prove array ownership, so RETAIN NOTHING for the datetime-declined key: its
    // prior claim is relinquished rather than blindly restored. Blindly restoring it
    // would grant stale deletion authority over an element the absent file no longer
    // holds (the design-08 datetime-decline data-loss BLOCKER, birth branch).
    if (containsDate(walk.merged)) {
      datetimeDeclined.push(key)
      changes.push({ name: key, result: 'declined', removed: false })
      continue
    }
    Object.assign(ownedPaths, walk.owned)
    declined.push(...walk.declined)
    upserts.push({ name: key, value: walk.merged })
    changes.push({ name: key, result: 'applied', removed: false })
  }

  if (upserts.length === 0) {
    // Nothing to birth: either only prior records against a non-existent file, or
    // every desired key was datetime-declined. A datetime decline touches nothing,
    // warns, and (birth branch) retains NO prior ownership — a missing file cannot
    // prove it — so it is already reported `declined` in `changes` and must NOT also
    // ride the missing/removed list below (its key is excluded to avoid a duplicate
    // outcome entry). A prior key that is neither retained nor datetime-declined
    // names elements the absent file no longer holds, so it is reported
    // missing/removed and drops out of the record.
    const retainedKeys = new Set(priorTopLevelKeys(ownedPaths))
    const declinedKeys = new Set(datetimeDeclined)
    const priorEntries = priorTopLevelKeys(operation.previousArrays)
      .filter((key) => !retainedKeys.has(key) && !declinedKeys.has(key))
      .map((key) => ({ name: key, result: 'missing' as const, removed: true }))
    return {
      outcome: {
        rootRelativePath,
        fileResult: datetimeDeclined.length > 0 ? 'unchanged' : 'missing',
        entries: [...changes, ...priorEntries],
      },
      record: buildMergeRecord(operation, ownedPaths),
      declined: [],
      datetimeDeclined,
      nextContent: null,
      // The absent file was inspected (its non-existence is a fact, not an
      // unreadable state), so this record is authoritative — a caller may persist
      // it, dropping a prior claim the file no longer backs.
      reproven: true,
    }
  }

  if (!canBirth) return declinedMerge(operation, null)

  const birthText = strategy.birthDocument(upserts)
  const birthDoc = strategy.parse(birthText)
  if (
    birthDoc === undefined ||
    !mergeEditsLanded(strategy, birthDoc, upserts, []) ||
    !postEditInvariantHolds(
      strategy,
      strategy.emptyDocument(),
      birthDoc,
      upserts.map((entry) => entry.name),
    )
  ) {
    return declinedMerge(operation, null)
  }

  return {
    outcome: { rootRelativePath, fileResult: 'applied', entries: changes },
    record: buildMergeRecord(operation, ownedPaths),
    declined,
    datetimeDeclined,
    nextContent: birthText,
    reproven: true,
  }
}

// ── The surgical write path (design-08) ────────────────────────────────────────
// The ONLY file-exists merge path: both settings strategies (JSON via
// jsonc-parser, TOML via the phase-2 splicer) expose `splice`, so every merge edits
// owned leaves in place. It walks desired-vs-current and emits element-level EDITS
// AT EXACT PATHS (remove our stale array elements by index, append our new ones,
// set/remove scalar leaves), so the user's element nodes, their comments on other
// keys, datetime siblings, and any co-authored container survive untouched. A
// comment INSIDE a merged array is re-rendered away (the TOML leaf-level array
// rewrite re-emits the whole array value span) — the named ceiling. It reuses the
// SAME ownership decisions as `mergeNode`/`stripNode` (via `reconcileArray` and the
// scalar proof), so the lock record and declined diagnostics match. The narrow
// datetime fail-close is here too: an edit whose VALUE carries a datetime agentplan
// OWNS is declined ({@link editsCarryDatetime}); a user datetime SIBLING is never in
// an edit value, so it is preserved and the array still merges. JSON never holds a
// `Date`, so that check is always false for JSON.

/**
 * True when any surgical edit would WRITE a datetime agentplan owns: a `setValue`
 * (a scalar leaf, or an absent array leaf's whole value) or an `appendElement`
 * whose value contains a `Date`/`TomlDate` anywhere. These are the edits that would
 * have a strategy re-serialize a datetime it owns, which TOML cannot do without
 * losing precision or offset (design-08). A `removeElement`/`removeValue` carries no
 * value, so it never triggers this — stripping our owned elements never re-serializes
 * a datetime sibling. JSON never holds a `Date`, so this is always false for JSON.
 */
function editsCarryDatetime(edits: SpliceEdit[]): boolean {
  return edits.some(
    (edit) =>
      (edit.op === 'setValue' || edit.op === 'appendElement') &&
      containsDate(edit.value),
  )
}

/** One surgical edit at an exact document path, applied via the splice primitives. */
type SpliceEdit =
  | { op: 'setValue'; path: string[]; value: unknown }
  | { op: 'removeValue'; path: string[] }
  | { op: 'removeElement'; path: string[]; index: number }
  | { op: 'appendElement'; path: string[]; value: unknown }

/**
 * What one surgical deep-walk of an owned top-level key produced: the target
 * `merged` value (the net verifies the file's value at this key ends up hashing to
 * this), the ordered `edits` that transform the current value into it, the element
 * hashes agentplan owns after this run (keyed by JSON path), and every declined
 * element. Mirrors {@link WalkResult} but carries edits instead of only a value.
 */
type SurgicalWalk = {
  merged: unknown
  edits: SpliceEdit[]
  owned: OwnedArrayEntryPaths
  declined: SettingsArrayDeclined[]
}

/**
 * The element-level edits that turn a current array into `merged` at path `P`,
 * derived purely from content hashes (design-08). A current element whose hash is
 * NOT in `merged` is one agentplan owned and the base dropped; removed by index,
 * DESCENDING so earlier removals never shift a later index. A `merged` element
 * whose hash is NOT in current is a genuinely new owned element, appended at the
 * end, in `merged` order (which is fragment order for the new ones). Kept elements
 * (the user's, and our still-owned) appear in both and are never touched.
 */
function arrayLeafEdits(
  path: string[],
  current: unknown[],
  merged: unknown[],
): SpliceEdit[] {
  const mergedHashes = new Set(merged.map(hashCanonicalValue))
  const currentHashes = new Set(current.map(hashCanonicalValue))
  const edits: SpliceEdit[] = []

  const removeIndices: number[] = []
  current.forEach((element, index) => {
    if (!mergedHashes.has(hashCanonicalValue(element))) {
      removeIndices.push(index)
    }
  })
  for (const index of removeIndices.sort((a, b) => b - a)) {
    edits.push({ op: 'removeElement', path, index })
  }

  for (const element of merged) {
    if (!currentHashes.has(hashCanonicalValue(element))) {
      edits.push({ op: 'appendElement', path, value: element })
    }
  }
  return edits
}

/**
 * Surgically deep-walks one desired node against the current on-disk node, the
 * edit-emitting analogue of {@link mergeNode}. An ARRAY leaf reconciles
 * element-by-element and emits remove/append edits (or one whole-array `setValue`
 * when the leaf is absent, where there is no user content to preserve); an OBJECT
 * recurses (emitting NO edit for the object itself; a desired key absent in
 * current is created by its leaves' path edits) and tears down a dropped
 * previously-owned child; a scalar/null leaf is proof-checked like a key and
 * `setValue`d when absent or provably ours, preserved on drift.
 */
function walkSurgical(
  topKey: string,
  desiredNode: unknown,
  currentNode: unknown,
  path: string[],
  previousArrays: OwnedArrayEntryPaths,
): SurgicalWalk {
  const owned: OwnedArrayEntryPaths = {}
  const declined: SettingsArrayDeclined[] = []

  // Node-kind mismatch: a PRESENT current value whose kind does not match the
  // desired node's kind is UNPROVEN DRIFT. agentplan never proved it wrote this
  // value, so it owns nothing here, emits no edit, and preserves it verbatim
  // (mirrors `mergeNode`; a clean scalar->array migration already removed the old
  // owned scalar, so this only sees a user value or a drifted owned one).
  if (currentNode !== undefined) {
    const desiredArray = Array.isArray(desiredNode)
    const desiredObject = !desiredArray && isPlainObject(desiredNode)
    const currentArray = Array.isArray(currentNode)
    const currentObject = !currentArray && isPlainObject(currentNode)
    if ((desiredArray && !currentArray) || (desiredObject && !currentObject)) {
      return { merged: currentNode, edits: [], owned, declined }
    }
  }

  if (Array.isArray(desiredNode)) {
    const priorRecord = previousArrays[pathKey(path)]
    const previouslyOwned = new Set(
      priorRecord?.kind === 'array' ? priorRecord.hashes : [],
    )
    const current = Array.isArray(currentNode) ? currentNode : []
    const result = reconcileArray({
      desired: desiredNode,
      current,
      previouslyOwned,
      hashElement: hashCanonicalValue,
    })
    if (result.owned.length > 0) {
      owned[pathKey(path)] = { kind: 'array', hashes: result.owned }
    }
    for (const item of result.declined) {
      declined.push({
        key: topKey,
        path,
        reason: item.reason,
        owned: result.owned,
        conflict: item.element,
      })
    }

    // Absent leaf: create it whole (no user element nodes or comments to preserve
    // there). Present leaf: splice element-by-element so the user's nodes survive.
    const edits =
      currentNode === undefined
        ? [{ op: 'setValue' as const, path, value: result.merged }]
        : arrayLeafEdits(path, current, result.merged)
    return { merged: result.merged, edits, owned, declined }
  }

  if (isPlainObject(desiredNode)) {
    const currentObj: Record<string, unknown> = isPlainObject(currentNode)
      ? currentNode
      : (Object.create(null) as Record<string, unknown>)
    // Null-prototype accumulator so a user key literally named `__proto__` is an
    // ordinary own data property, not a prototype rewrite (as in `mergeNode`).
    const merged: Record<string, unknown> = Object.assign(
      Object.create(null) as Record<string, unknown>,
      currentObj,
    )
    const edits: SpliceEdit[] = []
    const desiredKeys = new Set(Object.keys(desiredNode))
    for (const key of desiredKeys) {
      const child = walkSurgical(
        topKey,
        desiredNode[key],
        currentObj[key],
        [...path, key],
        previousArrays,
      )
      merged[key] = child.merged
      edits.push(...child.edits)
      Object.assign(owned, child.owned)
      declined.push(...child.declined)
    }

    // Teardown of DROPPED sub-paths: a still-desired object that no longer mentions
    // a child it PREVIOUSLY owned must still strip agentplan's elements there (the
    // design-08 MAJOR-4 case), or they leak forever. Never re-owned, so the rebuilt
    // record drops them.
    for (const childKey of ownedChildKeysUnder(path, previousArrays)) {
      if (desiredKeys.has(childKey)) continue
      if (!Object.hasOwn(merged, childKey)) continue
      const strip = stripSurgical(
        merged[childKey],
        [...path, childKey],
        previousArrays,
      )
      edits.push(...strip.edits)
      if (strip.target === REMOVE_LEAF) delete merged[childKey]
      else merged[childKey] = strip.target
    }

    return { merged, edits, owned, declined }
  }

  // Scalar/null leaf: owned as a whole value, proof-checked like a key. Absent ->
  // write and own. Present and provably ours -> re-write only when it differs.
  // Present but unproven -> the user's, preserved with no edit.
  const desiredHash = hashCanonicalValue(desiredNode)
  if (currentNode === undefined) {
    owned[pathKey(path)] = { kind: 'scalar', hashes: [desiredHash] }
    return {
      merged: desiredNode,
      edits: [{ op: 'setValue', path, value: desiredNode }],
      owned,
      declined,
    }
  }
  const previous = previousArrays[pathKey(path)]
  const currentHash = hashCanonicalValue(currentNode)
  const proven =
    previous?.kind === 'scalar' && previous.hashes.includes(currentHash)
  if (proven) {
    owned[pathKey(path)] = { kind: 'scalar', hashes: [desiredHash] }
    const edits: SpliceEdit[] =
      currentHash === desiredHash
        ? []
        : [{ op: 'setValue', path, value: desiredNode }]
    return { merged: desiredNode, edits, owned, declined }
  }
  return { merged: currentNode, edits: [], owned, declined }
}

/**
 * The result of surgically stripping agentplan's owned content out of a
 * no-longer-desired node: the ordered `edits`, and the `target` the node reduces
 * to (used to keep the parent object's tracked value in step, and as the net's
 * expected value). `target` is {@link REMOVE_LEAF} only for a proven owned scalar
 * leaf whose key is deleted; an array or object node always reduces to a value
 * (possibly empty), and its top-level container key is NEVER removed (design-08).
 */
type SurgicalStrip = {
  edits: SpliceEdit[]
  target: unknown | typeof REMOVE_LEAF
}

/**
 * Surgically strips agentplan's owned elements/scalars out of a no-longer-desired
 * node, the edit-emitting analogue of {@link stripNode}. An owned array leaf emits
 * element removals against an EMPTY desired (removing ours, keeping the user's); an
 * object recurses; a proven owned scalar leaf is removed. A co-authored container
 * (array or object) is NEVER deleted, even when stripping empties it; only a
 * nested owned scalar's own key is removed.
 */
function stripSurgical(
  currentNode: unknown,
  path: string[],
  previousArrays: OwnedArrayEntryPaths,
): SurgicalStrip {
  const previous = previousArrays[pathKey(path)]

  if (Array.isArray(currentNode)) {
    // Only an ARRAY-kind prior record authorizes stripping our elements. Anything
    // else is unproven drift, preserved verbatim with no edit.
    if (previous?.kind !== 'array') return { edits: [], target: currentNode }
    const result = reconcileArray({
      desired: [],
      current: currentNode,
      previouslyOwned: new Set(previous.hashes),
      hashElement: hashCanonicalValue,
    })
    return {
      edits: arrayLeafEdits(path, currentNode, result.merged),
      target: result.merged,
    }
  }

  if (isPlainObject(currentNode)) {
    const target: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >
    const edits: SpliceEdit[] = []
    for (const key of Object.keys(currentNode)) {
      const child = stripSurgical(
        currentNode[key],
        [...path, key],
        previousArrays,
      )
      edits.push(...child.edits)
      // A removed owned scalar drops its key; everything else (incl. an emptied
      // array or object) is kept; the container is never deleted.
      if (child.target !== REMOVE_LEAF) target[key] = child.target
    }
    return { edits, target }
  }

  // Scalar/null leaf: remove ONLY when a SCALAR-kind prior record proves it (an
  // array-kind element hash never authorizes deleting a user scalar, per BLOCKER-1).
  if (
    previous?.kind === 'scalar' &&
    previous.hashes.includes(hashCanonicalValue(currentNode))
  ) {
    return { edits: [{ op: 'removeValue', path }], target: REMOVE_LEAF }
  }
  return { edits: [], target: currentNode }
}

/** Applies one surgical edit to `text` through the strategy's splice primitives. */
function applySpliceEdit(
  splice: OwnedEntrySplice,
  text: string,
  edit: SpliceEdit,
): string {
  // eslint-disable-next-line default-case -- The return type requires every edit operation to be handled.
  switch (edit.op) {
    case 'setValue':
      return splice.setValueAtPath(text, edit.path, edit.value)
    case 'removeValue':
      return splice.removeValueAtPath(text, edit.path)
    case 'removeElement':
      return splice.removeArrayElementAtPath(text, edit.path, edit.index)
    case 'appendElement':
      return splice.appendArrayElementAtPath(text, edit.path, edit.value)
  }
}

/**
 * The file-exists surgical case (design-08 phase 1, JSON only): parse, deep-walk
 * each desired key into element-level edits, strip each dropped prior key's owned
 * elements, apply the edits sequentially through the splice primitives, then net
 * the result. The net verifies each edited key's value ends up hashing to the
 * walk's target (our leaves landed, the user's elements and order preserved) AND
 * the file's other top-level keys are byte-for-byte residue-equal. Any parse,
 * splice throw, or net failure declines the WHOLE operation, touching nothing.
 */
function computeSurgicalEdit(
  operation: SettingsMergeOperation,
  splice: OwnedEntrySplice,
  existingText: string,
): SettingsMergeEdit {
  const { strategy, desired, previousArrays, rootRelativePath } = operation

  const inputDoc = strategy.parse(existingText)
  // Fail-closed: an unparseable existing file declines the whole operation.
  if (inputDoc === undefined) return declinedMerge(operation, existingText)

  const ownedPaths: OwnedArrayEntryPaths = {}
  const declined: SettingsArrayDeclined[] = []
  const datetimeDeclined: string[] = []
  const changes: OwnedEntryChange[] = []
  const allEdits: SpliceEdit[] = []
  // The keys whose value the edits change, paired with the value they should end
  // up as. This is the net's "did our leaves land" check and the "which keys move"
  // set for the residue check.
  const editedTargets: { name: string; value: unknown }[] = []
  const desiredKeys = new Set(desired.map((entry) => entry.key))

  // Desired array-containing keys: walk each against its current value.
  for (const { key, value } of desired) {
    const current = strategy.extractEntryValue(inputDoc, key)
    const walk = walkSurgical(key, value, current, [key], previousArrays)

    // Narrow datetime fail-close (design-08 phase 2). The surgical path edits ONLY
    // owned leaves, so a datetime that is a user SIBLING of an owned array is never
    // touched and never declines — it is preserved byte-for-byte while the array
    // merges. But an edit whose VALUE carries a datetime — a fragment shipping a
    // datetime scalar at an owned leaf, or a datetime as an element of an owned
    // array — would have agentplan RE-SERIALIZE a datetime it OWNS, which cannot
    // round-trip without losing precision or offset. Decline that key: skip its
    // edits, RE-PROVE its prior array ownership against the live parsed document
    // (retaining only elements STILL on disk under it, exactly like a whole-operation
    // decline), and warn. Blindly restoring every prior hash — the old retention —
    // would grant stale deletion authority over an element the user already removed
    // before this key datetime-declined, which a later run could use to delete the
    // user's own re-added identical element (the datetime-decline data-loss BLOCKER).
    // Other keys on the file still process. This is the ONLY remaining datetime
    // decline on the merge path; the old broad `containsDate(current)` sibling decline
    // is gone.
    if (editsCarryDatetime(walk.edits)) {
      datetimeDeclined.push(key)
      retainReprovenArraysForKey(
        strategy,
        key,
        previousArrays,
        inputDoc,
        ownedPaths,
      )
      changes.push({ name: key, result: 'declined', removed: false })
      continue
    }

    Object.assign(ownedPaths, walk.owned)
    declined.push(...walk.declined)
    if (walk.edits.length === 0) {
      // Already merged (idempotent re-run or pure squatter): still owned, no write.
      changes.push({ name: key, result: 'unchanged', removed: false })
      continue
    }
    allEdits.push(...walk.edits)
    editedTargets.push({ name: key, value: walk.merged })
    changes.push({ name: key, result: 'applied', removed: false })
  }

  // Prior array keys no longer desired (config dropped them, or the target was
  // disabled): strip agentplan's elements out, preserving user content and the
  // container key itself.
  for (const priorKey of priorTopLevelKeys(previousArrays)) {
    if (desiredKeys.has(priorKey)) continue
    const current = strategy.extractEntryValue(inputDoc, priorKey)
    if (current === undefined) {
      changes.push({ name: priorKey, result: 'missing', removed: true })
      continue
    }
    const strip = stripSurgical(current, [priorKey], previousArrays)
    if (strip.edits.length === 0) {
      // Nothing of ours remained to strip (already user-only or drifted away).
      changes.push({ name: priorKey, result: 'missing', removed: true })
      continue
    }
    allEdits.push(...strip.edits)
    // A top-level container is never removed, so `strip.target` is a value here,
    // never REMOVE_LEAF (that sentinel is only produced for a nested scalar leaf).
    editedTargets.push({
      name: priorKey,
      value: strip.target === REMOVE_LEAF ? undefined : strip.target,
    })
    changes.push({ name: priorKey, result: 'applied', removed: true })
  }

  if (allEdits.length === 0) {
    // No proven change: leave the file untouched so its mtime stays truthful. This
    // also covers a file whose only owned keys were datetime-declined — nothing is
    // spliced, and the declines still ride out as warnings.
    return {
      outcome: { rootRelativePath, fileResult: 'unchanged', entries: changes },
      record: buildMergeRecord(operation, ownedPaths),
      declined,
      datetimeDeclined,
      nextContent: existingText,
      reproven: true,
    }
  }

  // Apply the edits sequentially against the live text — each splice primitive
  // re-parses and recomputes positions, so removals (descending) then appends never
  // collide. A throw from a primitive (an unrenderable value, a non-confident file)
  // is a fail-closed decline, not a crash.
  let outputText: string
  try {
    outputText = existingText
    for (const edit of allEdits) {
      outputText = applySpliceEdit(splice, outputText, edit)
    }
  } catch {
    // A splice primitive threw (e.g. a multi-line TOML array, a JSON composite
    // element with an interior comment). The file DID parse, so re-prove ownership
    // against `inputDoc` rather than orphaning it or restoring stale authority.
    return declinedMerge(operation, existingText, inputDoc)
  }

  const outputDoc = strategy.parse(outputText)
  const editedNames = editedTargets.map((entry) => entry.name)
  if (
    outputDoc === undefined ||
    !mergeEditsLanded(strategy, outputDoc, editedTargets, []) ||
    !postEditInvariantHolds(strategy, inputDoc, outputDoc, editedNames)
  ) {
    // A post-edit net failed; the file DID parse, so re-prove ownership against
    // `inputDoc` rather than orphaning it or restoring stale authority.
    return declinedMerge(operation, existingText, inputDoc)
  }

  return {
    outcome: { rootRelativePath, fileResult: 'applied', entries: changes },
    record: buildMergeRecord(operation, ownedPaths),
    declined,
    datetimeDeclined,
    nextContent: outputText,
    reproven: true,
  }
}

/**
 * The structured `settings-array-merge-declined` warning for one disputed element
 * (design-08 "The structured diagnostic"). Carries the owned top-level key, the
 * array leaf path, the reason enum, and the element left to the user; never
 * fatal, so the merge continues and every other element lands.
 */
function settingsArrayMergeDeclinedDiagnostic(
  rootRelativePath: string,
  declined: SettingsArrayDeclined,
): Diagnostic {
  const detail =
    declined.reason === 'user-squatter-collision'
      ? 'This element matches one you already wrote at this path, so it was left to you: not duplicated, not claimed, not overwritten.'
      : declined.reason === 'owned-duplicate-ambiguous'
        ? 'This element agentplan owned appears more than once here, so its identity is ambiguous. Every copy was preserved and left to you, and agentplan no longer claims it.'
        : 'This element is one agentplan previously owned and you removed, so it was not re-added.'
  return warning(
    'settings-array-merge-declined',
    `settings array element left to you in "${rootRelativePath}" at ${declined.path.join(
      '.',
    )} (${declined.reason})`,
    {
      source: rootRelativePath,
      detail: `${detail} Element: ${JSON.stringify(declined.conflict)}.`,
    },
  )
}

/**
 * The `settings-array-merge-datetime-unsupported` warning for one owned key left
 * untouched because rewriting it would re-serialize a TOML datetime (design-08).
 * A datetime cannot be re-emitted without losing precision or offset, so the key
 * is never rewritten and the user's value survives byte-for-byte. Never fatal, so
 * every other key on the file still processes. Routed through the same channel as
 * `settingsArrayMergeDeclinedDiagnostic`.
 */
function settingsArrayMergeDatetimeDiagnostic(
  rootRelativePath: string,
  key: string,
): Diagnostic {
  return warning(
    'settings-array-merge-datetime-unsupported',
    `settings key "${key}" left untouched in "${rootRelativePath}" (contains a TOML datetime)`,
    {
      source: rootRelativePath,
      detail: `A settings value at ${key} contains a TOML datetime, which agentplan cannot rewrite without losing precision, so this key was left untouched.`,
    },
  )
}

/**
 * The declined-whole edit for an UNTOUCHABLE file (a containment refusal or a
 * squatter at the path), where the coordinator never reads content. Every desired
 * key and prior key is declined and the prior claim is relinquished, exactly like
 * an unparseable-file decline; `nextContent` is `null` because the untouchable
 * file is never written. Exposed for the apply-time file-step whose `declined`
 * branch runs before any read.
 */
function declinedSettingsMergeEdit(
  operation: SettingsMergeOperation,
): SettingsMergeEdit {
  return declinedMerge(operation, null)
}

export {
  computeSettingsMergeEdit,
  containsDate,
  declinedSettingsMergeEdit,
  settingsArrayMergeDatetimeDiagnostic,
  settingsArrayMergeDeclinedDiagnostic,
}
export type {
  SettingsArrayDeclined,
  SettingsMergeDesire,
  SettingsMergeEdit,
  SettingsMergeOperation,
}
