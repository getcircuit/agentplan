import { parseArgs } from 'node:util'

import type { FlagSpec } from './command-spec.ts'

/**
 * Flags recognized for every command, parsed alongside each command's own
 * scoped flags. `--config` selects the workspace config; `--help` and
 * `--version` short-circuit before any command runs.
 */
export const GLOBAL_FLAGS: FlagSpec = {
  config: {
    type: 'string',
    describe: 'Path to agentplan.jsonc',
    placeholder: '<path>',
  },
  help: { type: 'boolean', short: 'h', describe: 'Show help' },
  version: { type: 'boolean', describe: 'Print the agentplan version' },
}

/** parseArgs `options` shape derived from a {@link FlagSpec}. */
type ParseArgsOptions = Record<
  string,
  { type: 'string' | 'boolean'; short?: string }
>

/** Translates a {@link FlagSpec} into the `options` shape `node:util` parseArgs expects. */
function toParseArgsOptions(spec: FlagSpec): ParseArgsOptions {
  const options: ParseArgsOptions = {}

  for (const [name, flag] of Object.entries(spec)) {
    options[name] = flag.short
      ? { type: flag.type, short: flag.short }
      : { type: flag.type }
  }

  return options
}

/**
 * A permissive first pass that extracts the command name, the global flags, and
 * the full positional list without rejecting command-specific flags it does not
 * yet know about. Used to resolve which command's scoped schema the strict pass
 * should apply, and to read a subcommand token before its sub-spec is known.
 */
export function parseGlobals(argv: string[]): {
  command: string | undefined
  positionals: string[]
  values: Record<string, unknown>
} {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: toParseArgsOptions(GLOBAL_FLAGS),
  })

  return { command: positionals[0], positionals, values }
}

/**
 * Strictly parses argv against the global flags merged with a single command's
 * scoped flags. Unknown flags for the command are a parse error (parseArgs
 * throws). Returns the flag values and the positionals that follow the command
 * name.
 */
export function parseCommand(
  argv: string[],
  commandFlags: FlagSpec | undefined,
): { values: Record<string, unknown>; positionals: string[] } {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: commandOptions(commandFlags),
  })

  // positionals[0] is the command name itself; the handler sees what follows.
  return { values, positionals: positionals.slice(1) }
}

/**
 * The first option in `argv` that neither the global flags nor `commandFlags`
 * declare, as the user wrote it (`--target`, `-x`), or null when every option
 * is declared. Tokenizes exactly as {@link parseCommand} does, so short flags,
 * grouped short flags and `--name=value` resolve the same way, and tokens after
 * `--` are positionals.
 */
export function firstUnknownOption(
  argv: string[],
  commandFlags: FlagSpec | undefined,
): string | null {
  const options = commandOptions(commandFlags)
  const { tokens } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    tokens: true,
    options,
  })

  for (const token of tokens) {
    if (token.kind === 'option' && !(token.name in options)) {
      return token.rawName
    }
  }

  return null
}

/** The parseArgs options for one command: the global flags plus its own. */
function commandOptions(commandFlags: FlagSpec | undefined): ParseArgsOptions {
  return {
    ...toParseArgsOptions(GLOBAL_FLAGS),
    ...toParseArgsOptions(commandFlags ?? {}),
  }
}
