import type { CommandSpec } from '../registry.ts'
import type { CliContext } from '../context.ts'
import { runUpdate } from '../../update/run-update.ts'

/** Updates the installed agentplan CLI from its GitHub release. */
function run(ctx: CliContext): Promise<number> {
  const { target } = ctx.flags

  return runUpdate({
    target: typeof target === 'string' ? target : null,
    json: Boolean(ctx.flags.json),
    force: Boolean(ctx.flags.force),
    tui: ctx.tui,
  })
}

/** The `update` command spec. */
export const updateCommand: CommandSpec = {
  name: 'update',
  group: 'self-management',
  summary: 'Update the installed agentplan CLI from its GitHub release',
  usage: 'agentplan update [options]',
  flags: {
    target: {
      type: 'string',
      describe: 'The release version to install (default: latest)',
      placeholder: '<version>',
    },
    force: {
      type: 'boolean',
      describe: 'Reinstall the same version or downgrade',
    },
    json: { type: 'boolean', describe: 'Emit a machine-readable JSON result' },
  },
  run,
}
