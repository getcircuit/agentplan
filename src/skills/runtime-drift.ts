// The recompute-vs-ledger drift check for skill runtime artifacts.
//
// `list` and `doctor` recompute the desired skill inventory from config +
// on-disk sources; neither reads the pre-ledger `lock.skills` snapshot. That
// leaves one gap: a skill that was materialized (so the `skill:` ledger entry
// and its runtime artifact exist) but whose source was deleted or removed from
// config WITHOUT a regenerate. Recompute yields nothing for it, so the runtime
// artifact — a dangling managed symlink or an orphaned proxy file — matches no
// desired entry and would otherwise go unreported.
//
// This helper closes that gap uniformly for LINKED (symlink / linkTarget) and
// PROXIED (file / contentHash) skills by comparing the recomputed-desired
// runtime names against the `skill:`-prefixed ledger entries: any ledger
// artifact that is no longer desired AND still matches its recorded proof on
// disk is a stale managed runtime skill that `generate` would clean up. Both
// surfaces call this one helper so their drift verdicts cannot diverge.

import fs from 'node:fs'
import path from 'node:path'

import { doctorOwnedArtifactsOnDisk } from '../artifacts/doctor.ts'
import { isSafeRuntimeName, parseOwnedArtifacts } from '../artifacts/ledger.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { markerOwnedPackageHash } from '../managed-packages.ts'

const SKILL_ID_PREFIX = 'skill:'

/** Recovers the runtime directory name a `skill:`-prefixed ledger id encodes. */
function runtimeNameFromLedgerId(id: string): string {
  return id.slice(SKILL_ID_PREFIX.length)
}

/**
 * Returns the runtime names of stale managed skill artifacts: every
 * `skill:`-prefixed ledger entry whose runtime name is no longer desired but
 * which still matches its recorded proof on disk (an intact symlink or an
 * intact proxy file). A ledger entry that already failed its proof
 * (missing/diverged/retargeted) is not returned here — it is the user's now, or
 * already reported by the generic owned-artifact disk check.
 *
 * @param lock parsed lock object (its `artifacts` section is read)
 * @param expectedRuntimeNames the runtime names the current recompute wants
 * @param rootDir workspace root the ledger paths are relative to
 */
function staleLedgerRuntimeSkillNames({
  expectedRuntimeNames,
  lock,
  rootDir,
}: {
  expectedRuntimeNames: Set<string>
  lock: Record<string, unknown>
  rootDir: string
}): string[] {
  const skillArtifacts = parseOwnedArtifacts(lock.artifacts).filter(
    (entry): entry is OwnedArtifact =>
      entry.id.startsWith(SKILL_ID_PREFIX) &&
      // A traversing `skill:` id (e.g. `skill:../../victim`) is not a real
      // runtime name; skip it so it is never reported as a stale skill or used
      // to gate the runtime sweep, mirroring the reconciler's skip.
      isSafeRuntimeName(runtimeNameFromLedgerId(entry.id)) &&
      !expectedRuntimeNames.has(runtimeNameFromLedgerId(entry.id)),
  )

  if (skillArtifacts.length === 0) return []

  // An entry with a disk issue no longer proves ownership: it is either gone or
  // the user's. Only intact artifacts (no issue) are proven-managed leftovers.
  const failedProof = new Set(
    doctorOwnedArtifactsOnDisk(skillArtifacts, rootDir).map(
      (issue) => issue.entry.id,
    ),
  )

  return skillArtifacts
    .filter((entry) => !failedProof.has(entry.id))
    .map((entry) => runtimeNameFromLedgerId(entry.id))
    .sort()
}

/**
 * Returns desired marker-owned runtime packages that the lock does not record.
 *
 * A marker proves Agentplan generated the copied package, while the unified
 * ledger is the ownership record used by later generation and cleanup. Keeping
 * one without the other leaves a partially migrated runtime.
 */
function missingLedgerRuntimeSkillNames({
  expectedRuntimeNames,
  lock,
  rootDir,
}: {
  expectedRuntimeNames: Set<string>
  lock: Record<string, unknown>
  rootDir: string
}): string[] {
  const recordedNames = new Set(
    parseOwnedArtifacts(lock.artifacts)
      .filter((entry) => entry.id.startsWith(SKILL_ID_PREFIX))
      .map((entry) => runtimeNameFromLedgerId(entry.id)),
  )

  return [...expectedRuntimeNames]
    .filter(
      (runtimeName) =>
        !recordedNames.has(runtimeName) &&
        markerOwnedPackageHash(
          path.join(rootDir, '.agents/skills', runtimeName),
        ) !== null,
    )
    .sort()
}

/**
 * Reads and parses a lock file for the drift check. Returns an empty object
 * when the file is absent or malformed: with no authoritative ledger there is
 * nothing to prove stale, and any real breakage is reported by the doctor's
 * own lock-shape checks.
 */
function readLockForDrift(lockPath: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export {
  missingLedgerRuntimeSkillNames,
  readLockForDrift,
  staleLedgerRuntimeSkillNames,
}
