/**
 * Shell-aware PATH guidance for the self-hosted installer.
 *
 * Pure module: classifies the user's shell and returns the correct session and
 * persistent instructions for adding a directory to PATH. Never writes to disk.
 */

/** The set of shells for which specific guidance is emitted. */
type ShellKind = 'zsh' | 'bash' | 'fish' | 'nu' | 'posix'

/**
 * Classify the user's shell from a `$SHELL`-style absolute path.
 *
 * Looks at the basename of the path only:
 * - Contains `"zsh"` -> `"zsh"`
 * - Contains `"bash"` -> `"bash"`
 * - Contains `"fish"` -> `"fish"`
 * - Is exactly `"nu"` -> `"nu"` (nushell; substring matches like `"gnu"` are rejected)
 * - Anything else, or `undefined` -> `"posix"`
 */
function detectShellKind(shellPath: string | undefined): ShellKind {
  if (!shellPath) return 'posix'
  const base = shellPath.split('/').pop() ?? ''
  if (base.includes('zsh')) return 'zsh'
  if (base.includes('bash')) return 'bash'
  if (base.includes('fish')) return 'fish'
  if (base === 'nu') return 'nu'
  return 'posix'
}

/** Session and persistent guidance for putting a directory on PATH. */
type PathInstruction = {
  /** Command to run in the current shell to use agentplan this session. */
  session: string
  /** Human guidance to make the change permanent (names the exact file or command). */
  persistent: string
}

/**
 * Return shell-correct guidance for putting `binDir` on PATH.
 *
 * `opts.shell` defaults to `opts.env.SHELL` (or `process.env.SHELL`).
 * `opts.env` defaults to `process.env`.
 *
 * Shell-specific behavior:
 * - **fish**: `fish_add_path` both applies immediately and persists; a single
 *   command covers both the session and permanent cases.
 * - **zsh**: uses `${ZDOTDIR}/.zshrc` when `ZDOTDIR` is set, else `~/.zshrc`.
 * - **bash**: targets `~/.bashrc`; notes `~/.bash_profile` for login shells on macOS.
 * - **nu** (Nushell): uses `$env.PATH = ($env.PATH | prepend '...')` syntax.
 * - **posix** (sh/dash/ksh/unknown): targets `~/.profile`.
 */
function pathInstruction(
  binDir: string,
  opts?: { shell?: string; env?: NodeJS.ProcessEnv },
): PathInstruction {
  const env = opts?.env ?? process.env
  const shellPath = opts?.shell ?? env['SHELL']
  const kind = detectShellKind(shellPath)

  switch (kind) {
    case 'fish':
      return {
        session: `fish_add_path ${binDir}`,
        persistent: `Run \`fish_add_path ${binDir}\` once; fish persists it.`,
      }

    case 'zsh': {
      const zdotdir = env['ZDOTDIR']
      const rcFile =
        zdotdir && zdotdir.length > 0 ? `${zdotdir}/.zshrc` : `~/.zshrc`
      return {
        session: `export PATH="${binDir}:$PATH"`,
        persistent: `Add \`export PATH="${binDir}:$PATH"\` to ${rcFile}`,
      }
    }

    case 'bash':
      return {
        session: `export PATH="${binDir}:$PATH"`,
        persistent: `Add \`export PATH="${binDir}:$PATH"\` to ~/.bashrc (or ~/.bash_profile for login shells on macOS)`,
      }

    case 'nu':
      return {
        session: `$env.PATH = ($env.PATH | prepend '${binDir}')`,
        persistent: `Add \`$env.PATH = ($env.PATH | prepend '${binDir}')\` to your Nushell env.nu`,
      }

    default:
      return {
        session: `export PATH="${binDir}:$PATH"`,
        persistent: `Add \`export PATH="${binDir}:$PATH"\` to ~/.profile`,
      }
  }
}

export {
  detectShellKind,
  pathInstruction,
  type PathInstruction,
  type ShellKind,
}
