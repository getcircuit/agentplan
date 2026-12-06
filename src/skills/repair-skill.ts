import { UserFacingError } from '../user-facing-error.ts'
import fs from 'node:fs'
import path from 'node:path'

import { isSafeRuntimeName } from '../artifacts/ledger.ts'
import { parentRealpathWithinRoot } from '../artifacts/materialize.ts'
import { applySkillOutputs } from '../apply.ts'
import { buildSurfaceInputs } from '../generate-workspace.ts'
import { computeResolvedSkills, generateSkills } from './generate-skills.ts'
import { runtimeDirectoryName } from './skill-helpers.ts'
import { newerLockRefusal, readLock } from '../lock.ts'
import { siblingGeneratedPath } from '../paths.ts'

/** Backs up one preserved runtime entry, then regenerates skills from their sources. */
export function repairSkill({
  configPath,
  name,
  dryRun = false,
}: {
  configPath: string
  name: string
  dryRun?: boolean
}): { backupPath: string | null; dryRun: boolean } {
  if (!isSafeRuntimeName(name)) {
    throw new UserFacingError('Specify one runtime skill name, without a path.')
  }
  const inputs = buildSurfaceInputs(path.resolve(configPath))

  if (!inputs) throw new UserFacingError(`Config not found: ${configPath}`)
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')
  const lock = readLock(lockPath)
  if (lock.status === 'newer-version') {
    throw new UserFacingError(
      `${newerLockRefusal(lockPath, lock.schemaVersion)} No files were moved.`,
    )
  }
  if (lock.status !== 'current') {
    throw new UserFacingError(
      'Run agentplan generate before repairing skills: the project ownership lock is missing or invalid. No files were moved.',
    )
  }
  const baseErrors = inputs.inherited.diagnostics.filter(
    (diagnostic) => diagnostic.severity === 'error',
  )
  if (baseErrors.length > 0) {
    throw new UserFacingError(
      `${baseErrors.map((diagnostic) => diagnostic.summary).join('\n')}\nNo files were moved.`,
    )
  }
  const options = inputs.skillOptions
  const skills = computeResolvedSkills(options)
  const skill = skills.find(
    (candidate) =>
      candidate.enabled && runtimeDirectoryName(candidate.name) === name,
  )

  if (!skill) {
    throw new UserFacingError(
      `No enabled skill named ${name}. Run agentplan skills list.`,
    )
  }

  const runtimePath = path.join(options.rootDir, '.agents/skills', name)
  const backupRoot = path.join(options.rootDir, '.agentplan/skill-backups')

  // Refuse even in-workspace directory aliases: repair must move only this runtime entry.
  for (const relative of [
    '.agents',
    '.agents/skills',
    '.agentplan',
    '.agentplan/skill-backups',
  ]) {
    const directory = path.join(options.rootDir, relative)
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false })

    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
      throw new UserFacingError(
        `Cannot repair through a non-directory or symlink: ${directory}`,
      )
    }
  }

  if (
    !parentRealpathWithinRoot(options.rootDir, runtimePath) ||
    !parentRealpathWithinRoot(options.rootDir, path.join(backupRoot, name))
  ) {
    throw new UserFacingError(
      'Skill runtime and backup directories must stay inside the project.',
    )
  }

  const sourcePath = fs.realpathSync(
    path.resolve(options.rootDir, skill.sourcePath),
  )

  const canonicalRuntimePath = path.join(
    fs.realpathSync(options.rootDir),
    '.agents/skills',
    name,
  )
  const relativeSource = path.relative(canonicalRuntimePath, sourcePath)

  if (
    relativeSource === '' ||
    (!relativeSource.startsWith(`..${path.sep}`) &&
      relativeSource !== '..' &&
      !path.isAbsolute(relativeSource))
  ) {
    throw new UserFacingError(
      `Cannot repair ${name}: its configured source is inside the runtime entry. Move the source outside .agents/skills first.`,
    )
  }

  // Resolve and validate every source before moving the user's runtime files.
  const planned = generateSkills(options)
  const preserved = planned.diagnostics.some(
    (diagnostic) =>
      diagnostic.code === 'skills-runtime-preserved' &&
      diagnostic.source === `.agents/skills/${name}`,
  )

  if (!preserved) {
    throw new UserFacingError(
      `${name} does not need repair. Run agentplan skills generate to refresh managed files.`,
    )
  }
  if (dryRun) return { backupPath: null, dryRun: true }

  fs.mkdirSync(backupRoot, { recursive: true })
  const backupDir = fs.mkdtempSync(path.join(backupRoot, `${name}-`))
  const backupPath = path.join(backupDir, name)

  fs.renameSync(runtimePath, backupPath)
  try {
    const result = generateSkills(options)

    applySkillOutputs(configPath, result)
    if (
      !fs.existsSync(path.join(runtimePath, 'SKILL.md')) ||
      generateSkills(options).diagnostics.some(
        (diagnostic) =>
          diagnostic.code === 'skills-runtime-preserved' &&
          diagnostic.source === `.agents/skills/${name}`,
      )
    ) {
      throw new Error('The regenerated skill is still preserved.')
    }
  } catch (error) {
    // Restore only an empty slot; a partial generation or concurrent writer is preserved too.
    if (!fs.lstatSync(runtimePath, { throwIfNoEntry: false })) {
      fs.renameSync(backupPath, runtimePath)
      fs.rmdirSync(backupDir)
      throw new UserFacingError(
        `Repair failed; the original runtime was restored at ${runtimePath}: ${String(error)}`,
      )
    }

    throw new UserFacingError(
      `Repair failed. Your original runtime is safe at ${backupPath}: ${String(error)}`,
    )
  }

  return { backupPath, dryRun: false }
}
