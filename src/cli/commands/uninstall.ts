import type { CommandSpec } from '../command-spec.ts'
import type { CliContext } from '../context.ts'
import { runUninstall } from '../../install/run-uninstall.ts'

/** Removes the self-hosted agentplan install (keeps your projects). */
function run(ctx: CliContext): Promise<number> {
  const installRoot = ctx.flags['install-root']

  return runUninstall({
    json: Boolean(ctx.flags.json),
    installRoot: typeof installRoot === 'string' ? installRoot : undefined,
    dryRun: Boolean(ctx.flags['dry-run']),
    yes: Boolean(ctx.flags.yes),
    tui: ctx.tui,
  })
}

/** The `uninstall` command spec. */
export const uninstallCommand: CommandSpec = {
  name: 'uninstall',
  group: 'self-management',
  summary: 'Remove the self-hosted agentplan install (keeps your projects)',
  usage: 'agentplan uninstall [options]',
  flags: {
    'install-root': {
      type: 'string',
      describe: 'Override the install root',
      placeholder: '<path>',
    },
    'dry-run': {
      type: 'boolean',
      describe: 'Report what would be removed without removing anything',
    },
    yes: {
      type: 'boolean',
      short: 'y',
      describe: 'Skip the confirmation prompt and remove',
    },
    json: { type: 'boolean', describe: 'Emit a machine-readable JSON result' },
  },
  run,
}
