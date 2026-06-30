import fs from 'node:fs'
import path from 'node:path'

import { packageRoot } from './paths.ts'

/**
 * Read agentplan's own version from its `package.json`.
 *
 * Throws when the package.json carries no version, because a CLI that cannot
 * name its own version cannot verify a self-install. {@link packageRoot} owns
 * locating the file across the dev and installed layouts.
 */
export function readPackageVersion(): string {
  const manifestPath = path.join(packageRoot(), 'package.json')
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    version?: unknown
  }

  if (typeof parsed.version !== 'string') {
    throw new Error('agentplan package.json carries no version')
  }

  return parsed.version
}
