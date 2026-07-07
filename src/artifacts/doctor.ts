// Disk-state verification for the unified ownership ledger: does each owned
// artifact still match its recorded proof? Staleness against current config
// is each surface's own concern; this answers only "is what we own intact".

import fs from 'node:fs'
import path from 'node:path'

import { hashText } from '../validation.ts'
import { type OwnedArtifact, type OwnedEntryArtifact } from './ledger.ts'
import { type OwnedEntryFormatStrategy } from './owned-entry.ts'

type OwnedArtifactIssue = {
  entry: OwnedArtifact
  /**
   * missing: nothing at the path; diverged: a file whose content no longer
   * hashes to the proof (or a non-file where a file should be); retargeted: a
   * symlink pointing somewhere other than the recorded target (or a
   * non-symlink where a link should be).
   */
  state: 'missing' | 'diverged' | 'retargeted'
}

/**
 * Resolves the format strategy for an owned-entry record so doctor can read and
 * canonicalize its managed entries on disk. Returns undefined when no strategy
 * is known. Production has no resolver yet (JSONC/TOML strategies are later
 * beads), so doctor's default resolves nothing and per-entry disk state cannot
 * be judged; tests inject a resolver to exercise the per-entry report.
 */
type OwnedEntryStrategyResolver = (
  record: OwnedEntryArtifact,
) => OwnedEntryFormatStrategy | undefined

/**
 * The on-disk state of one managed entry inside a user-owned native config file,
 * relative to its recorded proof:
 *
 * - `managed`: the entry is present and its canonical value hashes to the ledger
 *   proof — intact, agentplan's.
 * - `drifted`: the entry is present but its canonical value no longer matches the
 *   proof — the user edited it, so it is theirs now.
 * - `absent`: no such entry in the file — it was removed out from under the lock.
 * - `file-unreadable`: the file is missing or does not parse, so no entry can be
 *   read. A disk problem.
 * - `strategy-unresolvable`: this build has no format strategy for the record's
 *   file, so doctor cannot judge it at all. NOT a disk problem — the file may be
 *   perfectly intact; e.g. a lock written by a build that manages this format,
 *   read by one that does not. Kept distinct from `file-unreadable` so a mixed
 *   lock never mislabels a healthy file as broken.
 */
type OwnedEntryDiskState =
  | 'managed'
  | 'drifted'
  | 'absent'
  | 'file-unreadable'
  | 'strategy-unresolvable'

type OwnedEntryDoctorRow = {
  record: OwnedEntryArtifact
  name: string
  state: OwnedEntryDiskState
}

/**
 * Judges every managed entry of every owned-entry record against its recorded
 * proof on disk, per {@link OwnedEntryDiskState}. A record with no resolvable
 * strategy reports every entry `strategy-unresolvable` (doctor cannot read the
 * format, says so, and never guesses intact). With a strategy, the file is
 * parsed once (fail-closed: a missing or unparseable file makes every entry
 * `file-unreadable`), then each entry's canonical hash is compared to the
 * ledger. No production surface emits these records yet.
 */
function doctorOwnedEntriesOnDisk(
  records: OwnedEntryArtifact[],
  rootDir: string,
  resolveStrategy: OwnedEntryStrategyResolver,
): OwnedEntryDoctorRow[] {
  const rows: OwnedEntryDoctorRow[] = []

  for (const record of records) {
    const strategy = resolveStrategy(record)
    const names = Object.keys(record.entries).sort()

    if (!strategy) {
      for (const name of names) {
        rows.push({ record, name, state: 'strategy-unresolvable' })
      }
      continue
    }

    let doc: unknown
    try {
      doc = strategy.parse(
        fs.readFileSync(path.join(rootDir, record.path), 'utf8'),
      )
    } catch {
      doc = undefined
    }

    for (const name of names) {
      if (doc === undefined) {
        rows.push({ record, name, state: 'file-unreadable' })
        continue
      }
      const current = strategy.extractEntryValue(doc, name)
      if (current === undefined) {
        rows.push({ record, name, state: 'absent' })
        continue
      }
      const matches =
        strategy.hashCanonicalValue(current) === record.entries[name]
      rows.push({ record, name, state: matches ? 'managed' : 'drifted' })
    }
  }

  return rows
}

function doctorOwnedArtifactsOnDisk(
  entries: OwnedArtifact[],
  rootDir: string,
): OwnedArtifactIssue[] {
  const issues: OwnedArtifactIssue[] = []

  for (const entry of entries) {
    const absolutePath = path.join(rootDir, entry.path)

    if (entry.kind === 'file') {
      let stats
      try {
        stats = fs.lstatSync(absolutePath)
      } catch {
        issues.push({ entry, state: 'missing' })
        continue
      }
      if (!stats.isFile()) {
        issues.push({ entry, state: 'diverged' })
        continue
      }
      const content = fs.readFileSync(absolutePath, 'utf8')
      if (hashText(content) !== entry.contentHash) {
        issues.push({ entry, state: 'diverged' })
      }
      continue
    }

    // Owned-entry records prove ownership per server entry, not by a whole-file
    // or symlink disk proof, so the file-vs-symlink integrity check here does not
    // apply. Their per-entry doctoring lives in doctorOwnedEntriesOnDisk; callers
    // route them there, so this skip is only a defensive backstop.
    if (entry.kind === 'owned-entries') continue

    let target: string
    try {
      target = fs.readlinkSync(absolutePath)
    } catch {
      issues.push({
        entry,
        state: fs.existsSync(absolutePath) ? 'retargeted' : 'missing',
      })
      continue
    }
    if (target !== entry.linkTarget) {
      issues.push({ entry, state: 'retargeted' })
    }
  }

  return issues
}

export { doctorOwnedArtifactsOnDisk, doctorOwnedEntriesOnDisk }
export type {
  OwnedArtifactIssue,
  OwnedEntryDiskState,
  OwnedEntryDoctorRow,
  OwnedEntryStrategyResolver,
}
