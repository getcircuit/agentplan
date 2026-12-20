import type {
  CleanArrayEntryReport,
  CleanArtifactReport,
  CleanOwnedEntryReport,
  CleanResult,
} from '../../clean.ts'
import { stdoutColor } from './colors.ts'
import type { StyleTextStyle } from './colors.ts'

/** The report label for one cleaned artifact, in the clean command's vocabulary. */
function cleanArtifactLabel(report: CleanArtifactReport): {
  state: string
  color: StyleTextStyle
} {
  if (report.state === 'removed') return { state: 'removed', color: 'yellow' }
  if (report.state === 'preserved') {
    return { state: 'preserved (user-edited)', color: 'cyan' }
  }

  return { state: 'missing', color: 'dim' }
}

/**
 * One display row per removed or preserved managed entry of an owned-entry
 * record, in `path :: entry` form. Removed and preserved (drifted) entries are
 * shown; 'missing' entries are non-events and hidden, matching the artifact
 * rows. A record whose strategy could not be resolved is shown as one untouched
 * row so the operator sees the lock was retained for it.
 */
function ownedEntryRows(reports: CleanOwnedEntryReport[]): {
  label: { state: string; color: StyleTextStyle }
  path: string
}[] {
  const rows: {
    label: { state: string; color: StyleTextStyle }
    path: string
  }[] = []

  for (const report of reports) {
    if (report.unresolvedStrategy) {
      rows.push({
        label: { state: 'retained (unknown format)', color: 'cyan' },
        path: report.path,
      })
      continue
    }

    for (const entry of report.entries) {
      if (entry.result === 'applied') {
        rows.push({
          label: { state: 'removed', color: 'yellow' },
          path: `${report.path} :: ${entry.name}`,
        })
      } else if (entry.result === 'declined') {
        rows.push({
          label: { state: 'preserved (user-edited)', color: 'cyan' },
          path: `${report.path} :: ${entry.name}`,
        })
      }
    }
  }

  return rows
}

/**
 * One display row per owned-array-entries record: the managed array
 * elements agentplan spliced out of a user-owned settings file. 'removed' shows the
 * strip landed; 'relinquished' shows agentplan gave up the record on the delete path
 * because it could not splice its element out of a parsed file (the element is left,
 * the record leaves the lock with it); 'retained' shows the lock is kept byte-for-byte
 * so the record was left entirely alone (element and claim both in place);
 * 'unresolved' shows an unknown surface, likewise left and the lock retained.
 */
function arrayEntryRows(reports: CleanArrayEntryReport[]): {
  label: { state: string; color: StyleTextStyle }
  path: string
}[] {
  return reports.map((report) => {
    if (report.state === 'removed') {
      return { label: { state: 'removed', color: 'yellow' }, path: report.path }
    }
    if (report.state === 'relinquished') {
      return {
        label: { state: 'relinquished (could not strip)', color: 'cyan' },
        path: report.path,
      }
    }
    if (report.state === 'unresolved') {
      return {
        label: { state: 'retained (unknown format)', color: 'cyan' },
        path: report.path,
      }
    }
    return {
      label: { state: 'retained (lock kept)', color: 'cyan' },
      path: report.path,
    }
  })
}

/**
 * Returns the message for a clean that removed nothing: there was no lock,
 * or the lock was from another version or unreadable.
 */
function nothingRemovedMessage(
  result: Exclude<CleanResult, { status: 'cleaned' }>,
): string {
  // eslint-disable-next-line default-case -- The return type requires every status to be handled.
  switch (result.status) {
    case 'nothing-to-clean':
      return 'Nothing to clean (no lock found). Run agentplan generate first.'
    case 'lock-older-version':
      return stdoutColor(
        `agentplan.lock.json has ${result.lockVersion}, so it proves ownership of nothing. Nothing was removed. ` +
          'Run agentplan generate first so this version records what it owns, then run agentplan clean.',
        'red',
      )
    case 'lock-newer-version':
      return stdoutColor(
        `agentplan.lock.json has ${result.lockVersion}, so this version cannot read what it owns. Nothing was removed. ` +
          "Upgrade agentplan with 'agentplan update', then run agentplan clean.",
        'red',
      )
    case 'lock-unreadable':
      return stdoutColor(
        'Lock is unreadable (corrupt or malformed). Nothing was removed. ' +
          'Restore agentplan.lock.json from version control, or delete it and run agentplan generate to rebuild ownership from scratch.',
        'red',
      )
  }
}

/**
 * Renders the clean report as the human-facing text block.
 * @param configPath - The already absolute config path.
 */
export function formatCleanReportText(
  result: CleanResult,
  configPath: string,
): string {
  const configLine = `Config: ${configPath}`

  if (result.status !== 'cleaned') {
    return `${nothingRemovedMessage(result)}\n${configLine}`
  }

  const lines = [
    result.dryRun
      ? 'Dry run complete. No files were removed.'
      : 'Clean complete.',
    configLine,
  ]

  const artifactRows = result.artifacts
    // 'missing' rows are non-events (nothing was there); keep them out of the
    // human view, matching how the generate report hides no-op rows.
    .filter((report) => report.state !== 'missing')
    .map((report) => ({ label: cleanArtifactLabel(report), path: report.path }))

  if (artifactRows.length > 0) {
    const stateW = Math.max(
      ...artifactRows.map((row) => row.label.state.length),
    )

    lines.push('', 'Artifacts:')
    for (const row of artifactRows) {
      lines.push(
        `  ${stdoutColor(row.label.state.padEnd(stateW), row.label.color)}  ${row.path}`,
      )
    }
  }

  const entryRows = ownedEntryRows(result.ownedEntries)

  if (entryRows.length > 0) {
    const stateW = Math.max(...entryRows.map((row) => row.label.state.length))

    lines.push('', 'Managed entries:')
    for (const row of entryRows) {
      lines.push(
        `  ${stdoutColor(row.label.state.padEnd(stateW), row.label.color)}  ${row.path}`,
      )
    }
  }

  const arrayRows = arrayEntryRows(result.arrayEntries)

  if (arrayRows.length > 0) {
    const stateW = Math.max(...arrayRows.map((row) => row.label.state.length))

    lines.push('', 'Managed settings arrays:')
    for (const row of arrayRows) {
      lines.push(
        `  ${stdoutColor(row.label.state.padEnd(stateW), row.label.color)}  ${row.path}`,
      )
    }
  }

  if (result.agentsMd.state === 'removed') {
    lines.push(
      '',
      `${stdoutColor('removed', 'yellow')} AGENTS.md (matched generated)`,
    )
  } else if (result.agentsMd.state === 'preserved') {
    const why =
      result.agentsMd.reason === 'drifted'
        ? 'you edited it'
        : 'cannot verify it is generated'

    lines.push('', `${stdoutColor('preserved', 'cyan')} AGENTS.md (${why})`)
  }

  lines.push('')
  if (result.meta.state === 'deleted') {
    lines.push(
      result.dryRun
        ? stdoutColor('would delete lock + schema', 'yellow')
        : stdoutColor('deleted lock + schema', 'yellow'),
    )
  } else {
    const { preservedCount, unaccountedCount } = result.meta
    const reasons = [`${preservedCount} path(s) preserved`]

    if (unaccountedCount > 0) {
      reasons.push(`${unaccountedCount} unreadable lock entr(ies)`)
    }

    lines.push(stdoutColor(`lock retained (${reasons.join(', ')})`, 'cyan'))
  }

  return lines.join('\n')
}
