import type { CommandSpec } from '../command-spec.ts'
import type { CliContext } from '../context.ts'
import { runInstallSelf } from '../../install/run-install-self.ts'

/** Reads a string flag, or returns undefined when it is absent. */
function stringFlag(
  flags: Record<string, unknown>,
  name: string,
): string | undefined {
  const value = flags[name]

  return typeof value === 'string' ? value : undefined
}

/** Reads a boolean flag, defaulting to false when it is absent. */
function boolFlag(flags: Record<string, unknown>, name: string): boolean {
  return flags[name] === true
}

/** Installs agentplan from an extracted npm package directory (the install.sh handoff). */
function run(ctx: CliContext): Promise<number> {
  const from = stringFlag(ctx.flags, 'from')

  // install-self is the install.sh handoff and cannot proceed without the
  // extracted package directory; fail fast with a clear message.
  if (!from) {
    throw new Error('install-self requires --from <extracted-package-dir>')
  }

  return runInstallSelf({
    from,
    manifest: stringFlag(ctx.flags, 'manifest'),
    binDir: stringFlag(ctx.flags, 'bin-dir'),
    installRoot: stringFlag(ctx.flags, 'install-root'),
    force: Boolean(ctx.flags.force),
    modifyPath: !boolFlag(ctx.flags, 'no-modify-path'),
    json: Boolean(ctx.flags.json),
    tui: ctx.tui,
  })
}

/** The `install-self` command spec. */
export const installSelfCommand: CommandSpec = {
  name: 'install-self',
  group: 'self-management',
  summary:
    'Install agentplan from an extracted package directory (install.sh handoff)',
  usage: 'agentplan install-self --from <extracted-package-dir> [options]',
  // An install.sh handoff, not a user-facing command; kept out of the help.
  hidden: true,
  flags: {
    from: {
      type: 'string',
      describe: 'Extracted package directory (the npm tarball package/ root)',
    },
    manifest: {
      type: 'string',
      describe: 'Release manifest path for version cross-check',
    },
    'install-root': { type: 'string', describe: 'Override the install root' },
    'bin-dir': { type: 'string', describe: 'Override the bin directory' },
    force: {
      type: 'boolean',
      describe: 'Replace a foreign entry or reinstall/downgrade',
    },
    'no-modify-path': {
      type: 'boolean',
      describe: 'Do not edit your shell rc to put agentplan on PATH',
    },
    json: { type: 'boolean', describe: 'Emit a machine-readable JSON result' },
  },
  run,
}
