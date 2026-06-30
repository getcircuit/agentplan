import type { CommandSpec } from '../registry.ts'
import { COMMANDS } from '../registry.ts'
import { renderHelp } from '../render-help.ts'

/** Prints the usage text built from the command registry. */
function run(): number {
  // COMMANDS is read inside the handler (call time), never at module load, so
  // the registry-imports-help / help-reads-COMMANDS cycle resolves cleanly: by
  // the time any command runs, the registry array is fully initialized.
  console.log(renderHelp(COMMANDS))

  return 0
}

/** The `help` command spec. */
export const helpCommand: CommandSpec = {
  name: 'help',
  group: 'meta',
  summary: 'Show this help',
  usage: 'agentplan help',
  run,
}
