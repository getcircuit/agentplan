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
 * - it is a regular file whose contents are byte-for-byte the launcher this
 *   exact install root would generate (the canonical {@link launcherScript}
 *   output). A foreign file that merely contains the marker is NOT owned.
 */

import fs from 'node:fs'
import path from 'node:path'
import { cliEntryForInstallRoot, launcherScript } from './launcher-script.ts'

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

  // A regular-file launcher is ours only when its bytes are EXACTLY the launcher
  // this install root would generate. A near-miss file that merely contains the
  // marker, or one that execs a different entry path, is the user's. The launcher
  // body embeds the absolute CLI entry path; the installer derives that from
  // whatever `installRoot` resolved to at install time, so accept the canonical
  // body built from either the realpath'd root or the lexical root.
  if (lstat.isFile()) {
    let contents: string

    try {
      contents = fs.readFileSync(binPath, 'utf8')
    } catch {
      return false
    }

    const rootLexical = path.resolve(installRoot)
    const expectedBodies = new Set([
      launcherScript(cliEntryForInstallRoot(rootReal)),
      launcherScript(cliEntryForInstallRoot(rootLexical)),
    ])

    return expectedBodies.has(contents)
  }

  return false
}

export { isManagedBinEntry }
