/**
 * Auto-configure PATH for the self-hosted installer (rustup-style).
 *
 * When the bin directory is not on PATH, the installer writes a small marked
 * block into the user's shell rc so a fresh terminal picks agentplan up without
 * the user having to edit dotfiles. The block is delimited by stable markers so
 * it can be recognized for idempotency and removed cleanly on uninstall.
 *
 * This module only appends. It never rewrites or reorders existing rc content:
 * the block is added at the end of the file (creating the file when missing).
 * Shells whose config mechanism does not accept a plain `export PATH` line
 * (fish, nu) are reported as `manual` and nothing is written; the caller prints
 * their real one-line command through pathInstruction.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { detectShellKind } from './path-instruction.ts'
import type { ShellKind } from './path-instruction.ts'

/** Opening marker of the managed PATH block. */
const PATH_BLOCK_BEGIN = '# >>> agentplan PATH (managed) >>>'
/** Closing marker of the managed PATH block. */
const PATH_BLOCK_END = '# <<< agentplan PATH (managed) <<<'

/** Outcome of {@link configurePath}. */
type ConfigurePathResult =
  | { kind: 'configured'; file: string; created: boolean }
  | { kind: 'already'; file: string }
  | { kind: 'manual'; shell: ShellKind }

/** Options accepted by {@link configurePath}; all inputs are injectable for tests. */
type ConfigurePathOptions = {
  /** The bin directory to prepend to PATH. */
  binDir: string
  /** Home directory; defaults to `os.homedir()`. */
  home?: string
  /** Environment; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv
  /** Shell path; defaults to `env.SHELL`. */
  shell?: string
  /** Platform; defaults to `process.platform`. */
  platform?: NodeJS.Platform
}

/**
 * Resolve the shell rc file to edit for a POSIX-style shell, or null when the
 * shell manages PATH through a different mechanism (fish, nu).
 *
 * - zsh: `${ZDOTDIR}/.zshrc` when ZDOTDIR is set, else `~/.zshrc`
 * - bash: `~/.bash_profile` on macOS (Terminal opens login shells), else `~/.bashrc`
 * - posix: `~/.profile`
 */
function resolveRcFile(args: {
  kind: ShellKind
  home: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
}): string | null {
  const { kind, home, env, platform } = args

  switch (kind) {
    case 'zsh': {
      const zdotdir = env.ZDOTDIR
      const base = zdotdir && zdotdir.length > 0 ? zdotdir : home

      return path.join(base, '.zshrc')
    }

    case 'bash':
      return path.join(
        home,
        platform === 'darwin' ? '.bash_profile' : '.bashrc',
      )

    case 'posix':
      return path.join(home, '.profile')

    default:
      // fish and nu manage PATH differently; the caller prints their command.
      return null
  }
}

/**
 * Append a marked PATH block to the user's shell rc so `binDir` is on PATH in
 * new terminals.
 *
 * Idempotent: a rc that already contains {@link PATH_BLOCK_BEGIN} is left
 * untouched and reported as `already`. Append-only: existing content is never
 * rewritten or reordered. When the file is non-empty, exactly one `\n` separates
 * the prior content from the block, so uninstall (which strips the block plus one
 * preceding newline) restores the file byte-for-byte. A missing file (including a
 * custom ZDOTDIR whose dir does not exist) is created containing just the block,
 * reported with `created: true`.
 */
function configurePath(opts: ConfigurePathOptions): ConfigurePathResult {
  const home = opts.home ?? os.homedir()
  const env = opts.env ?? process.env
  const shell = opts.shell ?? env.SHELL
  const platform = opts.platform ?? process.platform
  const kind = detectShellKind(shell)

  const file = resolveRcFile({ kind, home, env, platform })

  if (file === null) {
    return { kind: 'manual', shell: kind }
  }

  // Double-quoted so a bin dir containing spaces stays a single argument.
  const exportLine = `export PATH="${opts.binDir}:$PATH"`
  const block = `${PATH_BLOCK_BEGIN}\n${exportLine}\n${PATH_BLOCK_END}\n`

  let existing: string | null

  try {
    existing = fs.readFileSync(file, 'utf8')
  } catch {
    existing = null
  }

  if (existing !== null && existing.includes(PATH_BLOCK_BEGIN)) {
    return { kind: 'already', file }
  }

  if (existing === null) {
    // Create the file (and its parent dir, e.g. a custom ZDOTDIR) with just the
    // block.
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, block, 'utf8')

    return { kind: 'configured', file, created: true }
  }

  // Append after exactly one separating newline. Inserting it unconditionally
  // (not only when the file lacks a trailing newline) keeps removal lossless:
  // uninstall strips the block plus one immediately-preceding newline, so this
  // separator is exactly what it takes back, leaving the prior content, including
  // its own trailing newline, byte-for-byte intact.
  const separator = existing.length > 0 ? '\n' : ''

  fs.writeFileSync(file, `${existing}${separator}${block}`, 'utf8')

  return { kind: 'configured', file, created: false }
}

export {
  configurePath,
  type ConfigurePathOptions,
  type ConfigurePathResult,
  PATH_BLOCK_BEGIN,
  PATH_BLOCK_END,
}
