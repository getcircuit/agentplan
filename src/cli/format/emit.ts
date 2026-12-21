import path from 'node:path'

import { list } from '../../list.ts'
import { listSkills } from '../../skills/list-skills.ts'
import type { ListSkillsResult } from '../../skills/list-skills.ts'
import { siblingGeneratedPath } from '../../paths.ts'
import {
  foreignLockVersionText,
  readLock,
  unreadableLockRefusal,
} from '../../lock.ts'
import { formatInstructionListText } from './instruction-list.ts'
import { formatSkillsListText } from './skills-list.ts'
import {
  buildGenerateReport,
  formatGenerateReportText,
} from './generate-report.ts'
import { formatCleanReportText } from './clean-report.ts'
import { emitDiagnostics } from './diagnostics.ts'
import { inheritedConfigWarnings } from '../../generate.ts'
import type { GenerateReportData } from '../../generate-workspace.ts'
import type { CleanResult } from '../../clean.ts'

/**
 * What a first `generate` with no config did: the starter files it wrote, or
 * would write on a dry run, and the facts the next-step text needs.
 */
export type StarterConfigReport = {
  configPath: string
  dryRun: boolean
  files: string[]
  /** The command to run after editing the config, eg. `agentplan generate`. */
  nextCommand: string
  /** Whether a hand-written AGENTS.md sits beside the new config. */
  hasAgentsMd: boolean
}

/**
 * Prints the starter report and returns exit code 0. JSON carries
 * `starter: true` so scripts can tell this run from a full generate; text says
 * what was written and what to do next.
 */
export function emitStarterConfigReport(
  report: StarterConfigReport,
  format: 'json' | 'text' | undefined,
): number {
  const { configPath, dryRun, files, nextCommand, hasAgentsMd } = report

  if (format === 'json') {
    console.log(
      JSON.stringify({ configPath, starter: true, dryRun, files }, null, 2),
    )

    return 0
  }

  const configName = path.basename(configPath)
  const lines = [
    dryRun
      ? `Would create ${configName} and its schema. No files were written.`
      : `Created ${configName} and its schema. Nothing else was generated.`,
    `Config: ${configPath}`,
    '',
    `Next: list your instruction files in sources.instructions in ${configName}, then run ${nextCommand} again.`,
  ]

  if (hasAgentsMd) {
    lines.push(
      "Your AGENTS.md stays as it is. To build from it, rename it (for example to rules.md) and list that name; agentplan then writes each agent's instruction file from it.",
    )
  }

  console.log(lines.join('\n'))

  return 0
}

/**
 * Resolves the effective output format: an explicit `--json`/`--text` wins,
 * otherwise text on a TTY and json when piped. This is the single auto-detect
 * rule the list and skills views share.
 */
function outputFormat(format?: 'json' | 'text'): 'json' | 'text' {
  return format || (process.stdout.isTTY ? 'text' : 'json')
}

/** Says why the lock at `lockFile` gives `list` nothing to show, and what to run. */
function unlistableLockText(lockFile: string): string {
  const name = path.basename(lockFile)
  const lock = readLock(lockFile)

  if (lock.status === 'newer-version') {
    return `${name} has ${foreignLockVersionText(lock.schemaVersion)}. Upgrade agentplan with 'agentplan update' first.`
  }
  if (lock.status === 'unreadable') {
    return unreadableLockRefusal(name)
  }

  const reason =
    lock.status === 'older-version'
      ? `${name} has ${foreignLockVersionText(lock.schemaVersion)}.`
      : `No ${name} found.`

  return `${reason} Run 'agentplan generate' first.`
}

/** Prints the resolved instruction sources and harness status, or reports why the lock has none. */
export function emitInstructionList(
  configPath: string,
  format: 'json' | 'text' | undefined,
): number {
  const result = list({ configPath })

  if (!result) {
    emitDiagnostics(inheritedConfigWarnings(configPath))
    console.error(
      unlistableLockText(siblingGeneratedPath(configPath, 'lock.json')),
    )

    return 1
  }

  if (outputFormat(format) === 'json') {
    console.log(JSON.stringify(result, null, 2))

    return 0
  }

  // The text view names a few representative skills, which needs the per-skill
  // inventory the lean summary intentionally omits. Fetched only here, in the
  // text path; an inventory that cannot be read degrades to counts alone.
  const skillsDetail = readSkillsDetail(configPath)

  console.log(formatInstructionListText(result, skillsDetail))

  return 0
}

/** Reads the per-skill inventory for the text overview, or null when it cannot be read. */
function readSkillsDetail(configPath: string): ListSkillsResult | null {
  try {
    return listSkills({ configPath })
  } catch {
    return null
  }
}

/** Prints the resolved skills and sync status, or reports a config that cannot be resolved. */
export function emitSkillsList(
  configPath: string,
  filter: 'disabled' | 'enabled' | undefined,
  format: 'json' | 'text' | undefined,
): number {
  const result = listSkills({ configPath, filter })

  if (!result) {
    console.error(
      `Cannot list skills: ${path.basename(configPath)} is missing or cannot be resolved. Run 'agentplan doctor' to see why.`,
    )

    return 1
  }

  if (outputFormat(format) === 'json') {
    console.log(JSON.stringify(result, null, 2))

    return 0
  }

  console.log(formatSkillsListText(result))

  return 0
}

/** Emits the generate report and returns failure when updates remain blocked. */
export function emitGenerateReport(
  configPath: string,
  data: GenerateReportData,
  format: 'json' | 'text' | undefined,
): number {
  const report = buildGenerateReport(configPath, data)

  if (format === 'json') {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatGenerateReportText(report))
  }

  return report.incomplete ? 1 : 0
}

/**
 * Emits the clean report and returns the exit code. A clean that removed
 * everything (or had nothing to clean) is 0; a run that had to preserve a
 * user-edited file exits 1 so scripts and callers notice the survivors, the
 * same way doctor signals issues with a nonzero code. An unreadable lock, or
 * one from another version, also exits 1: it removed nothing and the caller
 * must intervene.
 */
export function emitCleanReport(
  configPath: string,
  result: CleanResult,
  format: 'json' | 'text' | undefined,
): number {
  if (format === 'json') {
    console.log(
      JSON.stringify(
        { configPath: path.resolve(configPath), ...result },
        null,
        2,
      ),
    )
  } else {
    console.log(`Config: ${path.resolve(configPath)}`)
    console.log(formatCleanReportText(result))
  }

  if (
    result.status === 'lock-unreadable' ||
    result.status === 'lock-older-version' ||
    result.status === 'lock-newer-version'
  ) {
    return 1
  }

  if (result.status === 'cleaned' && result.meta.state === 'retained') {
    return 1
  }

  return 0
}
