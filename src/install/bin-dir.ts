/**
 * Bin-directory selection for the self-hosted installer.
 *
 * Chooses where to place the `agentplan` launcher entry, preferring directories
 * that are already on `PATH` and provably writable. The decision inputs (home,
 * PATH) are injectable so the behavior is deterministic under test. The
 * installer never uses sudo: a non-writable candidate is simply skipped.
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Report whether a directory exists and is writable by this process.
 *
 * Uses a create-temp-file-then-unlink probe rather than `fs.accessSync(W_OK)`,
 * which reports false positives on some filesystems (network mounts, overlay
 * filesystems, containers). The probe is the only honest signal.
 */
function isWritableDir(dir: string): boolean {
  let stat: fs.Stats

  try {
    stat = fs.statSync(dir)
  } catch {
    return false
  }

  if (!stat.isDirectory()) return false

  const probe = path.join(
    dir,
    `.agentplan-write-probe-${process.pid}-${Math.floor(Math.random() * 1e9)}`,
  )

  try {
    fs.writeFileSync(probe, '0')
    fs.unlinkSync(probe)

    return true
  } catch {
    try {
      // Best-effort cleanup if the write partially succeeded.
      fs.unlinkSync(probe)
    } catch {
      // ponytail: nothing to clean up; the probe never landed.
    }

    return false
  }
}

/**
 * Report whether a directory permits executing a freshly written script.
 *
 * Writes a tiny `0o755` shell script into `dir`, spawns it, and checks it ran
 * and printed `ok`. A directory can be writable yet refuse execution (a `noexec`
 * mount is the classic case): {@link isWritableDir} passes there, but a launcher
 * or symlinked CLI placed in it would fail only when invoked. This probe surfaces
 * that BEFORE the installer mutates the install root.
 *
 * Returns false if the dir does not exist, the write fails, or execution is
 * blocked. POSIX-oriented (`/bin/sh`); the installer targets macOS and Linux.
 * The temp script is unlinked on every path (best-effort cleanup).
 */
function isExecutableDir(dir: string): boolean {
  let stat: fs.Stats

  try {
    stat = fs.statSync(dir)
  } catch {
    return false
  }

  if (!stat.isDirectory()) return false

  const probe = path.join(
    dir,
    `.agentplan-exec-probe-${process.pid}-${Math.floor(Math.random() * 1e9)}`,
  )

  try {
    fs.writeFileSync(probe, '#!/bin/sh\necho ok\n', { mode: 0o755 })
    fs.chmodSync(probe, 0o755)
    const result = spawnSync(probe, [], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })

    return result.status === 0 && (result.stdout ?? '').trim() === 'ok'
  } catch {
    return false
  } finally {
    try {
      fs.unlinkSync(probe)
    } catch {
      // ponytail: nothing to clean up; the probe never landed.
    }
  }
}

/**
 * Normalize a path for PATH-membership comparison.
 *
 * Realpath-resolves existing paths so symlinked entries and `~`-relative
 * directories compare equal to their canonical form. Falls back to
 * `path.resolve` when the path does not exist yet.
 */
function canonicalizePath(target: string): string {
  try {
    return fs.realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

/**
 * Report whether `dir` is a member of `pathEnv` (defaults to `process.env.PATH`).
 *
 * Both sides are canonicalized so `~/.local/bin` matches `/Users/me/.local/bin`
 * and symlinked PATH entries do not false-negative.
 */
function isOnPath(dir: string, pathEnv?: string): boolean {
  const raw = pathEnv ?? process.env.PATH ?? ''
  const target = canonicalizePath(dir)

  return raw
    .split(path.delimiter)
    .filter((entry) => entry.length > 0)
    .some((entry) => canonicalizePath(entry) === target)
}

/** Result of choosing a bin directory for the `agentplan` launcher entry. */
type SelectedBinDir = {
  /** Absolute path to the chosen bin directory. */
  dir: string
  /** True when the fallback had to create the directory. */
  created: boolean
  /** True when the chosen directory is on PATH. */
  onPath: boolean
}

/** Options for {@link selectBinDir}; all injectable for deterministic tests. */
type SelectBinDirOptions = {
  home?: string
  pathEnv?: string
}

/**
 * Choose where to place the `agentplan` launcher entry.
 *
 * Candidate precedence: `<home>/.local/bin`, then `<home>/bin`. The first
 * candidate that is both on PATH and writable wins. If none qualify, the
 * fallback ensures `<home>/.local/bin` exists and is writable, then returns it,
 * never `~/.agentplan/bin`, and never via sudo.
 *
 * Homebrew-managed directories (`$(brew --prefix)/bin`, `/usr/local/bin` on
 * Intel macOS) are intentionally excluded: agentplan is not a Homebrew package,
 * and placing a non-brew symlink there causes `brew doctor` warnings and
 * pollutes a directory Homebrew manages.
 *
 * Throws when the fallback `~/.local/bin` exists but cannot be written (e.g. a
 * read-only directory): returning a non-writable directory would only defer the
 * failure to a later filesystem write. The caller surfaces this error before
 * mutating the install root.
 */
function selectBinDir(opts: SelectBinDirOptions = {}): SelectedBinDir {
  // Resolve home via os.homedir(), matching app-paths.ts so the bin dir and the
  // install root never disagree about the home. os.homedir() honors $HOME on
  // POSIX and falls back to the passwd entry when $HOME is unset, so a thin
  // environment (no $HOME) still lands in a real home rather than at `/.local/bin`.
  const home = opts.home ?? os.homedir()
  const { pathEnv } = opts

  const candidates = [path.join(home, '.local', 'bin'), path.join(home, 'bin')]

  for (const candidate of candidates) {
    if (isOnPath(candidate, pathEnv) && isWritableDir(candidate)) {
      return { dir: candidate, created: false, onPath: true }
    }
  }

  // Fallback: own ~/.local/bin, creating it if needed. It may not be on PATH;
  // the installer prints PATH guidance in that case.
  const fallback = path.join(home, '.local', 'bin')
  const existed = fs.existsSync(fallback)

  fs.mkdirSync(fallback, { recursive: true })
  if (!isWritableDir(fallback)) {
    throw new Error(
      `bin directory is not writable: ${fallback}. ` +
        `Fix its permissions, or pass --bin-dir <writable-dir>.`,
    )
  }

  return {
    dir: fallback,
    created: !existed,
    onPath: isOnPath(fallback, pathEnv),
  }
}

export {
  isExecutableDir,
  isOnPath,
  isWritableDir,
  selectBinDir,
  type SelectBinDirOptions,
  type SelectedBinDir,
}
