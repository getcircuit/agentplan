import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parseJsonc } from '../jsonc.ts'
import { normalizedRelativePath, siblingGeneratedPath } from '../paths.ts'
import { MANAGED_MARKER, type ManagedRuntimeMarker, managedPackageHash } from '../managed-packages.ts'

type ListSkillsOptions = {
  configPath: string
  filter?: 'disabled' | 'enabled'
  lock?: { skills?: LockSkill[] } | null
}

type LockSkill = {
  enabled?: boolean
  matchedBy?: string
  materialization?: string
  name?: string
  source?: string
  sourcePath?: string
}


type UserSkillsFile = {
  extends?: string | string[]
}

/** Skill inventory with counts, sync status, and per-skill details. */
type ListSkillsResult = {
  disabled: number
  enabled: number
  globalSkills: string[]
  problems: string[]
  skills: LockSkill[]
  status: 'out-of-sync' | 'synced'
  total: number
  unmanagedRuntimeSkills: string[]
}

function isManagedRuntimeEntry(entryPath: string): boolean {
  return fs.existsSync(path.join(entryPath, MANAGED_MARKER))
}

/** Runtime directory names match public lock names. */
function runtimeName(skill: LockSkill): string {
  return String(skill.name)
}

/** Returns true when an enabled runtime entry has the expected shape. */
function runtimeEntryIsHealthy({
  entryPath,
  repoRoot,
  skill,
}: {
  entryPath: string
  repoRoot: string
  skill: LockSkill
}): boolean {
  const skillPath = path.join(entryPath, 'SKILL.md')
  if (!isManagedRuntimeEntry(entryPath) || !fs.existsSync(skillPath)) {
    return false
  }

  let marker: ManagedRuntimeMarker
  try {
    marker = JSON.parse(
      fs.readFileSync(
        path.join(entryPath, MANAGED_MARKER),
        'utf8',
      ),
    ) as ManagedRuntimeMarker
  } catch {
    return false
  }
  const packagePath =
    skill.materialization === 'linked' && typeof skill.sourcePath === 'string'
      ? path.join(repoRoot, skill.sourcePath)
      : entryPath

  if (!fs.existsSync(packagePath)) {
    return false
  }

  return (
    marker.schemaVersion === 1 &&
    marker.packageSha256 === managedPackageHash(packagePath)
  )
}

function readLockFile(lockFile: string): { skills?: LockSkill[] } | null {
  if (!fs.existsSync(lockFile)) {
    return null
  }

  try {
    return JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { skills?: LockSkill[] }
  } catch {
    return null
  }
}

