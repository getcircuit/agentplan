/**
 * Locate the self-hosted install that owns the running CLI, and read its
 * recorded layout from `install.json`.
 *
 * `agentplan update` reinstalls in place, so it must target the SAME install
 * root and bin directory the running CLI was installed into, not the default
 * location. A custom install (`install.sh --bin-dir ~/bin`, or a non-default
 * `AGENTPLAN_INSTALL_ROOT`) would otherwise go stale or be silently duplicated
 * at the default location.
 *
 * The running CLI lives at `<installRoot>/pkg/dist/cli.mjs`. This walks up from
 * the running module to the first ancestor that both holds an `install.json`
 * and contains the running module under its `pkg` directory, then parses that
 * `install.json`. When the running binary is not inside a managed install (dev
 * checkout, npx, a copy moved elsewhere), it returns `fromManaged: false` so the
 * caller can decide to fall back to the default root WITH a clear notice rather
 * than silently creating a second install.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BinMechanism } from './install-self.ts'

/** The install layout recorded in `install.json`, parsed into a typed value. */
type RecordedInstall = {
  installRoot: string
  binDir?: string
  binPath?: string
  binMechanism?: BinMechanism
}

/** Where an update should install, and whether it came from a managed install. */
type ResolvedInstallLocation = {
  /** True when the running CLI was found inside a managed install. */
  fromManaged: boolean
  /** The install root to target. */
  installRoot: string
  /** The bin directory recorded by the managed install, when known. */
  binDir?: string
  /** The bin mechanism recorded by the managed install, when known. */
  binMechanism?: BinMechanism
}

function parseBinMechanism(value: unknown): BinMechanism | undefined {
  return value === 'symlink' || value === 'launcher' ? value : undefined
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * Parse the subset of `install.json` an update needs from a known install root.
 * Returns null when the file is absent or unparseable.
 */
function readRecordedInstall(installRoot: string): RecordedInstall | null {
  const metadataPath = path.join(installRoot, 'install.json')
  let raw: string

  try {
    raw = fs.readFileSync(metadataPath, 'utf8')
  } catch {
    return null
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }

  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>

  return {
    installRoot,
    binDir: optionalString(record.binDir),
    binPath: optionalString(record.binPath),
    binMechanism: parseBinMechanism(record.binMechanism),
  }
}

/**
 * Walk up from `fromPath` to the install root that owns it.
 *
 * An ancestor qualifies when it holds an `install.json` and the running module
 * sits under that ancestor's `pkg` directory. Returns the parsed record, or null
 * when no such ancestor exists.
 */
function findManagedInstall(fromPath: string): RecordedInstall | null {
  let dir = path.dirname(path.resolve(fromPath))

  while (true) {
    const pkgDir = path.join(dir, 'pkg')
    const resolvedFrom = path.resolve(fromPath)
    const underPkg =
      resolvedFrom === pkgDir || resolvedFrom.startsWith(pkgDir + path.sep)

    if (underPkg && fs.existsSync(path.join(dir, 'install.json'))) {
      const record = readRecordedInstall(dir)

      if (record) return record
    }

    const parent = path.dirname(dir)

    if (parent === dir) return null
    dir = parent
  }
}

/**
 * Resolve where an update should install.
 *
 * `runningModulePath` defaults to this module's own location (the bundled
 * `dist/cli.mjs` inlines it at install time). `defaultInstallRoot` is the root to
 * fall back to when the running CLI is not inside a managed install. Injectable
 * for tests.
 */
function resolveInstallLocation(options: {
  defaultInstallRoot: string
  runningModulePath?: string
}): ResolvedInstallLocation {
  const runningModulePath =
    options.runningModulePath ?? fileURLToPath(import.meta.url)

  const managed = findManagedInstall(runningModulePath)

  if (managed) {
    return {
      fromManaged: true,
      installRoot: managed.installRoot,
      binDir: managed.binDir,
      binMechanism: managed.binMechanism,
    }
  }

  return {
    fromManaged: false,
    installRoot: options.defaultInstallRoot,
  }
}

export {
  findManagedInstall,
  readRecordedInstall,
  type RecordedInstall,
  resolveInstallLocation,
  type ResolvedInstallLocation,
}
