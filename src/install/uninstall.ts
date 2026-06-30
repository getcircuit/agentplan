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
import { isManagedBinEntry } from './bin-ownership.ts'

/** Options accepted by {@link uninstall}. */
type UninstallOptions = {
  /** Override the install root; defaults to {@link resolveAgentplanInstallRoot}. */
  installRoot?: string
  /** Compute what would be removed without mutating anything. */
  dryRun?: boolean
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
  /**
   * Whether the now-empty install root itself was removed. Under `dryRun` this
   * predicts whether it would be removed.
   */
  rootRemoved: boolean
  /** Human-readable note of what is intentionally kept. */
  kept: string[]
  /** True when nothing was mutated because this was a dry run. */
  dryRun: boolean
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
 * Predict whether the install root would be left empty (and so removed) after
 * deleting `pkg` and `install.json`. True only when those two are the sole
 * remaining entries; any sibling file keeps the root in place.
 */
function rootWouldEmpty(installRoot: string): boolean {
  let entries: string[]

  try {
    entries = fs.readdirSync(installRoot)
  } catch {
    return false
  }

  const installArtifacts = new Set(['pkg', 'install.json'])

  return entries.every((entry) => installArtifacts.has(entry))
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
      dryRun: Boolean(options.dryRun),
    }
  }

  const binPath = readBinPath(installRoot)
  const isManaged = binPath != null && isManagedBinEntry(binPath, installRoot)
  const foreignBin = binPath != null && !isManaged && fs.existsSync(binPath)

  if (options.dryRun) {
    // Report what removal would do without touching the filesystem. The root
    // would be left only if a sibling other than the two install artifacts
    // survives it.
    return {
      removed: true,
      installRoot,
      binPath,
      binRemoved: isManaged,
      foreignBin,
      rootRemoved: rootWouldEmpty(installRoot),
      kept: KEPT_NOTE,
      dryRun: true,
    }
  }

  let binRemoved = false

  // A managed entry is ours to remove whether it was wired as a symlink into
  // the install root or as a marked launcher script referencing it.
  if (isManaged && binPath != null) {
    fs.rmSync(binPath, { force: true })
    binRemoved = true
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
    dryRun: false,
  }
}

export { uninstall, type UninstallOptions, type UninstallResult }
