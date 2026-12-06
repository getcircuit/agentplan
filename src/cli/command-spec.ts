import type { CliContext } from './context.ts'

/**
 * A single declared flag: its value kind, optional short alias, one-line
 * description, and an optional value `placeholder` (e.g. `<path>`) shown in help
 * for `string` flags. The placeholder lives next to the flag so the derived help
 * cannot drift from the flag's real value shape.
 */
type FlagSpec = Record<
  string,
  {
    type: 'string' | 'boolean'
    short?: string
    describe: string
    placeholder?: string
  }
>

/** The group a command belongs to, used to order and section the generated help. */
type CommandGroup = 'core' | 'skills-runtime' | 'self-management' | 'meta'

/**
 * A user-facing command: its name, group, help text, declared flags, optional
 * nested subcommands, and the handler the dispatcher invokes against a built
 * {@link CliContext}. The dispatcher recurses one level when `subcommands` is
 * present; a leaf command supplies `run`. A command with `subcommands` is a
 * pure router and omits `run`.
 */
type CommandSpec = {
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

export type { CommandGroup, CommandSpec, FlagSpec }
