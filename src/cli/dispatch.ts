import { COMMANDS, lookup } from './registry.ts'
import { usagePositionals } from './command-spec.ts'
import type { CommandSpec } from './command-spec.ts'
import { firstUnknownOption, parseCommand, parseGlobals } from './parse-args.ts'
import { buildContext } from './context.ts'
import { renderCommandHelp, renderHelp } from './render-help.ts'
import { ExitCode, translateUserFacingError } from './exit.ts'
import type { ExitCodeValue } from './exit.ts'
import { readPackageVersion } from '../version.ts'
import { withUpgradeHint } from '../upgrade-from-1x/index.ts'
import {
  getUpdateNotice,
  maybeStartBackgroundCheck,
  notifierEnabled,
} from '../update/update-notifier.ts'
import type { CliContext } from './context.ts'

/**
 * Commands that skip update notifications: install commands report their own
 * versions, the update probe must avoid recursion, and meta commands run
 * independently of update checks.
 */
const NO_NOTIFY_COMMANDS = new Set([
  'update',
  'install-self',
  'uninstall',
  '__update-check',
  'help',
  'docs',
  'version',
])

/**
 * After a real command runs, print an update notice to stderr when one exists,
 * then fire a throttled background refresh for a future run. Fully gated: never
 * for machine output (`--json`), never on a non-TTY or CI or opted-out stderr,
 * and never for the commands in {@link NO_NOTIFY_COMMANDS}. Both the notice and
 * the spawn are wrapped so the notifier can never affect the command's result.
 */
function runNotifier(commandName: string, ctx: CliContext): void {
  try {
    if (NO_NOTIFY_COMMANDS.has(commandName)) return
    if (!notifierEnabled()) return
    if (ctx.format === 'json') return
    if (!ctx.tui.caps.isTty) return

    const notice = getUpdateNotice(readPackageVersion(), ctx.tui.style)

    if (notice) ctx.tui.log(notice)

    // Not awaited: the detached probe refreshes the cache for a later run
    // without blocking this command's exit.
    maybeStartBackgroundCheck()
  } catch {
    // The notifier must never turn a successful command into a failure.
  }
}

/** Resolves the effective output format, rejecting a conflicting --json/--text pair. */
function resolveFormat(
  values: Record<string, unknown>,
): 'json' | 'text' | undefined {
  if (values.json && values.text) {
    throw new Error('Use only one of --json or --text')
  }

  return values.json ? 'json' : values.text ? 'text' : undefined
}

/**
 * Suggests the closest candidate name for an unknown name, or null when none is
 * close enough. Uses a small edit-distance threshold so an obvious typo
 * ("doctr") resolves but unrelated input does not produce noise. Shared by the
 * top-level command lookup and the skills subcommand lookup.
 */
function suggestName(name: string, candidates: string[]): string | null {
  let best: { name: string; distance: number } | null = null

  for (const candidate of candidates) {
    const distance = editDistance(name, candidate)

    if (best === null || distance < best.distance) {
      best = { name: candidate, distance }
    }
  }

  // A third of the longer name is a forgiving-but-not-absurd typo budget.
  const threshold = Math.max(2, Math.ceil(name.length / 3))

  return best && best.distance <= threshold ? best.name : null
}

/** Levenshtein edit distance between two strings. */
function editDistance(a: string, b: string): number {
  const rows = a.length + 1
  const cols = b.length + 1
  const grid: number[][] = Array.from({ length: rows }, () =>
    Array.from<number>({ length: cols }).fill(0),
  )

  for (let i = 0; i < rows; i++) grid[i][0] = i
  for (let j = 0; j < cols; j++) grid[0][j] = j

  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1

      grid[i][j] = Math.min(
        grid[i - 1][j] + 1,
        grid[i][j - 1] + 1,
        grid[i - 1][j - 1] + cost,
      )
    }
  }

  return grid[a.length][b.length]
}

/** Prints the suggestion and full help, returning the usage exit code. */
function reportUnknownCommand(name: string): ExitCodeValue {
  const visible = COMMANDS.filter((command) => !command.hidden).map(
    (command) => command.name,
  )

  const suggestion = suggestName(name, visible)

  if (suggestion) {
    console.error(`Unknown command '${name}'. Did you mean '${suggestion}'?`)
  }

  console.log(renderHelp(COMMANDS))

  return ExitCode.Usage
}

/**
 * Prints the subcommand suggestion and the parent command's usage, returning
 * the usage exit code. Mirrors {@link reportUnknownCommand} one level down.
 */
function reportUnknownSubcommand(
  parent: CommandSpec,
  subcommands: CommandSpec[],
  name: string,
): ExitCodeValue {
  const suggestion = suggestName(
    name,
    subcommands.map((subcommand) => subcommand.name),
  )

  if (suggestion) {
    console.error(
      `Unknown ${parent.name} subcommand '${name}'. Did you mean '${suggestion}'?`,
    )
  }

  console.log(`Usage: ${parent.usage}`)

  return ExitCode.Usage
}

/**
 * Resolves and runs a subcommand of a router command. The subcommand name is
 * the first positional after the parent command; an absent or `help` token
 * prints the full help (exit 0 for `help`, usage exit when absent), an unknown
 * token reports a did-you-mean. The matched sub-spec parses its own scoped
 * flags and runs against a context whose positionals start after the
 * subcommand. Recurses one level only.
 */
