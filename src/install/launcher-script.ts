/**
 * Canonical generator for the regular-file launcher the self-hosted installer
 * writes when a bin symlink cannot run.
 *
 * Lives in its own module so both the installer (which writes the launcher) and
 * the ownership recognizer (which must recognize EXACTLY the body it would have
 * written) share one generator without a circular import. The launcher body is
 * fully determined by the install root, so ownership can be decided by an exact
 * string comparison against {@link launcherScript} rather than a loose marker
 * substring match.
 */

import path from 'node:path'
import { LAUNCHER_MARKER } from './launcher-marker.ts'

/**
 * Relative path from a package root to the CLI entry.
 *
 * Used for both the staged entry path (verify before publish) and the published
 * `<installRoot>/pkg` entry path (the bin symlink target). agentplan compiles to
 * a single self-contained `dist/cli.mjs` (not `dist/cli/index.mjs`).
 */
const CLI_ENTRY_REL = path.join('dist', 'cli.mjs')

/**
 * The absolute CLI entry path for an install rooted at `installRoot`:
 * `<installRoot>/pkg/dist/cli.mjs`. This is the path the launcher execs and the
 * target a bin symlink points at.
 */
function cliEntryForInstallRoot(installRoot: string): string {
  return path.join(installRoot, 'pkg', CLI_ENTRY_REL)
}

/**
 * POSIX single-quote-escape a string for safe interpolation into `sh`.
 *
 * Wraps the value in single quotes and rewrites every embedded single quote as
 * `'\''` (close-quote, escaped quote, reopen-quote). Inside single quotes the
 * shell treats `$`, backticks, and double quotes literally, so the result is
 * inert no matter what the path contains. Apply this to ANY path interpolated
 * into a generated shell script.
 */
function shSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** Build the launcher-script body that execs the installed CLI through Node. */
function launcherScript(cliEntry: string): string {
  return `#!/bin/sh\n${LAUNCHER_MARKER}\nexec node ${shSingleQuote(cliEntry)} "$@"\n`
}

export { CLI_ENTRY_REL, cliEntryForInstallRoot, launcherScript, shSingleQuote }
