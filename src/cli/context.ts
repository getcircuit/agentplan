import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTui } from './tui/index.ts'
import type { Tui } from './tui/index.ts'
import { defaultConfigFileNames } from '../paths.ts'

/**
 * The resolved invocation a command handler runs against. Derived from parsed
 * argv: the absolute config path, the requested output format (undefined means
 * "auto-detect from the stream" at emit time, matching the historical
 * behavior), the scoped flag values and remaining positionals, plus the two
 * output streams and the TUI facade.
 */
export type CliContext = {
  /** Absolute path to the agentplan config the command operates on. */
  configPath: string
  /** Explicit output format, or undefined to auto-detect per stream. */
  format: 'json' | 'text' | undefined
  /** Command-scoped flag values, keyed by long flag name. */
  flags: Record<string, unknown>
  /** Positional arguments after the command name (and any subcommand). */
  positionals: string[]
  stdout: NodeJS.WriteStream
  stderr: NodeJS.WriteStream
  /**
   * Interactive status surface (spinners, progress bars, tasks, styled log
   * lines) bound to {@link stderr}. Status renders to stderr so stdout carries
   * only the command's payload: under `--json` stdout stays exactly the JSON
   * object, and piped text output is never polluted by spinner frames. On a
   * non-TTY stderr the facade reports `caps.interactive === false` and every
   * primitive degrades to plain lines.
   */
  tui: Tui
}

/**
 * Returns the real path of a directory, falling back to its resolved absolute
 * path if the filesystem lookup fails.
 */
function realPathOrResolved(dir: string): string {
  try {
    return fs.realpathSync(dir)
  } catch {
    return path.resolve(dir)
  }
}

/**
 * Returns the nearest config path or null. The search includes the Git root
 * and checks HOME itself when started there. It stops before stepping up into
 * HOME, comparing real paths so a symlinked HOME counts.
 */
export function findWorkspaceConfig(startDir = process.cwd()): string | null {
  let currentDir = path.resolve(startDir)
  const homeDir = path.resolve(os.homedir())

  const realHome = realPathOrResolved(homeDir)
  const isHome = (dir: string) =>
    dir === homeDir || realPathOrResolved(dir) === realHome
  const startsInHome = isHome(currentDir)

  while (true) {
    for (const configFileName of defaultConfigFileNames) {
      const configPath = path.join(currentDir, configFileName)

      if (fs.existsSync(configPath)) {
        return configPath
      }
    }

    const parent = path.dirname(currentDir)

    if (
      parent === currentDir ||
      fs.existsSync(path.join(currentDir, '.git')) ||
      startsInHome ||
      isHome(parent)
    ) {
      return null
    }

    currentDir = parent
  }
}

/** Resolves the config path to use when no explicit `--config` was given. */
function defaultConfigPath(): string {
  // Without an explicit config or a workspace match, target the current directory.
  return (
    findWorkspaceConfig() ||
    path.resolve(process.cwd(), defaultConfigFileNames[0])
  )
}

/**
 * Builds a {@link CliContext} from parsed flag values and positionals. The
 * config path is resolved to an absolute path the same way the flat parser did:
 * explicit `--config` wins, otherwise upward discovery from cwd.
 *
 * The TUI facade is assembled over stderr so interactive status never touches
 * stdout. Building a context does not itself write anything to either stream.
 */
export function buildContext(input: {
  flags: Record<string, unknown>
  positionals: string[]
  format: 'json' | 'text' | undefined
}): CliContext {
  const { config } = input.flags

  return {
    configPath: path.resolve(
      typeof config === 'string' ? config : defaultConfigPath(),
    ),
    format: input.format,
    flags: input.flags,
    positionals: input.positionals,
    stdout: process.stdout,
    stderr: process.stderr,
    tui: createTui(process.stderr),
  }
}
