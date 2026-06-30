/**
 * Shared ownership recognition for the `agentplan` bin entry.
 *
 * The installer wires the bin entry one of two ways: a symlink into the install
 * root's `pkg`, or, when a symlink cannot run (a Node resolve quirk), a regular
 * file launcher script that execs the CLI through Node. Both the installer
 * (deciding whether it may clobber an existing entry) and the uninstaller
 * (deciding whether it may remove one) must recognize EITHER mechanism as ours,
 * and must leave anything else (a user's own binary or script) untouched.
 *
 * An entry is ours when:
 * - it is a symlink whose realpath resolves to or under the install root, OR
 * - it is a regular file containing {@link LAUNCHER_MARKER} that also references
 *   a path under the install root (the launcher we wrote embeds the marker and
 *   the absolute CLI entry path, which lives under the install root).
 */

import fs from 'node:fs'
import path from 'node:path'
import { LAUNCHER_MARKER } from './launcher-marker.ts'

/** Resolve the install root's realpath, falling back to a lexical resolve. */
function resolveRootReal(installRoot: string): string {
  try {
    return fs.realpathSync(installRoot)
  } catch {
    return path.resolve(installRoot)
  }
}

/** Whether `candidate` equals `root` or sits beneath it. */
function isUnderRoot(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep)
}

/**
 * Whether the entry at `binPath` is a managed `agentplan` bin entry owned by the
 * install at `installRoot` (a symlink into the root, or a marked launcher
 * referencing the root). Returns false when nothing is there or the entry is the
 * user's.
 */
function isManagedBinEntry(binPath: string, installRoot: string): boolean {
  let lstat: fs.Stats
  try {
    lstat = fs.lstatSync(binPath)
  } catch {
    return false
  }

  const rootReal = resolveRootReal(installRoot)

  if (lstat.isSymbolicLink()) {
    let real: string | null
    try {
      real = fs.realpathSync(binPath)
    } catch {
      real = null
    }
    return real != null && isUnderRoot(real, rootReal)
  }

  // A regular-file launcher is ours only when it carries our marker AND points
  // back into the install root. The marker alone is not enough: a copied or
  // stale launcher pointing at a different root is not this install's to touch.
  if (lstat.isFile()) {
    let contents: string
    try {
      contents = fs.readFileSync(binPath, 'utf8')
    } catch {
      return false
    }
    if (!contents.includes(LAUNCHER_MARKER)) return false
    const rootLexical = path.resolve(installRoot)
    return (
      referencesPathUnder(contents, rootReal) ||
      referencesPathUnder(contents, rootLexical)
    )
  }

  return false
}

/**
 * Whether the launcher body references an absolute path at or under `root`.
 *
 * The launcher execs the CLI by its absolute, single-quoted entry path
 * (`<installRoot>/pkg/dist/cli.mjs`). A plain substring test for the root prefix
 * is enough to confirm the launcher belongs to this install root, and is robust
 * to the surrounding shell quoting.
 */
function referencesPathUnder(contents: string, root: string): boolean {
  return contents.includes(root + path.sep) || contents.includes(`${root}'`)
}

export { isManagedBinEntry }
