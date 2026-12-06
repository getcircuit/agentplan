import type { CommandGroup, CommandSpec, FlagSpec } from './command-spec.ts'
import { GLOBAL_FLAGS } from './parse-args.ts'

/** The section heading shown above each group's commands. */
const GROUP_HEADING: Record<CommandGroup, string> = {
  core: 'Commands:',
  'skills-runtime': 'Skills:',
  'self-management': 'Install lifecycle:',
  meta: 'Meta:',
}

/**
 * One distinct flag as collected from the registry: the `-x, --name <value>`
 * token shown on the left, the description to render, and the command labels
 * that declare it. When a flag carries different descriptions across commands
 * the shortest one is kept (the shortest phrasing is the least command-specific,
 * so it generalizes cleanly), and the command labels disambiguate scope in the
 * rendered line without inventing prose.
 */
type FlagEntry = {
  token: string
  describe: string
  commands: string[]
  /** True once two commands declare this flag with differing describe text. */
  diverged: boolean
}

/** Builds the `-x, --name <placeholder>` left-hand token for one flag. */
function flagToken(name: string, flag: FlagSpec[string]): string {
  const short = flag.short ? `-${flag.short}, ` : ''
  const value =
    flag.type === 'string' ? ` ${flag.placeholder ?? '<value>'}` : ''

  return `${short}--${name}${value}`
}

/**
 * Folds one command's flags into the accumulating distinct-flag map. The first
 * command to declare a flag fixes its token; a later command with a different
 * description marks the flag diverged and the shortest description wins, so the
 * rendered line reads with the most general phrasing and lists every command it
 * applies to. Global flags pass an empty `commandLabel` and never contribute to
 * the divergence list.
 */
function collectFlags(
  into: Map<string, FlagEntry>,
  flags: FlagSpec,
  commandLabel: string,
): void {
  for (const [name, flag] of Object.entries(flags)) {
    const existing = into.get(name)

    if (!existing) {
      into.set(name, {
        token: flagToken(name, flag),
        describe: flag.describe,
        commands: commandLabel ? [commandLabel] : [],
        diverged: false,
      })

      continue
    }

    if (commandLabel && !existing.commands.includes(commandLabel)) {
      existing.commands.push(commandLabel)
    }

    if (flag.describe !== existing.describe) {
      existing.diverged = true
      // Keep the shortest variant: the least command-specific phrasing.
      if (flag.describe.length < existing.describe.length) {
        existing.describe = flag.describe
      }
    }
  }
}

/**
 * Derives the Options block straight from the registry: the global flags first,
 * then each command's (and subcommand's) declared flags in registry order. A
 * flag is rendered once. When the same flag carries the same description on
 * every command, that description stands alone; when descriptions differ across
 * commands, the shortest (most general) description is shown with the applicable
 * commands in parentheses, so the line documents scope without going stale.
 * Walking the registry means a new or renamed flag is documented automatically.
 */
function renderOptionsBlock(commands: CommandSpec[]): string {
  const flags = new Map<string, FlagEntry>()

  collectFlags(flags, GLOBAL_FLAGS, '')

  for (const command of commands) {
    if (command.flags) {
      collectFlags(flags, command.flags, command.name)
    }

    for (const sub of command.subcommands ?? []) {
      if (sub.flags) {
        collectFlags(flags, sub.flags, `${command.name} ${sub.name}`)
      }
    }
  }

  const entries = [...flags.values()]
  const tokenWidth = Math.max(...entries.map((entry) => entry.token.length))
  const lines = entries.map((entry) => {
    const scope =
      entry.diverged && entry.commands.length > 0
        ? ` (${entry.commands.join(', ')})`
        : ''

    return `  ${entry.token.padEnd(tokenWidth)}  ${entry.describe}${scope}`
  })

  return `Options:\n${lines.join('\n')}`
}

/** Pads command names to a shared column so summaries align across groups. */
function commandLine(command: CommandSpec, nameWidth: number): string {
  return `  ${command.name.padEnd(nameWidth)}  ${command.summary}`
}

/**
 * The display label for a subcommand in the help block: the parent and
 * subcommand names plus any positional placeholders (`<key>`) declared in the
 * subcommand's usage, so the rendered line stays in sync with the spec.
 */
function subcommandLabel(parent: CommandSpec, sub: CommandSpec): string {
  const placeholders = sub.usage.match(/<[^>]+>/g) ?? []

  return [parent.name, sub.name, ...placeholders].join(' ')
}

/**
 * Renders the subcommands block for a router command, walking its subcommands in
 * registry order. Derived from the spec so the block cannot drift from dispatch.
 */
function renderSubcommandsBlock(parent: CommandSpec): string {
  const subcommands = parent.subcommands ?? []
  const labels = subcommands.map((sub) => subcommandLabel(parent, sub))
  const labelWidth = Math.max(...labels.map((label) => label.length))
  const heading = `${parent.name[0].toUpperCase()}${parent.name.slice(1)} subcommands:`
  const lines = subcommands.map(
    (sub, index) => `  ${labels[index].padEnd(labelWidth)}  ${sub.summary}`,
  )

  return `${heading}\n${lines.join('\n')}`
}

/**
 * Renders the full usage text from the command registry, walking the commands
 * in array order and opening a new section whenever the group changes. The
 * array order is therefore the single source of truth for the help layout.
 * Hidden commands (internal handoffs) are omitted. Both the subcommand block and
 * the options block are derived from the specs, so neither can drift from the
 * flags dispatch actually accepts.
 */
export function renderHelp(commands: CommandSpec[]): string {
  const isTty = process.stdout.isTTY && !process.env.NO_COLOR
  const badge = isTty ? '✦ ' : ''
  const visible = commands.filter((command) => !command.hidden)
  const nameWidth = Math.max(...visible.map((command) => command.name.length))

  const sections: string[] = []
  let currentGroup: CommandGroup | null = null
  let lines: string[] = []

  const flush = () => {
    if (currentGroup !== null && lines.length > 0) {
      sections.push(`${GROUP_HEADING[currentGroup]}\n${lines.join('\n')}`)
    }
  }

  for (const command of visible) {
    if (command.group !== currentGroup) {
      flush()
      currentGroup = command.group
      lines = []
    }

    lines.push(commandLine(command, nameWidth))
  }

  flush()

  const subcommandBlocks = visible
    .filter((command) => command.subcommands)
    .map(renderSubcommandsBlock)

  return [
    `${badge}Usage: agentplan <command> [options]`,
    ...sections,
    ...subcommandBlocks,
    renderOptionsBlock(visible),
  ].join('\n\n')
}