async function runSubcommand(
  parent: CommandSpec,
  subcommands: CommandSpec[],
  argv: string[],
): Promise<number> {
  // parseGlobals exposes the positionals permissively, so the subcommand token
  // is read without first committing to any sub-spec's flag schema.
  const { positionals } = parseGlobals(argv)
  const subName = positionals[1]

  if (!subName) {
    console.log(renderHelp(COMMANDS))

    return ExitCode.Usage
  }

  if (subName === 'help') {
    console.log(renderHelp(COMMANDS))

    return ExitCode.Ok
  }

  const sub = subcommands.find((subcommand) => subcommand.name === subName)

  if (!sub || !sub.run) {
    return reportUnknownSubcommand(parent, subcommands, subName)
  }

  // Drop the subcommand token too, so the sub-spec sees only its own
  // positionals (e.g. the <key> for enable).
  return runCommand(`${parent.name} ${sub.name}`, sub, sub.run, argv, 1)
}

/**
 * The arguments before the first `--help` or `-h`, so `agentplan --help
 * generate` shows the full help and `skills --help list` the help of skills.
 */
function argvBeforeHelp(argv: string[]): string[] {
  const index = argv.findIndex((arg) => arg === '--help' || arg === '-h')

  return index === -1 ? argv : argv.slice(0, index)
}

/**
 * The command or subcommand `--help` should describe, from the positionals
 * before it: `skills generate --help` names the `generate` subcommand. Null for
 * no command or an unknown one, which falls back to the full help.
 */
function helpTarget(positionals: string[]): CommandSpec | null {
  const command = positionals[0] ? lookup(positionals[0]) : undefined

  if (!command || command.hidden) return null

  const sub = command.subcommands?.find(
    (subcommand) => subcommand.name === positionals[1],
  )

  return sub ?? command
}

/**
 * Strictly parses argv for `command`. An unknown flag fails with the parser's
 * own message plus any upgrade hint for that flag. `commandName` is the full
 * name the user typed, such as `skills generate`, and keys the hint lookup.
 */
function parseCommandFlags(
  argv: string[],
  commandName: string,
  command: CommandSpec,
): ReturnType<typeof parseCommand> {
  try {
    return parseCommand(argv, command.flags)
  } catch (error) {
    const unknownOption =
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION'

    if (!unknownOption) throw error

    const flag = firstUnknownOption(argv, command.flags)

    if (flag === null) throw error

    throw new Error(
      withUpgradeHint(error.message, {
        kind: 'cli-flag',
        command: commandName,
        flag,
      }),
    )
  }
}

/**
 * Runs one resolved command or subcommand: parses its flags, builds its
 * context, runs its handler, then shows the update notice. `commandName` is
 * the full name the user typed, such as `skills generate`. `skipPositionals`
 * drops leading positionals that named the command, so the handler sees only
 * its own arguments.
 */
async function runCommand(
  commandName: string,
  command: CommandSpec,
  handler: NonNullable<CommandSpec['run']>,
  argv: string[],
  skipPositionals: number,
): Promise<number> {
  const parsed = parseCommandFlags(argv, commandName, command)
  const positionals = parsed.positionals.slice(skipPositionals)
  const extra = positionals[usagePositionals(command.usage).length]

  if (extra !== undefined) {
    console.error(`Unexpected argument '${extra}'. Usage: ${command.usage}`)

    return ExitCode.Usage
  }

  const format = resolveFormat(parsed.values)
  const ctx = buildContext({ flags: parsed.values, positionals, format })

  const code = await handler(ctx)

  runNotifier(commandName, ctx)

  return code
}

/**
 * Parses argv, resolves the command, builds its context, and runs it. Returns
 * the process exit code. A single try/catch surrounds command resolution and
 * execution so a thrown UserFacingError (or any error) becomes one stderr line
 * and a nonzero code, exactly as the flat dispatcher did.
 */
export async function run(argv: string[]): Promise<number> {
  try {
    const globals = parseGlobals(argv)

    // --version and --help short-circuit before any command runs, even with no
    // command or an unrecognized one. The permissive parse above tolerates
    // unknown options, so re-parse strictly first: `--version --badflag` is a
    // usage error. `<command> --help` parses against that command's flags, so
    // `generate --dry-run --help` prints the help of generate.
    if (globals.values.help && !globals.values.version) {
      const target = helpTarget(parseGlobals(argvBeforeHelp(argv)).positionals)

      parseCommand(argv, target?.flags)
      console.log(target ? renderCommandHelp(target) : renderHelp(COMMANDS))

      return ExitCode.Ok
    }

    if (globals.values.version || globals.values.help) {
      parseCommand(argv, undefined)
      console.log(readPackageVersion())

      return ExitCode.Ok
    }

    if (!globals.command) {
      console.log(renderHelp(COMMANDS))

      return ExitCode.Usage
    }

    const command: CommandSpec | undefined = lookup(globals.command)

    if (!command) {
      return reportUnknownCommand(globals.command)
    }

    if (command.subcommands) {
      return await runSubcommand(command, command.subcommands, argv)
    }

    if (!command.run) {
      // A non-router command without a handler is a registry bug, not user
      // input; fail loudly rather than silently no-op.
      throw new Error(`Command '${command.name}' has no handler`)
    }

    return await runCommand(command.name, command, command.run, argv, 0)
  } catch (error) {
    const translated = translateUserFacingError(error)

    if (translated) {
      console.error(translated.message)

      return translated.code
    }

    console.error(error instanceof Error ? error.message : String(error))

    return ExitCode.Failure
  }
}
