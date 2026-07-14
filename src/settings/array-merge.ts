// The pure core of array-element provenance merge (design-08). An owned settings
// key whose value contains an array no longer owns the whole array; it owns the
// individual ELEMENTS agentplan wrote, identified by CONTENT HASH, and merges
// them with the user's elements. This module is the four-case reconciliation of
// design-08's "The merge, on one array leaf at path P" section, one grain below
// the KEY-level proof model in `src/artifacts/owned-entry.ts`
// (`entryProofPasses`): there the identity is a key name, here it is an element's
// content hash. Ownership that cannot be proven is declined and reported, never
// guessed.
//
// This module is intentionally pure: no filesystem, no engine coupling, no
// canonical-hash import. The hash function is INJECTED so the wiring phase can
// pass the ledger's `hashCanonicalValue` (key-order-insensitive) while tests pass
// a simple deterministic hash. The four cases below mirror
// `entryProofPasses = strategy.hashCanonicalValue(current) === previousHash`
// exactly, with element hashes standing in for the per-entry key proof.

/**
 * Why one disputed element was left to the user instead of merged. A closed enum
 * so a report can group and explain (design-08 "The structured diagnostic"):
 *
 * - `user-squatter-collision`: the user independently wrote an element whose
 *   content equals one we desire, but we never owned that on-disk element. It is
 *   preserved as theirs, not duplicated, and not claimed.
 * - `owned-element-removed`: an element we previously owned is gone from the
 *   target (the user removed it, or edited it so its hash no longer matches). We
 *   do NOT re-add it, mirroring the KEY model's refusal to re-create a user-
 *   deleted owned key.
 * - `owned-duplicate-ambiguous`: a hash we previously owned appears MORE THAN
 *   ONCE in the current file. We cannot tell our copy from a user's identical
 *   duplicate, so every occurrence is preserved and ownership of the hash is
 *   relinquished (we never delete a copy that might be the user's). Reported once.
 */
type ArrayMergeReason =
  | 'user-squatter-collision'
  | 'owned-element-removed'
  | 'owned-duplicate-ambiguous'

/** One element the merge declined to touch, with the reason it was left alone. */
type ArrayMergeDeclined = { reason: ArrayMergeReason; element: unknown }

/**
 * The result of reconciling one array leaf.
 *
 * - `merged`: the array to write back at path P. Order is the user's kept
 *   elements first, in their current order, then agentplan's newly-added desired
 *   elements in fragment order (design-08: "agentplan's elements are appended
 *   after the user's live elements, in fragment order").
 * - `owned`: the element hashes agentplan owns AFTER this run (the desired
 *   elements it actually placed or kept). This is the new lock record for P. The
 *   user's elements never enter this set, so they are never removed on a later
 *   run.
 * - `declined`: one entry per disputed element that was preserved and reported
 *   rather than merged.
 */
type ArrayMergeResult = {
  merged: unknown[]
  owned: string[]
  declined: ArrayMergeDeclined[]
}

/**
 * Reconcile one array leaf at path P against agentplan's element ownership,
 * implementing design-08's four cases exactly. Elements are identified by
 * `hashElement(element)` with set semantics: agentplan never places a duplicate
 * hash, but a user's own duplicate elements are preserved verbatim (we never drop
 * user data).
 *
 * The four cases (design-08 "The merge, on one array leaf at path P"):
 *
 * 1. A `current` element whose hash is NOT in `previouslyOwned` is the USER's:
 *    kept in place, untouched. If its hash ALSO appears in `desired`, that is a
 *    `user-squatter-collision` — keep the user's element, do NOT add our
 *    duplicate, decline.
 * 2. A `current` element whose hash IS in `previouslyOwned` is proven ours: kept
 *    (and re-owned) if still desired; removed if the base dropped it.
 * 3. A `desired` element NOT present in `current`: if its hash is in
 *    `previouslyOwned` the user removed something we owned -> `owned-element-
 *    removed`, not re-added; otherwise it is new -> appended and owned.
 * 4. A `previouslyOwned` element no longer desired but still present in `current`
 *    is proven ours and removed (handled by case 2's "removed" branch); already
 *    absent, nothing to do.
 *
 * @param input.desired the fragment's elements at this array path
 * @param input.current the target file's live elements at this array path
 * @param input.previouslyOwned element hashes agentplan owned last run for this P
 * @param input.hashElement injected content hash; wiring passes the canonical
 *   (key-order-insensitive) hash, tests pass a simple deterministic one
 */
