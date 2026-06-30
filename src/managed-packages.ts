import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'

import { normalizedRelativePath } from './paths.ts'

/** Marker file name written inside managed runtime skill directories. */
const MANAGED_MARKER = '.agentplan-owned'

/** Lists non-marker files inside a managed package directory, sorted for deterministic hashing. */
function managedPackageFiles(directory: string): string[] {
  const files: string[] = []

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === MANAGED_MARKER) {
      continue
    }

    const entryPath = path.join(directory, entry.name)

    if (entry.isDirectory()) {
      files.push(...managedPackageFiles(entryPath))
      continue
    }

    if (entry.isFile()) {
      files.push(entryPath)
    }
  }

  return files.sort((left, right) => left.localeCompare(right))
}

/** Content-addressed hash of a managed skill package directory. */
function managedPackageHash(packageDir: string): string {
  const hash = crypto.createHash('sha256')

  for (const filePath of managedPackageFiles(packageDir)) {
    const relativePath = normalizedRelativePath(
      path.relative(packageDir, filePath),
    )

    hash.update(relativePath)
    hash.update('\0')
    hash.update(fs.readFileSync(filePath))
    hash.update('\0')
  }

  return hash.digest('hex')
}

/** Shape of the JSON marker written inside managed runtime skill directories. */
type ManagedRuntimeMarker = {
  schemaVersion?: unknown
  packageSha256?: unknown
}

export { MANAGED_MARKER, type ManagedRuntimeMarker, managedPackageHash }
