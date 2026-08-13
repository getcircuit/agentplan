import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'

import { normalizedRelativePath } from './paths.ts'

/** Marker file name written inside managed runtime skill directories. */
const MANAGED_MARKER = '.agentplan-owned'

type ManagedPackageFile = {
  relativePath: string
  content: Buffer
  /** Source executable state; read/write permissions are intentionally not copied. */
  executable: boolean
}

/**
 * Reads a complete package tree without dereferencing links. Runtime packages
 * are self-contained snapshots, so accepting a source symlink would make the
 * marker prove different bytes from the path the agent later reads.
 */
function readManagedPackage(directory: string): ManagedPackageFile[] {
  if (!fs.lstatSync(directory).isDirectory()) {
    throw new Error(`Skill package ${directory} is not a directory`)
  }

  const files: ManagedPackageFile[] = []

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === MANAGED_MARKER) {
      continue
    }

    const entryPath = path.join(directory, entry.name)

    if (entry.isDirectory()) {
      for (const nested of readManagedPackage(entryPath)) {
        files.push({
          relativePath: normalizedRelativePath(
            path.join(entry.name, nested.relativePath),
          ),
          content: nested.content,
          executable: nested.executable,
        })
      }
      continue
    }

    if (entry.isFile()) {
      files.push({
        relativePath: entry.name,
        content: fs.readFileSync(entryPath),
        executable: (fs.lstatSync(entryPath).mode & 0o111) !== 0,
      })
      continue
    }

    throw new Error(
      `Skill package ${directory} contains unsupported source entry ${entryPath}; symlinks and special files are not supported`,
    )
  }

  return files.sort((left, right) =>
    left.relativePath.localeCompare(right.relativePath),
  )
}

/** Content-addressed hash of a package tree snapshot. */
function managedPackageFilesHash(files: ManagedPackageFile[]): string {
  const hash = crypto.createHash('sha256')

  for (const file of files) {
    hash.update(file.relativePath)
    hash.update('\0')
    hash.update(file.content)
    hash.update('\0')
  }

  return hash.digest('hex')
}

/** Content-addressed hash of a managed skill package directory. */
function managedPackageHash(packageDir: string): string {
  return managedPackageFilesHash(readManagedPackage(packageDir))
}

/** Returns the marker hash when an intact runtime package proves Agentplan ownership. */
function markerOwnedPackageHash(packageDir: string): string | null {
  try {
    if (!fs.lstatSync(packageDir).isDirectory()) return null

    const marker = JSON.parse(
      fs.readFileSync(path.join(packageDir, MANAGED_MARKER), 'utf8'),
    ) as ManagedRuntimeMarker

    if (
      marker.schemaVersion !== 1 ||
      typeof marker.packageSha256 !== 'string' ||
      marker.packageSha256 !== managedPackageHash(packageDir)
    ) {
      return null
    }

    return marker.packageSha256
  } catch {
    return null
  }
}

/**
 * Checks whether a materialized package carries the expected executable bits.
 * Package ownership remains content-addressed for compatibility with existing
 * markers, so callers use this alongside the package hash before deciding a
 * byte-identical package is unchanged.
 */
function managedPackageExecutableStateMatches(
  packageDir: string,
  expectedFiles: ManagedPackageFile[],
): boolean {
  try {
    return expectedFiles.every((file) => {
      const stats = fs.lstatSync(path.join(packageDir, file.relativePath))
      const expectedExecutableBits = file.executable ? 0o111 : 0

      return stats.isFile() && (stats.mode & 0o111) === expectedExecutableBits
    })
  } catch {
    return false
  }
}

/**
 * Returns the source package hash for the marker-era shape that linked only
 * `SKILL.md` into the runtime. It is deliberately narrow: accepting any other
 * symlink would let an unowned runtime directory inherit source ownership.
 */
function legacyLinkedPackageHash(
  packageDir: string,
  sourceDir: string,
): string | null {
  try {
    if (!fs.lstatSync(packageDir).isDirectory()) return null

    const entries = fs.readdirSync(packageDir).sort()
    if (
      entries.length !== 2 ||
      entries[0] !== MANAGED_MARKER ||
      entries[1] !== 'SKILL.md'
    ) {
      return null
    }

    const marker = JSON.parse(
      fs.readFileSync(path.join(packageDir, MANAGED_MARKER), 'utf8'),
    ) as ManagedRuntimeMarker
    const skillPath = path.join(packageDir, 'SKILL.md')
    const sourceHash = managedPackageHash(sourceDir)

    if (
      marker.schemaVersion !== 1 ||
      marker.packageSha256 !== sourceHash ||
      !fs.lstatSync(skillPath).isSymbolicLink()
    ) {
      return null
    }

    return path.resolve(packageDir, fs.readlinkSync(skillPath)) ===
      path.join(sourceDir, 'SKILL.md')
      ? sourceHash
      : null
  } catch {
    return null
  }
}

/** Shape of the JSON marker written inside managed runtime skill directories. */
type ManagedRuntimeMarker = {
  schemaVersion?: unknown
  packageSha256?: unknown
}

export {
  MANAGED_MARKER,
  type ManagedPackageFile,
  type ManagedRuntimeMarker,
  managedPackageFilesHash,
  managedPackageExecutableStateMatches,
  managedPackageHash,
  markerOwnedPackageHash,
  legacyLinkedPackageHash,
  readManagedPackage,
}
