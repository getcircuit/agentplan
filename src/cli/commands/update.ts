import type { CommandSpec } from '../command-spec.ts'
import type { CliContext } from '../context.ts'
import { ExitCode } from '../exit.ts'
import { runUpdate } from '../../update/run-update.ts'

const usage = 'agentplan update [version] [options]'

/** Updates the installed agentplan CLI from its GitHub release. */
function run(ctx: CliContext): Promise<number> | number {
  const [version] = ctx.positionals

  if (ctx.positionals.length > 1) {
    ctx.stderr.write(`Usage: ${usage}\n`)

    return ExitCode.Usage
  }

  return runUpdate({
    version: version ?? null,
    json: Boolean(ctx.flags.json),
    force: Boolean(ctx.flags.force),
    tui: ctx.tui,
  })
}

/** The `update` command spec. */
export const updateCommand: CommandSpec = {
  name: 'update',
  group: 'self-management',
  summary:
    'Update the installed agentplan CLI from its GitHub release, to [version] or the latest',
  usage,
  flags: {
    force: {
      type: 'boolean',
      describe: 'Reinstall the same version or downgrade',
    },
    json: { type: 'boolean', describe: 'Emit a machine-readable JSON result' },
  },
  run,
}
