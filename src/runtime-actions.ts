import fs from 'node:fs'
import path from 'node:path'

import { MANAGED_MARKER, managedPackageHash } from './managed-packages.ts'

/** A filesystem operation the CLI executes to materialize the skill runtime surface. */
type RuntimeAction =
  | { type: 'ensure-root'; path: string }
  | { type: 'remove'; path: string }
  | { type: 'link'; runtimeDir: string; sourceDir: string }
  | { type: 'proxy'; runtimeDir: string; skillFile: string }

/**
 * Executes runtime actions returned by the skill generator. Each action
 * is a filesystem operation that materializes or removes a managed skill
 * package in the `.agents/skills/` runtime surface.
 */
function executeRuntimeActions(actions: RuntimeAction[]): void {
  for (const action of actions) {
    if (action.type === 'ensure-root') {
      fs.mkdirSync(action.path, { recursive: true })
      continue
    }

    if (action.type === 'remove') {
      if (fs.existsSync(path.join(action.path, MANAGED_MARKER))) {
        fs.rmSync(action.path, { force: true, recursive: true })
      }
      continue
    }

    if (action.type === 'link') {
      if (fs.existsSync(path.join(action.runtimeDir, MANAGED_MARKER))) {
        fs.rmSync(action.runtimeDir, { force: true, recursive: true })
      }
      if (fs.existsSync(action.runtimeDir)) {
        continue
      }
      fs.mkdirSync(action.runtimeDir, { recursive: true })
      for (const entry of fs.readdirSync(action.sourceDir, { withFileTypes: true })) {
        const sourcePath = path.join(action.sourceDir, entry.name)
        const targetPath = path.join(action.runtimeDir, entry.name)
        const symlinkType = entry.isDirectory() ? 'dir' : 'file'
        fs.symlinkSync(path.relative(action.runtimeDir, sourcePath), targetPath, symlinkType)
      }
      const marker = {
        schemaVersion: 1,
        packageSha256: managedPackageHash(action.sourceDir),
      }
      fs.writeFileSync(
        path.join(action.runtimeDir, MANAGED_MARKER),
        `${JSON.stringify(marker, null, 2)}\n`,
      )
      continue
    }

    if (action.type === 'proxy') {
      if (fs.existsSync(path.join(action.runtimeDir, MANAGED_MARKER))) {
        fs.rmSync(action.runtimeDir, { force: true, recursive: true })
      }
      if (fs.existsSync(action.runtimeDir)) {
        continue
      }
      fs.mkdirSync(action.runtimeDir, { recursive: true })
      fs.writeFileSync(path.join(action.runtimeDir, 'SKILL.md'), action.skillFile)
      const marker = {
        schemaVersion: 1,
        packageSha256: managedPackageHash(action.runtimeDir),
      }
      fs.writeFileSync(
        path.join(action.runtimeDir, MANAGED_MARKER),
        `${JSON.stringify(marker, null, 2)}\n`,
      )
      continue
    }

    const _exhaustive: never = action
    throw new Error(`Unknown runtime action type: ${(_exhaustive as RuntimeAction).type}`)
  }
}

export {
  executeRuntimeActions,
  type RuntimeAction,
}
