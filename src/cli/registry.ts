import type { CommandSpec } from './command-spec.ts'
import { renderHelp } from './render-help.ts'
import { generateCommand } from './commands/generate.ts'
import { cleanCommand } from './commands/clean.ts'
import { doctorCommand } from './commands/doctor.ts'
import { listCommand } from './commands/list.ts'
import { skillsCommand } from './commands/skills.ts'
import { uiCommand } from './commands/ui.ts'
import { updateCommand } from './commands/update.ts'
import { uninstallCommand } from './commands/uninstall.ts'
import { installSelfCommand } from './commands/install-self.ts'
import { versionCommand } from './commands/version.ts'
import { docsCommand } from './commands/docs.ts'
import { updateCheckCommand } from './commands/update-check.ts'

/** Prints the usage text built from {@link COMMANDS}. */
function runHelp(): number {
  console.log(renderHelp(COMMANDS))

  return 0
}

/** The `help` command spec. It lives beside {@link COMMANDS} because it renders that list. */
const helpCommand: CommandSpec = {
  name: 'help',
  group: 'meta',
  summary: 'Show this help',
  usage: 'agentplan help',
  run: runHelp,
}

/**
 * Every command in the intended user-facing order, grouped: core workflow
 * first, then the skills runtime, then the install lifecycle, then meta. The
 * generated help walks this array in order, so it is the single source of truth
 * for both dispatch and documentation.
 */
export const COMMANDS: CommandSpec[] = [
  generateCommand,
  cleanCommand,
  doctorCommand,
  listCommand,
  uiCommand,
  skillsCommand,
  updateCommand,
  uninstallCommand,
  installSelfCommand,
  versionCommand,
  helpCommand,
  docsCommand,
  updateCheckCommand,
]

/** Finds a top-level command by exact name, or returns undefined. */
export function lookup(name: string): CommandSpec | undefined {
  return COMMANDS.find((command) => command.name === name)
}
