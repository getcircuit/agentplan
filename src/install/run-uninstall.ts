/**
 * CLI handler for `agentplan uninstall`.
 *
 * Delegates to {@link uninstall} and renders what was removed and what was kept
 * for humans, or a single machine-readable object with `--json`. When both stdin
 * and stderr are real terminals it confirms before removing (defaulting to
 * abort); `--yes`, `--json`, piped stdin, a non-TTY, and CI skip the prompt and
 * proceed, preserving scriptability. `--dry-run` reports what would be removed
 * and mutates nothing.
 */

import path from 'node:path'
import readline from 'node:readline'
import type { Tui } from '../cli/tui/index.ts'
import { uninstall } from './uninstall.ts'
import type { UninstallResult } from './uninstall.ts'

/** Options accepted by {@link runUninstall}. */
type UninstallCommandOptions = {
  /** Emit the result as JSON. */
  json?: boolean
  /** Override the install root. */
  installRoot?: string
  /** Report what would be removed without mutating anything. */
  dryRun?: boolean
  /** Skip the interactive confirmation prompt and proceed. */
  yes?: boolean
  /** Interactive status surface bound to stderr (the removal task, prompt). */
  tui?: Tui
  /**
   * Confirmation seam, defaulting to a stdin/stderr readline prompt. Injectable
   * so the abort and proceed paths can be exercised without a real terminal.
   */
  confirm?: (installRoot: string) => Promise<boolean>
}

/**
 * Ask the user to confirm removal on stderr and read one line from stdin,
 * defaulting to abort. Resolves true only for an explicit `y`/`yes`, and false
 * on a closed/EOF stdin so the prompt can never hang.
 *
 * The streams are injectable so the answer and abort paths can be exercised
 * without a real terminal.
 *
 * The `answered` guard is load-bearing: `rl.close()` synchronously emits
 * `close`, so without it the close handler's `resolve(false)` would fire before
 * the answer callback's own `resolve` and turn a typed `y` into an abort. The
 * answer callback resolves first, then closes; the close handler decides the
 * outcome only when no answer arrived (EOF).
 */
function confirmRemoval(
  installRoot: string,
  streams: {
    input: NodeJS.ReadableStream
    output: NodeJS.WritableStream
  } = { input: process.stdin, output: process.stderr },
): Promise<boolean> {
  const rl = readline.createInterface({
    input: streams.input,
    output: streams.output,
  })

  return new Promise((resolve) => {
    let answered = false

    // A closed/EOF stdin (e.g. `uninstall < /dev/null`) resolves to abort rather
    // than hanging, so a TTY-stderr run with no readable input never deadlocks.
    rl.on('close', () => {
      if (!answered) resolve(false)
    })
    rl.question(
      `Remove the agentplan install at ${installRoot}? [y/N] `,
      (answer) => {
        answered = true
        const normalized = answer.trim().toLowerCase()

        resolve(normalized === 'y' || normalized === 'yes')
        rl.close()
      },
    )
  })
}

/** Print the not-installed notice. */
function printNotInstalled(installRoot: string): void {
  console.log('agentplan is not installed via the self-hosted installer.')
  console.log(`Nothing to remove at ${installRoot}.`)
}

/** Print the human-readable summary of an uninstall (or dry-run) result. */
function printSummary(result: UninstallResult, tui?: Tui): void {
  const heading = result.dryRun
    ? 'Would remove the self-hosted agentplan install:'
    : 'Removed the self-hosted agentplan install:'

  console.log(heading)
  console.log(`  ${path.join(result.installRoot, 'pkg')} (installed package)`)
  console.log(`  ${path.join(result.installRoot, 'install.json')} (metadata)`)
  if (result.rootRemoved) {
    console.log(`  ${result.installRoot} (now-empty install root)`)
  }

  if (result.binRemoved && result.binPath) {
    console.log(`  ${result.binPath} (bin entry)`)
  }

  if (result.foreignBin && result.binPath) {
    console.log('')
    const kept = `Kept ${result.binPath}: it was not created by this installer.`

    console.log(tui ? tui.style(kept, 'yellow') : kept)
    console.log('Remove it manually if you no longer want it.')
  }

  console.log('')
  console.log('Kept (these live in your workspaces, not the install):')
  for (const item of result.kept) console.log(`  ${item}`)
}

/** Remove the self-hosted agentplan install and print the outcome. Returns the exit code. */
async function runUninstall(
  options: UninstallCommandOptions = {},
): Promise<number> {
  const { json, installRoot, tui } = options

  // A dry run computes the plan and reports it without ever mutating.
  if (options.dryRun) {
    const result = uninstall({ installRoot, dryRun: true })

    if (json) console.log(JSON.stringify(result, null, 2))
    else if (!result.removed) printNotInstalled(result.installRoot)
    else printSummary(result, tui)

    return 0
  }

  // Plan first (no mutation) so the not-installed notice and the confirm prompt
  // can name the exact path before anything is touched.
  const planned = uninstall({ installRoot, dryRun: true })

  if (!planned.removed) {
    if (json) console.log(JSON.stringify(planned, null, 2))
    else printNotInstalled(planned.installRoot)

    return 0
  }

  // Confirm before destroying whenever both streams are real terminals: stdin is
  // what readline reads the answer from, and stderr is where the prompt is
  // written. Gating on actual TTY-ness (not spinner/color capability) means a
  // real terminal with NO_COLOR=1 still prompts, while piped stdin, a non-TTY,
  // CI, `--yes`, and `--json` all skip the prompt and proceed so scripts are
  // unaffected.
  const shouldPrompt =
    !json &&
    !options.yes &&
    process.stdin.isTTY === true &&
    (tui?.caps.isTty ?? false)

  if (shouldPrompt) {
    const confirm = options.confirm ?? confirmRemoval
    const confirmed = await confirm(planned.installRoot)

    if (!confirmed) {
      console.log('Aborted. Nothing was removed.')

      return 0
    }
  }

  const task = json ? undefined : tui?.task('Removing install')

  task?.start()

  let result: UninstallResult

  try {
    result = uninstall({ installRoot })
  } catch (error) {
    // Commit the live spinner line as failed before rethrowing, so the
    // dispatcher's error handling runs against a settled terminal.
    task?.fail()
    throw error
  }

  task?.succeed()

  if (json) console.log(JSON.stringify(result, null, 2))
  else printSummary(result, tui)

  return 0
}

export { confirmRemoval, runUninstall, type UninstallCommandOptions }
