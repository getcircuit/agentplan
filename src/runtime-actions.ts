import fs from 'node:fs'
import path from 'node:path'

import { MANAGED_MARKER } from './managed-packages.ts'

/** A filesystem operation the CLI executes to materialize the skill runtime surface. */
type RuntimeAction =
  | { type: 'ensure-root'; path: string }
  | {
      type: 'remove'
      path: string
      expectedProxyName?: string
      expectedProxyNamespace?: string
      expectedProxySourcePath?: string
      expectedSkillFile?: string
      expectedSymlinkTarget?: string
    }
  | { type: 'link'; runtimeDir: string; sourceDir: string }
  | { type: 'proxy'; runtimeDir: string; skillFile: string }

function removeIfLegacyManagedPackage(runtimePath: string): boolean {
  // TODO(agentplan): remove after old `.agentplan-owned` skill runtimes have
  // aged out. Normal `agentplan skills generate` runs migrate them silently.
  try {
    if (fs.lstatSync(runtimePath).isSymbolicLink()) {
      return false
    }
  } catch {
    return false
  }

  if (!fs.existsSync(path.join(runtimePath, MANAGED_MARKER))) {
    return false
  }

  fs.rmSync(runtimePath, { force: true, recursive: true })
  return true
}

function symlinkPointsTo({
  expectedTarget,
  runtimePath,
}: {
  expectedTarget: string
  runtimePath: string
}): boolean {
  try {
    const stats = fs.lstatSync(runtimePath)
    if (!stats.isSymbolicLink()) {
      return false
    }

    const target = fs.readlinkSync(runtimePath)
    return path.resolve(path.dirname(runtimePath), target) === expectedTarget
  } catch {
    return false
  }
}

function removeIfExpectedSymlink({
  expectedTarget,
  runtimePath,
}: {
  expectedTarget: string
  runtimePath: string
}): boolean {
  try {
    const stats = fs.lstatSync(runtimePath)
    if (!stats.isSymbolicLink()) {
      return false
    }

    const target = fs.readlinkSync(runtimePath)
    const resolvedTarget = path.resolve(path.dirname(runtimePath), target)
    if (resolvedTarget !== expectedTarget) {
      return false
    }

    fs.unlinkSync(runtimePath)
    return true
  } catch {
    return false
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function removeIfGeneratedProxy({
  expectedProxyName,
  expectedProxyNamespace,
  expectedProxySourcePath,
  expectedSkillFile,
  runtimePath,
}: {
  expectedProxyName?: string
  expectedProxyNamespace?: string
  expectedProxySourcePath?: string
  expectedSkillFile?: string
  runtimePath: string
}): boolean {
  const skillFile = path.join(runtimePath, 'SKILL.md')
  if (!fs.existsSync(skillFile)) {
    return false
  }

  try {
    const entries = fs.readdirSync(runtimePath)
    if (entries.length !== 1 || entries[0] !== 'SKILL.md') {
      return false
    }
  } catch {
    return false
  }

  const content = fs.readFileSync(skillFile, 'utf8')
  if (expectedSkillFile && content === expectedSkillFile) {
    fs.rmSync(runtimePath, { force: true, recursive: true })
    return true
  }

  if (
    !expectedProxyName ||
    !expectedProxyNamespace ||
    !expectedProxySourcePath
  ) {
    return false
  }

  const generatedProxyPattern = new RegExp(
    '^---\\nname: (.+)\\ndescription: (.+)\\n---\\n\\n' +
      'Scoped skill\\. Read `' +
      escapeRegExp(expectedProxySourcePath) +
      '/SKILL\\.md` and continue from there\\.$',
  )
  const generatedProxyMatch = content.match(generatedProxyPattern)
  const descriptionPrefix = JSON.stringify(
    `Applicable when working in \`${expectedProxyNamespace}\`.`,
  ).slice(0, -1)

  if (
    !generatedProxyMatch ||
    generatedProxyMatch[1] !== JSON.stringify(expectedProxyName) ||
    !generatedProxyMatch[2].startsWith(descriptionPrefix) ||
    !generatedProxyMatch[2].endsWith('"')
  ) {
    return false
  }

  fs.rmSync(runtimePath, { force: true, recursive: true })
  return true
}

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
      if (removeIfLegacyManagedPackage(action.path)) {
        continue
      }
      if (
        action.expectedSymlinkTarget &&
        removeIfExpectedSymlink({
          expectedTarget: action.expectedSymlinkTarget,
          runtimePath: action.path,
        })
      ) {
        continue
      }
      if (
        removeIfGeneratedProxy({
          expectedProxyName: action.expectedProxyName,
          expectedProxyNamespace: action.expectedProxyNamespace,
          expectedProxySourcePath: action.expectedProxySourcePath,
          expectedSkillFile: action.expectedSkillFile,
          runtimePath: action.path,
        })
      ) {
        continue
      }
      continue
    }

    if (action.type === 'link') {
      if (removeIfLegacyManagedPackage(action.runtimeDir)) {
        // Recreate below using the new directory-symlink runtime shape.
      }

      if (
        symlinkPointsTo({
          expectedTarget: action.sourceDir,
          runtimePath: action.runtimeDir,
        })
      ) {
        continue
      }

      if (fs.existsSync(action.runtimeDir)) {
        continue
      }

      fs.mkdirSync(path.dirname(action.runtimeDir), { recursive: true })
      fs.symlinkSync(
        path.relative(path.dirname(action.runtimeDir), action.sourceDir),
        action.runtimeDir,
        'dir',
      )
      continue
    }

    if (action.type === 'proxy') {
      if (removeIfLegacyManagedPackage(action.runtimeDir)) {
        // Recreate below without package-local ownership markers.
      }
      if (
        removeIfGeneratedProxy({
          expectedSkillFile: action.skillFile,
          runtimePath: action.runtimeDir,
        })
      ) {
        // Recreate below so generated proxy content stays fresh.
      }
      if (fs.existsSync(action.runtimeDir)) {
        continue
      }
      fs.mkdirSync(action.runtimeDir, { recursive: true })
      fs.writeFileSync(
        path.join(action.runtimeDir, 'SKILL.md'),
        action.skillFile,
      )
      continue
    }

    const _exhaustive: never = action
    throw new Error(
      `Unknown runtime action type: ${(_exhaustive as RuntimeAction).type}`,
    )
  }
}

export { executeRuntimeActions, type RuntimeAction }
