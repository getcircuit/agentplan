---
description: ADR for array-element ownership in the settings surface. agentplan owns individual ELEMENTS of an array inside a co-authored config (Claude's permissions.allow, deny), identified by content hash, so a base config can contribute policy entries that merge with the user's own without clobbering them. Generalizes design-04's per-entry proof model from keys to array elements, and lifts the design-06 "reject arrays" ceiling.
---

# Design 08: Array-element provenance merge

Status: IMPLEMENTED on `feat/native-files`. Follows a self-review (gpt terra, adversarial) of the design-06 reshape that found own-all owns an array-containing value (Claude's `permissions`) wholesale, clobbering the user's own elements, while the docs promised it could not. This ADR is the real answer to "can't we merge?": own the elements agentplan wrote, keep the user's, and when ownership cannot be proven, decline and say why. It reuses the [design-04](design-04-native-config-owned-entries.md) owned-entry proof model at one finer grain, and lifts the [design-06](design-06-settings.md) non-scalar ceiling for arrays.

## Problem

A settings key can hold an array the user co-authors WITHIN the value. The canonical case is Claude's `permissions`:

```jsonc
{
  "permissions": {
    "allow": ["WebSearch", "Bash(gh *)"], // a base wants to distribute these
    "deny": ["EnterPlanMode"], // the user adds their own here too
  },
}
```

design-06 owns a key's WHOLE value. For a scalar (`model`) or a wholly-authored object (`statusLine`) that is correct. For an array it is data loss: owning `permissions` wholesale overwrites any `allow`/`deny` element the user appended, and re-writes it on every `generate`. design-06's v1 stance was therefore to REJECT a key whose value is an array (`settings-non-scalar-value`), naming array-element ownership the deferred ceiling ("no stable sub-identity").

But the reject stance has two failures the self-review exposed:

1. It only catches a TOP-LEVEL array value. An OBJECT value whose children are arrays (exactly `permissions`) slips through the `Array.isArray(value)` guard and is owned wholesale. So own-all a full `.claude/settings.json` silently clobbers the user's permission arrays.
2. Rejecting blocks the real use case. Distributing a baseline policy (a shared `allow` list every teammate should have, that they also extend) is precisely what a base config exists to do. "Reject" says agentplan cannot distribute policy at all.

The fragment-is-curated premise removes the TOPOLOGY arrays (sibling-repo access dissolves when agentplan materializes at the workspace root, see [design-06](design-06-settings.md)), but the POLICY arrays (`allow`/`deny`) remain, and they are co-authored. They need to merge, not clobber and not be refused.

## Decision

Generalize the owned-entry proof model from KEYS to array ELEMENTS. An owned key whose value contains an array no longer owns the whole array; it owns the individual ELEMENTS agentplan wrote, identified by CONTENT HASH, and merges them with the user's elements. Ownership that cannot be proven is declined and reported with a structured diagnostic, never guessed.

This is not a new mechanism. It is design-04's per-entry proof (a per-entry hash, drift-preserve, decline-on-unproven, squatter-preserve) applied one grain down, with the entry identity being the element's content instead of a key name.

### Element identity

An array element has no key, so its identity is the stable-stringified hash of its own value (`stableStringify(element)` then the same content hash the owned-entry ledger already uses). Two elements with equal content share an identity; that is intentional and is handled by the same decline path a same-value key squatter takes.

### The merge, on one array leaf at path `P`

Let `desired` be the fragment's elements at `P`, `current` the target file's live elements at `P`, and `previouslyOwned` the set of element hashes agentplan recorded for `P` in the lock. Mirroring `entryProofPasses = currentHash === previousHash` exactly, one grain down:

- Every `current` element whose hash is NOT in `previouslyOwned` is the USER's. It is preserved, untouched, in place.
- A `desired` element already present in `current`:
  - present AND its hash is in `previouslyOwned`: proven ours, it stays (still desired).
  - present but NOT in `previouslyOwned`: a user SQUATTER of identical content. Declined: not claimed, not duplicated, left as the user's. Reported (`user-squatter-collision`).
- A `desired` element NOT present in `current`:
  - never ours (hash not in `previouslyOwned`): a new element, added.
  - was ours (hash in `previouslyOwned`) but the user removed it: NOT re-added. Removing an owned element is the analogue of a user deleting an owned key, which the proof model declines to re-create. Reported (`owned-element-removed`).
- A `previouslyOwned` element no longer `desired`:
  - still present in `current`: proven ours, removed (the base dropped it).
  - already absent: nothing to do.

The new lock record for `P` is the set of hashes of the `desired` elements agentplan actually placed (the ones it owns after this run). The user's elements never enter the owned set, so they are never removed on a later run.

Ordering: agentplan's elements are appended after the user's live elements, in fragment order. `allow`/`deny` are order-insensitive sets, so append is stable and diff-clean; deeper order semantics are out of scope.

### The structured diagnostic

The ambiguous cases (`user-squatter-collision`, `owned-element-removed`, `owned-duplicate-ambiguous`) do not fail the run and do not mutate the disputed element. They emit one structured diagnostic per disputed element, carrying provenance and a reason so the user (or an agent reading the report) knows exactly what was left alone and why:

```
code:     settings-array-merge-declined
severity: warning
key:      "permissions"                    // the owned top-level key
path:     ["permissions", "allow"]         // the array leaf inside it
reason:   user-squatter-collision | owned-element-removed | owned-duplicate-ambiguous
owned:    [ <hashes of the elements agentplan owns at this path> ]
conflict: [ <the specific element(s) left to the user> ]
detail:   "This element matches one you wrote, one agentplan previously owned
           and you removed, or one that appears more than once so its identity
           is ambiguous. It is preserved and left to you, not overwritten,
           duplicated, re-added, or deleted."
```

`reason` is a closed enum of three members so the report can group and explain:

- `user-squatter-collision`: you independently wrote an element equal to one the fragment wants, which agentplan never owned on disk. Kept as yours, not claimed, not duplicated.
- `owned-element-removed`: an element agentplan previously owned is gone from the file (you removed or edited it). Not re-added, mirroring the key model's refusal to re-create a user-deleted owned key.
- `owned-duplicate-ambiguous`: a hash agentplan owned appears more than once on disk. agentplan cannot tell its copy from your identical duplicate, so every copy is preserved and it relinquishes the hash rather than delete a copy that might be yours.

`owned`/`conflict` are the provenance a reader needs to act. This is the honest core of the design: merge on proof, explain on doubt.

A separate warning, `settings-array-merge-datetime-unsupported`, is emitted per owned key left untouched because rewriting it would re-serialize a TOML datetime (see the named ceiling below). It rides the same non-fatal report channel.

### Reserved and structural guards, unchanged

An array leaf under a RESERVED key (the MCP block, VS Code `inputs`) is still a hard reject: element merge never reaches a key another surface owns. A value that is neither scalar, object, nor array (a function-like or otherwise unrepresentable node cannot occur in parsed JSON/TOML) is not a concern. Objects are still merged structurally (recurse into their keys); only arrays switch to element ownership.

## Riding the owned-entry engine

The per-harness splicer already edits JSON (jsonc-parser) and TOML (smol-toml) in place and records per-entry hashes. The extension is:

1. **Element hashing**: `stableStringify(element)` then the ledger's content hash, reused, not reinvented.
2. **Recursive descent**: when an owned key's value is an object, recurse into its keys; when it is an array, switch to the element merge above. The lock stores element-hash sets keyed by `(surfaceId, topLevelKey, jsonPath)`, a DISTINCT namespace from the whole-value key hash so a key that is a scalar today and an array tomorrow migrates cleanly.
3. **Splice**: BOTH the JSON and TOML writes are ELEMENT-LEVEL SURGICAL. Neither re-serializes an owned key's whole value; each applies edits AT EXACT PATHS (`OwnedEntrySplice` on the strategy, driven from `settings-merge.ts` via `computeSurgicalEdit`): remove our stale elements by index (descending, so indices never shift), append our new elements at the array end, and set/remove scalar leaves. The user's element nodes AND their comments survive untouched, because the bytes around our edits are never rewritten. An absent array leaf is created whole (no user content to preserve there). A co-authored top-level CONTAINER key is NEVER deleted, even when stripping our elements leaves it empty (`permissions: []` and `permissions: {}` stay); only a fully agentplan-owned scalar key removes a key, and that rides the separate whole-value owned-entry path, not this merge. After applying the edits the result is re-parsed and netted: each edited key's value must hash to the intended merge, and every other top-level key must be residue-equal, or the whole operation declines and touches nothing.

   The two strategies implement the primitive differently: JSON uses jsonc-parser's position-aware `modify`; TOML (phase 2) reuses its line-classification span machinery (`scanDocument` as the confident-file gate, `parseTableHeader`/`indexOfTopLevelEquals`) to locate an assignment's value span and rewrite ONLY it, inserting a `key = value` (creating a `[table]` header when the nested table is absent) when the leaf is new. A TOML array leaf is rewritten at LEAF LEVEL — the current array is read, the element removed/appended, and only the array's value span re-emitted — so everything OUTSIDE the array (a datetime sibling, other keys, comments on other keys, the container) is preserved. A comment INSIDE a merged TOML array is re-rendered away; that is the one named TOML ceiling (see below).

## Teardown (`clean`)

`clean` strips a `settings-array:<id>` record's owned elements through the SAME uniform three-phase transaction as every other lock record (whole file, symlink, MCP/settings owned-entry). It predicts each record's strip read-only and the claim that would survive, then it writes the new lock (or deletes it when nothing survives) BEFORE stripping any content, then it strips. Writing the lock first REVOKES the stripped records' authority atomically, so a crash between the lock write and the strips, or a strip that re-proves-and-declines, only ever orphans agentplan's own content, never leaves a stale claim. The commit executes an array strip only against the exact file bytes Phase A planned; a changed target is left in place under the already-reduced claim.

For an array record this means: when the run finishes by DELETING the lock (nothing survives), the elements are stripped and the record leaves with the lock. When the lock SURVIVES (another record drifted), the elements are stripped and the lock is REWRITTEN dropping the record's claim, so no stale element hash lingers to delete a matching element the user re-adds. If the splicer cannot edit the element (a reformatted multi-line array, an inline-table element, a JSON interior comment), the strip declines against the parsed file and RE-PROVES ownership against the live document (`reproveOwnership`), keeping only elements still on disk and relinquishing the rest; the element is orphaned in place but its claim is accurate. The retain-byte-for-byte path is now reserved for a single condition, and it is whole-lock, not array-specific: if any raw lock record cannot be parsed at all (a malformed or newer-version record), the lock cannot be safely rewritten (a `JSON.parse`/`stringify` round-trip would collapse duplicate members, round unsafe integers, and normalize whitespace), so `clean` fails closed and strips NOTHING, leaving every record and the lock byte-for-byte until the user repairs or regenerates.

The old array-only preflight (strip only on the delete path, otherwise leave array records untouched) is gone: it was a workaround for the lack of a safe lock rewrite, which the revoke-first transaction now provides for every record kind.

## Out of scope (named ceilings)

- **Array-of-objects element identity beyond content.** An element that is itself an object is identified by its whole content hash. Two structurally-different-but-semantically-equal objects (key order aside, which stable-stringify normalizes) are treated as distinct. There is no per-object-field merge WITHIN an array element; that is a further grain we do not take. This whole-content identity is the JSON reality; a TOML array of object (inline-table) elements is UNSUPPORTED entirely (next bullet).
- **Order-significant arrays.** Append-after-user is the only placement. A base that needs its elements at a specific index is out of scope.
- **TOML arrays of inline-table (object) elements** are UNSUPPORTED, not merged. The TOML value renderer (`renderTomlValue`) has no inline representation for a plain object, so any owned TOML array containing one (`rules = [{ name = "..." }]`) cannot be re-rendered: the splice throws `spliceUneditable` and the whole operation declines (`settings-write-declined`), nothing is written, no data is lost. Ownership is handled by the re-prove path (below) — a decline retains only what still proves out on disk. Inline-table serialization is out of scope; a base that needs to distribute object array elements to TOML is out of scope. (The JSON path DOES merge object array elements by whole-content hash.)
- **TOML array-of-tables** (`[[x]]`) is UNSUPPORTED, not merged. The conservative TOML splicer cannot delimit an array-of-tables span, so it unconditionally declines any file containing one (`toml-strategy.ts`, pinned by `toml-strategy.test.ts`): the settings write declines whole (`settings-write-declined`), nothing is written, no data is lost. There is no array-of-tables element identity; a base that needs to distribute `[[...]]` entries is out of scope.
- **Comments inside a merged SINGLE-LINE TOML array.** A single-line TOML array (`allow = ["A", "B"]`) merges: the array-merge rewrites its whole value span at leaf level, so a comment written INSIDE that single-line array literal is re-rendered away. Everything OUTSIDE the array is preserved: sibling keys, comments on OTHER keys, blank lines, the table header, and the container. This is the accepted TOML-only ceiling; the JSON path preserves in-array comments (jsonc-parser edits around them). A MULTI-LINE TOML array never reaches this rewrite at all — it is declined whole (next bullet), so this inner-comment ceiling only ever applies to arrays written on one line.
- **Multi-line TOML arrays.** The line-oriented TOML splicer (`scanDocument`) only spans an array written on ONE line. An owned array a user reformats across multiple lines (`allow = [` … `]`) is un-spliceable: a merge that needs to edit it throws `spliceUneditable`, so the whole operation declines (`settings-write-declined`) and the file is untouched. Critically, the decline RE-PROVES and RETAINS the prior `settings-array:<id>` ownership: a multi-line array still PARSES, so `declinedMerge` re-proves each prior path against the live document (`reproveOwnership`) and keeps the owned element that is still present exactly once, rather than orphaning it. A JSON multi-line array has no such ceiling — jsonc-parser edits it in place. Re-collapsing the TOML array onto one line lets the merge resume.
- **JSON array element with an interior comment.** The comment-aware JSON removal deletes exactly an element's token span plus its single binding comma, as disjoint edits, so a comment on a neighbor or elsewhere in the array is never in the removed span. The one case it cannot serve is a comment wedged INSIDE a composite element's own span (an annotated array/object element): removing that element would delete the comment. Rather than eat it, the removal declines (the splice primitive throws, and the caller nets it into a whole-operation decline that leaves the element in place). The file still PARSES, so the decline re-proves ownership against the live document (`reproveOwnership`) instead of restoring stale authority: an owned element reconciliation already saw was removed at a SIBLING path is relinquished, so a user's later identical element is never mistaken for ours and deleted (the design-08 decline-path data-loss BLOCKER). Scalar elements never hit this — a string/number has no interior comment.
- **TOML datetimes agentplan would OWN.** A TOML datetime (offset/local datetime, local date, or local time) cannot be re-serialized without losing precision or offset: agentplan retains no source literal, and re-emitting truncates to milliseconds and normalizes the zone. So agentplan NEVER re-serializes a datetime. Because the surgical write edits ONLY owned leaves, a user datetime that is a SIBLING of a merged array is PRESERVED byte-for-byte and the array still merges — no decline. The fail-close is NARROW: only a datetime agentplan would itself write declines — a fragment shipping a datetime scalar at an owned leaf, or a datetime as an element of an owned array. That owned key is left byte-for-byte untouched and a `settings-array-merge-datetime-unsupported` warning fires (`settings-merge.ts`, via `editsCarryDatetime`). An array-free owned key whose value contains a datetime is pre-declined in the planner (`settings-plan.ts`) before it reaches the whole-value serializer, for the same reason. As defense-in-depth the TOML serializer itself throws on a `Date` rather than emit a lossy value or an empty table, so a datetime that is the whole owned value declines the write with a `settings-write-declined` error.

## Relationship to design-04/05/06

design-05 and design-06 deferred array-element ownership for "no stable sub-identity." Content hash IS a working identity for the happy path AND a drift detector (a changed element no longer hashes to an owned hash), and the decline-plus-structured-diagnostic path is exactly what makes the no-stable-slot cases safe instead of fatal. So this ADR does not contradict the deferral; it supplies the identity and the safety valve the deferral was waiting on. The design-06 `settings-non-scalar-value` REJECT for arrays has been replaced by this merge, and the diagnostic code retired.

## Increments

1. This design doc.
2. Element identity (stable-stringify + content hash) and the lock element-hash record shape, keyed by `(surfaceId, topLevelKey, jsonPath)`.
3. The merge strategy/executor: own elements by hash, the four-case reconciliation above, decline on drift/squatter.
4. Resolver + planner: stop rejecting array-valued keys; recurse objects, route array leaves to element merge; wire the merge operations through the owned-entry apply path.
5. The `settings-array-merge-declined` structured diagnostic (provenance + reason enum), surfaced in the report grouped by reason.
6. Tests and docs (usage.md + design-06 cross-link).

## Test matrix (e2e per scenario)

Merge a base `allow` list into a user's `allow`, both survive; the base drops one of its own elements, it is removed, the user's stay; the user appends an element, it survives every regenerate; the user removes a base element, it is NOT re-added and a `owned-element-removed` diagnostic fires; the user independently writes an element identical to a base element (squatter), it is not duplicated or claimed and a `user-squatter-collision` diagnostic fires; the user edits a base-owned element, the old hash is gone so it is preserved (drift) and not duplicated; a nested `permissions.allow` AND `permissions.deny` both merge independently; an array leaf under a reserved key is still hard-rejected; own-all a fragment whose `permissions` object holds arrays merges the arrays and owns the scalar siblings; a scalar key that becomes an array across runs migrates without a spurious clobber; an array-containing TOML key with a user datetime SIBLING merges surgically while the datetime survives byte-for-byte (no decline); a fragment shipping a datetime agentplan would OWN (a scalar leaf or an array element) is declined narrowly with a `settings-array-merge-datetime-unsupported` warning and nothing is written lossily; a top-level datetime key is pre-declined without writing an empty table; a comment on a TOML sibling key survives a merge; a user-authored empty TOML array container is not deleted on teardown.
