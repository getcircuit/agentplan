/**
 * CLI handler for the internal `agentplan install-self` command.
 *
 * Invoked by `install.sh` after it downloads, verifies, and extracts the CLI
 * tarball. It delegates all layout decisions to {@link installSelf} and renders
 * the result for humans or, with `--json`, for automation. Reached by end users
 * through the install one-liner, not run directly.
 */

import { installSelf } from './install-self.ts'

/** Options accepted by the `agentplan install-self` command. */
type InstallSelfCommandOptions = {
  /** Extracted package directory (the npm tarball's `package/` root). */
  from: string
  /** Optional release manifest path for version cross-check. */
  manifest?: string
  /** Override the bin directory. */
  binDir?: string
  /** Override the install root. */
  installRoot?: string
  /** Replace a foreign `agentplan` at the bin path. */
  force?: boolean
  /** Emit the result as JSON. */
  json?: boolean
}

/** Run the self-install orchestration and print its result. Returns the exit code. */
async function runInstallSelf(
  options: InstallSelfCommandOptions,
): Promise<number> {
  // Buffer human guidance so JSON mode stays a single machine-readable object.
  const lines: string[] = []
  const result = await installSelf({
    from: options.from,
    manifestPath: options.manifest,
    binDir: options.binDir,
    installRoot: options.installRoot,
    force: options.force,
    log: (message) => lines.push(message),
  })

  if (options.json) {
    console.log(JSON.stringify(result, null, 2))

    return 0
  }

  for (const line of lines) console.log(line)

  return 0
}

export { type InstallSelfCommandOptions, runInstallSelf }
