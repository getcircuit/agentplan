import type { CliContext } from './context.ts'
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
import { helpCommand } from './commands/help.ts'
import { docsCommand } from './commands/docs.ts'
import { updateCheckCommand } from './commands/update-check.ts'

/**
 * A single declared flag: its value kind, optional short alias, one-line
 * description, and an optional value `placeholder` (e.g. `<path>`) shown in help
 * for `string` flags. The placeholder lives next to the flag so the derived help
 * cannot drift from the flag's real value shape.
 */
export type FlagSpec = Record<
  string,
  {
    type: 'string' | 'boolean'
    short?: string
    describe: string
    placeholder?: string
  }
>

/** The group a command belongs to, used to order and section the generated help. */
export type CommandGroup =
  | 'core'
  | 'skills-runtime'
  | 'self-management'
  | 'meta'

/**
 * A user-facing command: its name, group, help text, declared flags, optional
 * nested subcommands, and the handler the dispatcher invokes against a built
 * {@link CliContext}. The dispatcher recurses one level when `subcommands` is
 * present; a leaf command supplies `run`. A command with `subcommands` is a
 * pure router and omits `run`.
 */
export type CommandSpec = {
  name: string
  group: CommandGroup
  summary: string
  usage: string
  flags?: FlagSpec
  subcommands?: CommandSpec[]
  /** Omit from the generated help. Set for internal handoffs like install-self. */
  hidden?: boolean
  run?(ctx: CliContext): number | Promise<number>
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
