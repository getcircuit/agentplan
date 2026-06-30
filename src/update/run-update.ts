/**
 * CLI handler for `agentplan update`.
 *
 * Resolves the target release, downloads and verifies the tarball, and reinstalls
 * through the self-hosted installer. Prints human guidance or, with `--json`, a
 * single machine-readable object. A structured {@link UpdateError} renders its
 * stable code and recommendation; any other failure is wrapped into one.
 */

import { readPackageVersion } from '../version.ts'
import { runSelfUpdate, UpdateError } from './self-update.ts'

/** CLI options accepted by the `agentplan update` command. */
type UpdateCommandOptions = {
  /** Optional explicit target version, such as `0.2.2` or `v0.2.2`. */
  target: string | null
  /** Print the update result or error envelope as JSON for automation. */
  json: boolean
  /** Reinstall the same version or allow an explicit downgrade target. */
  force: boolean
}

function printUpdateResult(
  result: Awaited<ReturnType<typeof runSelfUpdate>>,
): void {
  if (!result.updated) {
    console.log(`agentplan is already up to date (v${result.targetVersion}).`)

    return
  }

  console.log(`Updated agentplan to v${result.targetVersion}`)
  // The entry path and PATH guidance are printed by installSelf's own log
  // (passed through runSelfUpdate); do not re-print them here.
}

function printUpdateError(error: UpdateError, json: boolean): void {
  if (json) {
    console.log(
      JSON.stringify(
        {
          error: {
            code: error.code,
            message: error.message,
            recommendation: error.recommendation,
          },
        },
        null,
        2,
      ),
    )

    return
  }

  console.error(`Error: ${error.message}`)
  console.error(`  ${error.recommendation}`)
}

/** Update the installed agentplan CLI through the self-hosted installer. Returns the exit code. */
async function runUpdate(options: UpdateCommandOptions): Promise<number> {
  try {
    // In JSON mode, suppress installer guidance so stdout stays a single object.
    const log = options.json ? () => {} : console.log
    const result = await runSelfUpdate({
      currentVersion: readPackageVersion(),
      target: options.target ?? undefined,
      force: options.force,
      log,
    })

    if (options.json) {
      console.log(JSON.stringify(result, null, 2))

      return 0
    }

    printUpdateResult(result)

    return 0
  } catch (error) {
    if (error instanceof UpdateError) {
      printUpdateError(error, options.json)

      return 1
    }

    const message = error instanceof Error ? error.message : String(error)
    const wrapped = new UpdateError(
      'update_failed',
      message,
      'Rerun agentplan update; if it persists, check gh auth and available disk space.',
    )

    printUpdateError(wrapped, options.json)

    return 1
  }
}

export { runUpdate, type UpdateCommandOptions }