function readJsoncFile<T>(filePath: string): T | null {
  try {
    return parseJsonc<T>(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

/** Resolves the user config and its extends chain to detect lock drift from newer dependencies. */
function configDependencyPaths(configPath: string): string[] {
  const userConfigFile = path.resolve(configPath)
  const repoRoot = path.dirname(userConfigFile)
  const userConfig = readJsoncFile<UserSkillsFile>(userConfigFile)
  const extendsPaths = userConfig?.extends
    ? Array.isArray(userConfig.extends)
      ? userConfig.extends
      : [userConfig.extends]
    : []

  return [
    userConfigFile,
    ...extendsPaths
      .filter(
        (extendsPath): extendsPath is string => typeof extendsPath === 'string',
      )
      .map((extendsPath) => path.resolve(repoRoot, extendsPath)),
  ]
}

function configDependencyLabel({
  configPath,
  dependencyPath,
}: {
  configPath: string
  dependencyPath: string
}): string {
  const repoRoot = path.dirname(path.resolve(configPath))
  const relativePath = normalizedRelativePath(
    path.relative(repoRoot, dependencyPath),
  )

  if (!relativePath.startsWith('..')) {
    return relativePath
  }

  return path.basename(dependencyPath)
}

/** Returns generated-state drift that skill listing should show without mutating state. */
function syncProblems(configPath: string, skills: LockSkill[]): string[] {
  const problems: string[] = []
  const expectedRuntimeNames = new Set<string>()
  const repoRoot = path.dirname(path.resolve(configPath))
  const lockFile = siblingGeneratedPath(configPath, 'lock.json')
  const runtimeDir = path.join(repoRoot, '.agents/skills')
  for (const dependencyPath of configDependencyPaths(configPath)) {
    if (
      fs.existsSync(dependencyPath) &&
      fs.statSync(dependencyPath).mtimeMs > fs.statSync(lockFile).mtimeMs
    ) {
      problems.push(
        `${configDependencyLabel({ configPath, dependencyPath })} changed after ${path.basename(lockFile)}`,
      )
    }
  }

  for (const skill of skills) {
    const runtime = runtimeName(skill)
    if (skill.enabled) expectedRuntimeNames.add(runtime)

    const runtimeLink = `.agents/skills/${runtime}`
    const runtimeLinkPath = path.join(runtimeDir, runtime)

    if (skill.enabled) {
      if (
        !runtimeEntryIsHealthy({ entryPath: runtimeLinkPath, repoRoot, skill })
      ) {
        problems.push(`missing or stale runtime skill: ${runtimeLink}`)
        continue
      }
    } else if (
      fs.existsSync(runtimeLinkPath) &&
      isManagedRuntimeEntry(runtimeLinkPath)
    ) {
      problems.push(
        `disabled skill still has managed runtime entry: ${runtimeLink}`,
      )
    }
  }

  if (fs.existsSync(runtimeDir)) {
    for (const entryName of fs.readdirSync(runtimeDir)) {
      const entryPath = path.join(runtimeDir, entryName)
      if (
        isManagedRuntimeEntry(entryPath) &&
        !expectedRuntimeNames.has(entryName)
      ) {
        problems.push(
          `stale managed runtime skill: .agents/skills/${entryName}`,
        )
      }
    }
  }

  return problems
}

function readGlobalSkills(): string[] {
  const globalSkillsDir = path.join(os.homedir(), '.agents/skills')
  if (!fs.existsSync(globalSkillsDir)) {
    return []
  }

  return fs
    .readdirSync(globalSkillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort()
}

function readUnmanagedRuntimeSkills(configPath: string): string[] {
  const repoRoot = path.dirname(path.resolve(configPath))
  const runtimeDir = path.join(repoRoot, '.agents/skills')
  if (!fs.existsSync(runtimeDir)) {
    return []
  }

  return fs
    .readdirSync(runtimeDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .filter((entry) => !isManagedRuntimeEntry(path.join(runtimeDir, entry.name)))
    .map((entry) => entry.name)
    .sort()
}

/** Returns the read-only skill inventory. */
function listSkills({ configPath, filter, lock: preloadedLock }: ListSkillsOptions): ListSkillsResult | null {
  const lockFile = siblingGeneratedPath(configPath, 'lock.json')

  if (preloadedLock === null) {
    return null
  }

  const lock = preloadedLock ?? readLockFile(lockFile)
  if (!lock) {
    return null
  }

  let skills = lock.skills || []
  const allSkills = skills
  if (filter === 'enabled') skills = skills.filter((skill) => skill.enabled)
  if (filter === 'disabled') skills = skills.filter((skill) => !skill.enabled)

  const problems = syncProblems(configPath, allSkills)
  const enabled = skills.filter((skill) => skill.enabled).length
  const disabled = skills.filter((skill) => !skill.enabled).length
  const result: ListSkillsResult = {
    disabled,
    enabled,
    globalSkills: readGlobalSkills(),
    problems,
    skills,
    status: problems.length === 0 ? 'synced' : 'out-of-sync',
    total: skills.length,
    unmanagedRuntimeSkills: readUnmanagedRuntimeSkills(configPath),
  }

  return result
}

export { listSkills, type ListSkillsResult }
