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

/** Returns the real path of a folder, or its resolved path when it does not exist. */
function realPathOrResolved(dir: string): string {
  try {
    return fs.realpathSync(dir)
  } catch {
    return path.resolve(dir)
  }
}

/**
 * Walks upward from startDir to find the nearest agentplan config.
 *
 * The home folder's config applies only to commands started in the home
 * folder itself: the walk stops before stepping up into home, so an
 * unconfigured project under home never picks up `~/agentplan.jsonc`. Folders
 * between the start and home are searched, Git repos included, so a repo
 * inside a workspace folder finds the workspace's config. Home is compared by
 * real path, so a symlinked home counts.
 */
export function findWorkspaceConfig(startDir = process.cwd()): string | null {
  const realHome = realPathOrResolved(os.homedir())
  const isHome = (dir: string) => realPathOrResolved(dir) === realHome
  let currentDir = path.resolve(startDir)

  while (true) {
    for (const configFileName of defaultConfigFileNames) {
      const configPath = path.join(currentDir, configFileName)

      if (fs.existsSync(configPath)) {
        return configPath
      }
    }

    const parent = path.dirname(currentDir)

    if (isHome(currentDir) || isHome(parent) || parent === currentDir) {
      return null
    }

    currentDir = parent
  }
}

/** Resolves the config path to use when no explicit `--config` was given. */
function defaultConfigPath(): string {
  // Portable discovery: an explicit --config wins upstream; otherwise walk up
  // from cwd to the nearest agentplan config; otherwise fall back to a config
  // in the current directory. No assumption about install depth or workspace
  // layout, so the tool resolves correctly outside its original nesting.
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