function reconcileArray(input: {
  desired: unknown[]
  current: unknown[]
  previouslyOwned: ReadonlySet<string>
  hashElement: (value: unknown) => string
}): ArrayMergeResult {
  const { desired, current, previouslyOwned, hashElement } = input

  // Precompute the desired hash set so the current-walk can ask "is this element
  // still desired?" in O(1). Duplicate hashes within `desired` collapse here (a
  // set), which is exactly the "dedupe to first occurrence for our decisions"
  // rule for our own contributions.
  const desiredHashes = new Set(desired.map(hashElement))

  // The set of hashes present anywhere in `current`, used by the desired-walk to
  // tell "not present in current" (cases 3) from "present" (already handled by
  // the current-walk).
  const currentHashes = new Set(current.map(hashElement))

  // How many times each hash occurs in `current`. An OWNED hash that occurs more
  // than once is AMBIGUOUS: we cannot tell our copy from a user's identical
  // duplicate, so we preserve every occurrence and own none of it, rather than
  // deleting a copy that might be the user's (the whole point of provenance).
  const currentCounts = new Map<string, number>()
  for (const element of current) {
    const hash = hashElement(element)
    currentCounts.set(hash, (currentCounts.get(hash) ?? 0) + 1)
  }

  const merged: unknown[] = []
  const owned = new Set<string>()
  const declined: ArrayMergeDeclined[] = []

  // Dedupe declined reports by (reason, hash): a user who wrote the same squatting
  // element twice, or a desired list with a duplicate the user removed, yields one
  // diagnostic per disputed identity, not one per raw occurrence.
  const declinedKeys = new Set<string>()
  const declineOnce = (
    reason: ArrayMergeReason,
    hash: string,
    element: unknown,
  ): void => {
    const key = `${reason}:${hash}`
    if (declinedKeys.has(key)) return
    declinedKeys.add(key)
    declined.push({ reason, element })
  }

  // Case 1 + 2: walk `current` in order, preserving the user's ordering for the
  // elements we keep.
  for (const element of current) {
    const hash = hashElement(element)

    if (!previouslyOwned.has(hash)) {
      // Case 1: the user's element. Preserved in place, untouched, ALWAYS —
      // including a user's duplicate, which we never drop.
      merged.push(element)
      // A user element whose content equals one we desire is a squatter: we must
      // not add our duplicate later and we report the collision. It never enters
      // `owned` (the user's elements never enter the owned set).
      if (desiredHashes.has(hash)) {
        declineOnce('user-squatter-collision', hash, element)
      }
      continue
    }

    // A hash we owned that appears more than once on disk is AMBIGUOUS: we cannot
    // distinguish our copy from a user's identical duplicate. Preserve EVERY
    // occurrence and own NONE of the hash (relinquishing it), so a later run never
    // deletes a copy that might be the user's. Reported once. (Removing them here
    // would drop the user's appended copy; when the base later drops the element,
    // owning it would remove BOTH — the exact data loss this guards.)
    if ((currentCounts.get(hash) ?? 0) > 1) {
      merged.push(element)
      declineOnce('owned-duplicate-ambiguous', hash, element)
      continue
    }

    // Case 2: proven ours, a single occurrence.
    if (desiredHashes.has(hash)) {
      // Still desired: keep it and re-own it.
      merged.push(element)
      owned.add(hash)
      continue
    }
    // The base dropped it (no longer desired): removed, not written back.
  }

  // Case 3: walk `desired` in fragment order, appending the genuinely new
  // elements AFTER the user's kept elements.
  //
  // `appendedNew` dedupes our own additions: a `desired` list with two equal
  // elements appends the first only.
  const appendedNew = new Set<string>()
  for (const element of desired) {
    const hash = hashElement(element)

    // Present in `current` already: the current-walk decided its fate (kept as
    // ours, preserved as a user squatter, or dropped). Nothing to append.
    if (currentHashes.has(hash)) continue

    // Our own duplicate within `desired`: first occurrence wins.
    if (appendedNew.has(hash)) continue

    if (previouslyOwned.has(hash)) {
      // We owned it and it is gone from `current`: the user removed it (or edited
      // it so its hash no longer matches, which reads as "gone"). Do NOT re-add;
      // report `owned-element-removed`, mirroring the KEY model's refusal to
      // re-create a user-deleted owned key.
      declineOnce('owned-element-removed', hash, element)
      continue
    }

    // Genuinely new: append it and own it.
    merged.push(element)
    owned.add(hash)
    appendedNew.add(hash)
  }

  return { merged, owned: [...owned], declined }
}

export type { ArrayMergeReason, ArrayMergeDeclined, ArrayMergeResult }
export { reconcileArray }
