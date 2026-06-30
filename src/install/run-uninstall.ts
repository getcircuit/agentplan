/**
 * CLI handler for `agentplan uninstall`.
 *
 * Delegates to {@link uninstall} and renders what was removed and what was kept
 * for humans, or a single machine-readable object with `--json`. Non-interactive.
 */

import path from 'node:path'
import { uninstall } from './uninstall.ts'

/** Options accepted by {@link runUninstall}. */
type UninstallCommandOptions = {
  /** Emit the result as JSON. */
  json?: boolean
  /** Override the install root. */
  installRoot?: string
}

/** Remove the self-hosted agentplan install and print the outcome. Returns the exit code. */
function runUninstall(options: UninstallCommandOptions = {}): number {
  const result = uninstall({ installRoot: options.installRoot })

  if (options.json) {
    console.log(JSON.stringify(result, null, 2))

    return 0
  }

  if (!result.removed) {
    console.log('agentplan is not installed via the self-hosted installer.')
    console.log(`Nothing to remove at ${result.installRoot}.`)

    return 0
  }

  console.log('Removed the self-hosted agentplan install:')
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
    console.log(`Kept ${result.binPath}: it was not created by this installer.`)
    console.log('Remove it manually if you no longer want it.')
  }

  console.log('')
  console.log('Kept (these live in your workspaces, not the install):')
  for (const item of result.kept) console.log(`  ${item}`)

  return 0
}

export { runUninstall, type UninstallCommandOptions }
