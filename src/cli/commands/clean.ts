import type { CommandSpec } from '../command-spec.ts'
import type { CliContext } from '../context.ts'
import { cleanWorkspace } from '../../clean.ts'
import { emitCleanReport } from '../format/emit.ts'

/** Removes everything generate produced (lock-driven), preserving user-edited files. */
function run(ctx: CliContext): number {
  // The engine reuses the materialize executor to remove every lock-owned
  // artifact (preserving drifted ones), then deletes the lock and schema only
  // when nothing was preserved. The CLI formats the report and sets the exit
  // code: a clean clean is 0; a run that had to preserve a user-edited file
  // exits 1 so callers and scripts notice survivors, mirroring how doctor
  // signals issues.
  const result = cleanWorkspace({
    configPath: ctx.configPath,
    dryRun: Boolean(ctx.flags['dry-run']),
  })

  return emitCleanReport(ctx.configPath, result, ctx.format)
}

/** The `clean` command spec. */
export const cleanCommand: CommandSpec = {
  name: 'clean',
  group: 'core',
  summary:
    'Remove everything generate produced (lock-driven), preserving any files you have edited',
  usage: 'agentplan clean [options]',
  flags: {
    'dry-run': {
      type: 'boolean',
      describe: 'Report the plan without deleting any files',
    },
    json: {
      type: 'boolean',
      describe: 'Print JSON including MCP artifact state',
    },
    text: {
      type: 'boolean',
      describe: 'Force text output including MCP artifact state',
    },
  },
  run,
}
