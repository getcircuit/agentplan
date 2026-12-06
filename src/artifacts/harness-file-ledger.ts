import type { ArtifactOutcome } from './materialize.ts'
import type { OwnedArtifact } from './ledger.ts'

/** The harness-file variant of the ledger union, narrowed for its builder. */
type HarnessFileArtifact = Extract<OwnedArtifact, { kind: 'harness-file' }>

/**
 * One materialization outcome keyed by root-relative path. Mirrors the relevant
 * fields of {@link ArtifactOutcome} (`rootRelativePath` renamed to `path`,
 * `operation` dropped): the transition only cares which path was touched and
 * how it resolved, not whether the touch was a write or a removal — that is
 * already implied by which input list the outcome arrives in.
 */
type HarnessFileOutcome = { path: string; result: ArtifactOutcome['result'] }

/**
 * Derives the NEXT harness-file ledger from the prior ledger, this run's desired
 * records, and the per-path materialization outcomes. Pure: no filesystem, no
 * clock, no I/O. The result is the authoritative harness-file section for the
 * lock about to be written.
 *
 * The transition table below is keyed by path over the union of prior
 * and desired paths. Desired paths are writes; prior paths with no desired write
 * are removals:
 *
 * | prior record? | this run                         | next record            |
 * | ------------- | -------------------------------- | ---------------------- |
 * | none          | write applied / unchanged        | record desired proof   |
 * | none          | write declined (squatter)        | NO record              |
 * | exists        | write applied / unchanged        | record desired proof   |
 * | exists        | write declined (edited on drift) | RETAIN prior record    |
 * | exists        | removal applied / missing        | drop (no record)       |
 * | exists        | removal declined (edited)        | RETAIN prior record    |
 *
 * The load-bearing rows are the two RETAINs and the squatter NO-record: a
 * `declined` outcome NEVER discards a prior record and NEVER creates a new one.
 * Recording the desired proof on applied/unchanged naturally carries any content
 * or exec-bit change, since the desired record already holds the new proof.
 *
 * TRADEOFF — squatter protection over crash recovery. An unowned
 * byte-identical squatter and a harness file written just before a crash (pre-lock)
 * are indistinguishable on rerun: both are "path exists, no prior record, this run
 * adopts nothing new." This function chooses squatter protection — the
 * `none + declined -> no record` row leaves the user's pre-existing file
 * unclaimed. The cost is that a pre-lock crash can orphan a freshly created
 * harness file (removable by hand); auto-recovering it would require adopting
 * byte-identical files, which would also silently adopt user squatters. Real
 * recovery needs a write-ahead journal, out of scope for v1. Do NOT "fix" the
 * squatter row into an adopt: it would trade this protection away.
 *
 * Caller contract: each input list (`prior`, `desired`, `writeOutcomes`,
 * `removalOutcomes`) must have unique paths — planning guarantees this via its
 * duplicate-`to` validation. A duplicate path within any one list throws: a
 * silent last-wins resolution would make ownership order-dependent (e.g. a
 * `declined` then `applied` outcome for the same path would adopt a squatter,
 * while the reverse would not). The throw is a programming-error backstop
 * against a planner regression, consistent with the repo treating path
 * collisions as planner bugs.
 *
 * `desired` and `removalOutcomes` partition the path space — a path is either
 * written (in `desired`) or removed (a prior path with no desired write), never
 * both. If a caller violates that and a path appears in both, the desired/write
 * branch wins and the removal outcome is ignored. A prior-record path with no
 * outcome at all is RETAINED: "no outcome" means nothing touched the file this
 * run, so its claim stands unchanged.
 *
 * @throws if any input list contains a duplicate path.
 */
function deriveHarnessFileLedger(input: {
  prior: HarnessFileArtifact[]
  /** What the plan wanted to write this run; its proof is recorded on success. */
  desired: HarnessFileArtifact[]
  /** Outcome per desired path (a write). */
  writeOutcomes: HarnessFileOutcome[]
  /** Outcome per prior path that had no desired write (a removal). */
  removalOutcomes: HarnessFileOutcome[]
}): HarnessFileArtifact[] {
  // Fail loud on a duplicate path within any single input list, BEFORE the
  // transition runs. Building the maps below is last-wins, so a duplicate would
  // otherwise silently resolve by input order and make ownership non-
  // deterministic. A correct caller (.5's duplicate-`to` validation) never
  // trips this; a planner regression does, and we want it to crash, not corrupt.
  assertUniquePaths(input.prior, 'prior')
  assertUniquePaths(input.desired, 'desired')
  assertUniquePaths(input.writeOutcomes, 'writeOutcomes')
  assertUniquePaths(input.removalOutcomes, 'removalOutcomes')

  const priorByPath = new Map(
    input.prior.map((record) => [record.path, record]),
  )
  const desiredByPath = new Map(
    input.desired.map((record) => [record.path, record]),
  )
  const writeResultByPath = new Map(
    input.writeOutcomes.map((outcome) => [outcome.path, outcome.result]),
  )
  const removalResultByPath = new Map(
    input.removalOutcomes.map((outcome) => [outcome.path, outcome.result]),
  )

  // Sorted union of prior and desired paths, so the emitted ledger is
  // deterministic regardless of input order (keeps the lock diff-clean when a
  // user commits it, mirroring the owned-entry serializer).
  const paths = [
    ...new Set([...priorByPath.keys(), ...desiredByPath.keys()]),
  ].sort()

  const next: HarnessFileArtifact[] = []
  for (const path of paths) {
    const prior = priorByPath.get(path)
    const desired = desiredByPath.get(path)

    if (desired) {
      // Write branch (wins over removal if a caller mistakenly lists a path in
      // both). Record the fresh proof only when the write proved ownership.
      const result = writeResultByPath.get(path)
      if (result === 'applied' || result === 'unchanged') {
        next.push(desired)
      } else if (prior) {
        // Declined on drift (or, defensively, any non-success/absent outcome):
        // never discard the prior claim, never overwrite it with an unproven
        // desired proof. The file stays managed-but-drifted so doctor and the
        // future runs still see it.
        next.push(prior)
      }
      // else: no prior + not applied/unchanged => squatter, left unclaimed.
      continue
    }

    // Removal branch: a prior record with no desired write. Drop the claim only
    // when the file is provably gone; retain it on a declined removal (the user
    // edited the file we were about to orphan) or when nothing touched it.
    if (prior) {
      const result = removalResultByPath.get(path)
      if (result !== 'applied' && result !== 'missing') {
        next.push(prior)
      }
    }
  }

  return next
}

/**
 * Throws a clear, named error if two items in `items` share a `path`. The list
 * name is included so a planner regression points straight at the offending
 * input rather than surfacing as a corrupted lock later.
 */
function assertUniquePaths(items: { path: string }[], listName: string): void {
  const seen = new Set<string>()
  for (const item of items) {
    if (seen.has(item.path)) {
      throw new Error(
        `duplicate harness-file path in ${listName}: ${item.path}`,
      )
    }
    seen.add(item.path)
  }
}

export { deriveHarnessFileLedger }
export type { HarnessFileOutcome, HarnessFileArtifact }
