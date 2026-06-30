/**
 * Uninstall logic for the self-hosted install.
 *
 * Removes the self-hosted install: the package directory (`<installRoot>/pkg`),
 * `install.json`, and the `agentplan` bin launcher entry (only when it is ours).
 * It removes those artifacts individually and only deletes `<installRoot>`
 * itself when it is left empty, never wholesale. This matters when
 * `AGENTPLAN_INSTALL_ROOT` overlaps another data directory: a recursive removal
 * of the root would take out sibling files.
 *
 * It deliberately KEEPS every workspace's `agentplan.jsonc` and the artifacts
 * agentplan generated into those workspaces (`AGENTS.md`, the lock, schema,
 * harness bridges, skill links, MCP configs). Those live in each workspace, not
 * in the install root, so uninstalling the CLI never touches a user's config or
 * generated output. The command is non-interactive.
 */

import fs from 'node:fs'
import path from 'node:path'
import { resolveAgentplanInstallRoot } from './app-paths.ts'

/** Options accepted by {@link uninstall}. */
type UninstallOptions = {
  /** Override the install root; defaults to {@link resolveAgentplanInstallRoot}. */
  installRoot?: string
}

/** Machine-readable result of an uninstall run. */
type UninstallResult = {
  removed: boolean
  installRoot: string
  /** The bin entry path read from install.json, when one was recorded. */
  binPath: string | null
  /** Whether the bin entry was removed (false when foreign or absent). */
  binRemoved: boolean
  /** Whether a foreign bin entry was found and deliberately left in place. */
  foreignBin: boolean
  /** Whether the now-empty install root itself was removed. */
  rootRemoved: boolean
  /** Human-readable note of what is intentionally kept. */
  kept: string[]
}

/** Shape of the fields we read out of `install.json`. */
type InstallMetadata = { binPath?: unknown }

function readBinPath(installRoot: string): string | null {
  const metadataPath = path.join(installRoot, 'install.json')
  let raw: string
  try {
    raw = fs.readFileSync(metadataPath, 'utf8')
  } catch {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as InstallMetadata
    return typeof parsed.binPath === 'string' && parsed.binPath.length > 0
      ? parsed.binPath
      : null
  } catch {
    return null
  }
}

/**
 * Whether the bin entry is one this installer created and may safely remove.
 *
 * Mirrors the ownership check in install-self's `assertBinPathReplaceable`: a
 * symlink whose realpath resolves under the install root is ours. Anything else
 * (a real binary, a foreign symlink) is left untouched.
 */
function isOurBinEntry(binPath: string, installRoot: string): boolean {
  let lstat: fs.Stats
  try {
    lstat = fs.lstatSync(binPath)
  } catch {
    return false
  }
  if (!lstat.isSymbolicLink()) return false

  let real: string | null
  try {
    real = fs.realpathSync(binPath)
  } catch {
    real = null
  }
  let rootReal: string
  try {
    rootReal = fs.realpathSync(installRoot)
  } catch {
    rootReal = path.resolve(installRoot)
  }
  return (
    real != null && (real === rootReal || real.startsWith(rootReal + path.sep))
  )
}

const KEPT_NOTE = [
  'workspace agentplan.jsonc and generated artifacts (AGENTS.md, lock, schema, bridges, skills, MCP configs)',
]

/** Remove the self-hosted agentplan install. Returns what was removed and kept. */
function uninstall(options: UninstallOptions = {}): UninstallResult {
  const installRoot = path.resolve(
    options.installRoot ?? resolveAgentplanInstallRoot(),
  )

  if (!fs.existsSync(path.join(installRoot, 'install.json'))) {
    return {
      removed: false,
      installRoot,
      binPath: null,
      binRemoved: false,
      foreignBin: false,
      rootRemoved: false,
      kept: KEPT_NOTE,
    }
  }

  const binPath = readBinPath(installRoot)
  let binRemoved = false
  let foreignBin = false
  if (binPath) {
    if (isOurBinEntry(binPath, installRoot)) {
      fs.rmSync(binPath, { force: true })
      binRemoved = true
    } else if (fs.existsSync(binPath)) {
      foreignBin = true
    }
  }

  // Remove only the install artifacts, never the install root wholesale. When
  // AGENTPLAN_INSTALL_ROOT overlaps another data directory, a recursive removal
  // of the root would take out sibling files. Remove pkg and install.json
  // individually, then remove the root ONLY if it is now empty.
  fs.rmSync(path.join(installRoot, 'pkg'), { recursive: true, force: true })
  fs.rmSync(path.join(installRoot, 'install.json'), { force: true })
  let rootRemoved = false
  try {
    fs.rmdirSync(installRoot)
    rootRemoved = true
  } catch {
    // The root still holds sibling files. Leave it in place.
  }

  return {
    removed: true,
    installRoot,
    binPath,
    binRemoved,
    foreignBin,
    rootRemoved,
    kept: KEPT_NOTE,
  }
}

export { uninstall, type UninstallOptions, type UninstallResult }
