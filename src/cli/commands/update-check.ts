import type { CommandSpec } from '../command-spec.ts'
import { runUpdateCheck } from '../../update/update-notifier.ts'

/**
 * Run the background update probe: refresh the cached latest release version.
 * Produces no user-facing output and always exits 0; the detached notifier
 * spawn (see `maybeStartBackgroundCheck`) invokes this hidden command.
 */
async function run(): Promise<number> {
  await runUpdateCheck()

  return 0
}

/** The hidden `__update-check` command spec: agentplan's internal update probe. */
export const updateCheckCommand: CommandSpec = {
  name: '__update-check',
  group: 'meta',
  summary: 'Internal background update probe (writes the update-check cache)',
  usage: 'agentplan __update-check',
  hidden: true,
  run,
}
