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
import { PATH_BLOCK_BEGIN, PATH_BLOCK_END } from './configure-path.ts'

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
  /** The shell rc recorded in install.json we would edit, or null when none. */
  pathConfigFile: string | null
  /**
   * Whether the managed PATH block was removed from the recorded rc. Under
   * `dryRun` this predicts whether it would be removed.
   */
  pathConfigRemoved: boolean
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
type InstallMetadata = { binPath?: unknown; pathConfig?: unknown }

/** The `binPath` and `pathConfig.file` recorded in install.json, if present. */
type RecordedInstall = { binPath: string | null; pathConfigFile: string | null }

function readInstallMetadata(installRoot: string): RecordedInstall {
  const empty: RecordedInstall = { binPath: null, pathConfigFile: null }
  const metadataPath = path.join(installRoot, 'install.json')
  let raw: string

  try {
    raw = fs.readFileSync(metadataPath, 'utf8')
  } catch {
    return empty
  }

  let parsed: InstallMetadata

  try {
    parsed = JSON.parse(raw) as InstallMetadata
  } catch {
    return empty
  }

  const binPath =
    typeof parsed.binPath === 'string' && parsed.binPath.length > 0
      ? parsed.binPath
      : null

  // pathConfig is an optional { file: string } object; narrow before trusting it.
  let pathConfigFile: string | null = null

  if (
    parsed.pathConfig != null &&
    typeof parsed.pathConfig === 'object' &&
    'file' in parsed.pathConfig
  ) {
    const { file } = parsed.pathConfig as { file?: unknown }

    if (typeof file === 'string' && file.length > 0) pathConfigFile = file
  }

  return { binPath, pathConfigFile }
}

/**
 * Strip the managed PATH block from `contents`, plus one immediately-preceding
 * newline, and return the new contents, or null when no block is present.
 *
 * Removes the region from {@link PATH_BLOCK_BEGIN} through {@link PATH_BLOCK_END}
 * inclusive. Surrounding content is otherwise untouched.
 */
function removeManagedBlock(contents: string): string | null {
  const beginIndex = contents.indexOf(PATH_BLOCK_BEGIN)

  if (beginIndex === -1) return null

  const endMarker = contents.indexOf(PATH_BLOCK_END, beginIndex)

  if (endMarker === -1) return null

  // Consume the end marker line up to and including its trailing newline.
  let endIndex = endMarker + PATH_BLOCK_END.length

  if (contents[endIndex] === '\n') endIndex += 1

  // Also drop one newline immediately before the block, so removing an appended
  // block does not leave a dangling blank line.
  let start = beginIndex

  if (start > 0 && contents[start - 1] === '\n') start -= 1

  return contents.slice(0, start) + contents.slice(endIndex)
}

/**
 * Remove the managed PATH block from the recorded rc file, if any.
 *
 * Returns true when the block was present and stripped. Honors `dryRun`: it
 * reports whether removal would occur without touching the file. Never deletes
 * the file; only rewrites it when the content actually changed.
 */
function removePathConfig(file: string | null, dryRun: boolean): boolean {
  if (file == null) return false

  let contents: string

  try {
    contents = fs.readFileSync(file, 'utf8')
  } catch {
    return false
  }

  const updated = removeManagedBlock(contents)

  if (updated == null || updated === contents) return false

  if (!dryRun) fs.writeFileSync(file, updated, 'utf8')

  return true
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
      pathConfigFile: null,
      pathConfigRemoved: false,
      rootRemoved: false,
      kept: KEPT_NOTE,
      dryRun: Boolean(options.dryRun),
    }
  }

  const { binPath, pathConfigFile } = readInstallMetadata(installRoot)
  const isManaged = binPath != null && isManagedBinEntry(binPath, installRoot)
  const foreignBin = binPath != null && !isManaged && fs.existsSync(binPath)

  if (options.dryRun) {
    // Report what removal would do without touching the filesystem. The root
    // would be left only if a sibling other than the two install artifacts
    // survives it. Removing the PATH block is independent of the install-root
    // removal and is predicted (not applied) here.
    return {
      removed: true,
      installRoot,
      binPath,
      binRemoved: isManaged,
      foreignBin,
      pathConfigFile,
      pathConfigRemoved: removePathConfig(pathConfigFile, true),
      rootRemoved: rootWouldEmpty(installRoot),
      kept: KEPT_NOTE,
      dryRun: true,
    }
  }

  // Remove the managed PATH block from the recorded rc first, independently of
  // the install-root artifacts. This never deletes the file.
  const pathConfigRemoved = removePathConfig(pathConfigFile, false)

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
    pathConfigFile,
    pathConfigRemoved,
    rootRemoved,
    kept: KEPT_NOTE,
    dryRun: false,
  }
}

export { uninstall, type UninstallOptions, type UninstallResult }
