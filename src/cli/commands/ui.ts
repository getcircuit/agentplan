import type { CommandSpec } from '../command-spec.ts'
import type { CliContext } from '../context.ts'
import { startUi } from '../../ui.ts'

/** Opens the browser dashboard (loopback-only, token-gated). */
function run(ctx: CliContext): number {
  startUi({ configPath: ctx.configPath, open: !ctx.flags['no-open'] })

  return 0
}

/** The `ui` command spec. */
export const uiCommand: CommandSpec = {
  name: 'ui',
  group: 'core',
  summary: 'Open the browser dashboard (loopback-only, token-gated)',
  usage: 'agentplan ui [options]',
  flags: {
    'no-open': {
      type: 'boolean',
      describe: 'Start the server without opening a browser',
    },
  },
  run,
}
