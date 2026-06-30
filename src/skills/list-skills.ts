import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parseJsonc } from '../validation.ts'
import { normalizedRelativePath, siblingGeneratedPath } from '../paths.ts'
import { MANAGED_MARKER, managedPackageHash } from '../managed-packages.ts'
import type { ManagedRuntimeMarker } from '../managed-packages.ts'
import { parseSkillFile, runtimeDirectoryName } from './skill-helpers.ts'
import {
  generatedProxyShapeMatches,
  generatedProxySkillFile,
} from './runtime-skill-state.ts'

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
  /** The authoritative sourceOwner-derived namespace, the same `source` is minted from. */
  namespace?: string
  source?: string
  sourcePath?: string
}

type UserSkillsFile = {
  extends?: string | string[]
}

/**
 * Classifies a skill-plan problem so consumers project from the code, not the
 * prose. `external-staleness` is the "<config> changed after <lock>" case: an
 * out-of-band edit the user (or a CLI) made outside the dashboard, resolved by
 * a one-click resync. `error` is every hard sync error (missing/stale runtime
 * entries, leftover managed entries) that has no shortcut beyond regenerating.
 */
type SkillProblemCode = 'external-staleness' | 'error'

/** A skill-plan problem: a stable code for classification, plus the prose shown to the user. */
type SkillProblem = {
  code: SkillProblemCode
  message: string
}

/** Skill inventory with counts, sync status, and per-skill details. */
type ListSkillsResult = {
  disabled: number
  enabled: number
  globalSkills: string[]
  problems: SkillProblem[]
  skills: LockSkill[]
  status: 'out-of-sync' | 'synced'
  total: number
  unmanagedRuntimeSkills: string[]
}

function isManagedRuntimeEntry(entryPath: string): boolean {
  return fs.existsSync(path.join(entryPath, MANAGED_MARKER))
}

function expectedGeneratedProxySkillFile({
  repoRoot,
  skill,
}: {
  repoRoot: string
  skill: LockSkill
}): string | null {
  if (
    skill.materialization !== 'proxied' ||
    typeof skill.name !== 'string' ||
    typeof skill.source !== 'string' ||
    typeof skill.sourcePath !== 'string'
  ) {
    return null
  }

  const sourceSkillPath = path.join(repoRoot, skill.sourcePath, 'SKILL.md')

  if (!fs.existsSync(sourceSkillPath)) {
    return null
  }

  const parsed = parseSkillFile(fs.readFileSync(sourceSkillPath, 'utf8'))

  if (typeof parsed.description !== 'string') {
    return null
  }

  return generatedProxySkillFile({
    description: parsed.description,
    name: skill.name,
    namespace: skill.source.split(':')[0] || '',
    sourcePath: normalizedRelativePath(skill.sourcePath),
  })
}

function exactGeneratedProxyExists({
  entryPath,
  repoRoot,
  skill,
}: {
  entryPath: string
  repoRoot: string
  skill: LockSkill
}): boolean {
  const skillPath = path.join(entryPath, 'SKILL.md')

  if (!fs.existsSync(skillPath)) {
    return false
  }

  const expectedSkillFile = expectedGeneratedProxySkillFile({ repoRoot, skill })

  return (
    typeof expectedSkillFile === 'string' &&
    fs.readFileSync(skillPath, 'utf8') === expectedSkillFile
  )
}

function generatedProxyShapeMatchesAny({
  entryPath,
  skills,
}: {
  entryPath: string
  skills: LockSkill[]
}): boolean {
  const skillPath = path.join(entryPath, 'SKILL.md')

  if (!fs.existsSync(skillPath)) {
    return false
  }

  const content = fs.readFileSync(skillPath, 'utf8')

  return skills.some((skill) => {
    if (typeof skill.name !== 'string' || typeof skill.source !== 'string') {
      return false
    }

    return generatedProxyShapeMatches({
      content,
      expectedName: skill.name,
      expectedNamespace: skill.source.split(':')[0] || '',
    })
  })
}

function symlinkPointsTo(entryPath: string, expectedTarget: string): boolean {
  try {
    if (!fs.lstatSync(entryPath).isSymbolicLink()) {
      return false
    }

    return (
      path.resolve(path.dirname(entryPath), fs.readlinkSync(entryPath)) ===
      expectedTarget
    )
  } catch {
    return false
  }
}

function legacyMarkerIsHealthy(
  entryPath: string,
  packagePath: string,
): boolean {
  // TODO(agentplan): remove after old `.agentplan-owned` runtime packages have
  // aged out; list/status accepts them only to keep rollout seamless.
  if (!isManagedRuntimeEntry(entryPath) || !fs.existsSync(packagePath)) {
    return false
  }

  try {
    const marker = JSON.parse(
      fs.readFileSync(path.join(entryPath, MANAGED_MARKER), 'utf8'),
    ) as ManagedRuntimeMarker

    return (
      marker.schemaVersion === 1 &&
      marker.packageSha256 === managedPackageHash(packagePath)
    )
  } catch {
    return false
  }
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
  if (
    skill.materialization === 'linked' &&
    typeof skill.sourcePath === 'string'
  ) {
    const sourcePath = path.join(repoRoot, skill.sourcePath)

    return (
      symlinkPointsTo(entryPath, sourcePath) ||
      legacyMarkerIsHealthy(entryPath, sourcePath)
    )
  }

  return (
    exactGeneratedProxyExists({ entryPath, repoRoot, skill }) ||
    legacyMarkerIsHealthy(entryPath, entryPath)
  )
}

function readLockFile(lockFile: string): { skills?: LockSkill[] } | null {
  if (!fs.existsSync(lockFile)) {
    return null
  }

  try {
    return JSON.parse(fs.readFileSync(lockFile, 'utf8')) as {
      skills?: LockSkill[]
    }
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
function syncProblems(configPath: string, skills: LockSkill[]): SkillProblem[] {
  const problems: SkillProblem[] = []
  const expectedRuntimeNames = new Set<string>()
  const lockSourceTargets = new Set<string>()
  const repoRoot = path.dirname(path.resolve(configPath))
  const lockFile = siblingGeneratedPath(configPath, 'lock.json')
  const runtimeDir = path.join(repoRoot, '.agents/skills')

  for (const dependencyPath of configDependencyPaths(configPath)) {
    if (
      fs.existsSync(dependencyPath) &&
      fs.statSync(dependencyPath).mtimeMs > fs.statSync(lockFile).mtimeMs
    ) {
      problems.push({
        code: 'external-staleness',
        message: `${configDependencyLabel({ configPath, dependencyPath })} changed after ${path.basename(lockFile)}`,
      })
    }
  }

  for (const skill of skills) {
    const runtime = runtimeDirectoryName(String(skill.name))

    if (skill.enabled) expectedRuntimeNames.add(runtime)

    const runtimeLink = `.agents/skills/${runtime}`
    const runtimeLinkPath = path.join(runtimeDir, runtime)

    if (typeof skill.sourcePath === 'string') {
      lockSourceTargets.add(path.join(repoRoot, skill.sourcePath))
    }

    if (skill.enabled) {
      if (
        !runtimeEntryIsHealthy({ entryPath: runtimeLinkPath, repoRoot, skill })
      ) {
        problems.push({
          code: 'error',
          message: `missing or stale runtime skill: ${runtimeLink}`,
        })
        continue
      }
    } else if (
      fs.existsSync(runtimeLinkPath) &&
      (isManagedRuntimeEntry(runtimeLinkPath) ||
        exactGeneratedProxyExists({
          entryPath: runtimeLinkPath,
          repoRoot,
          skill,
        }) ||
        (typeof skill.sourcePath === 'string' &&
          symlinkPointsTo(
            runtimeLinkPath,
            path.join(repoRoot, skill.sourcePath),
          )))
    ) {
      problems.push({
        code: 'error',
        message: `disabled skill still has managed runtime entry: ${runtimeLink}`,
      })
    }
  }

  if (fs.existsSync(runtimeDir)) {
    for (const entryName of fs.readdirSync(runtimeDir)) {
      const entryPath = path.join(runtimeDir, entryName)
      const symlinkTarget = (() => {
        try {
          if (!fs.lstatSync(entryPath).isSymbolicLink()) return null
          return path.resolve(
            path.dirname(entryPath),
            fs.readlinkSync(entryPath),
          )
        } catch {
          return null
        }
      })()

      if (
        (isManagedRuntimeEntry(entryPath) ||
          generatedProxyShapeMatchesAny({ entryPath, skills }) ||
          (symlinkTarget && lockSourceTargets.has(symlinkTarget))) &&
        !expectedRuntimeNames.has(entryName)
      ) {
        problems.push({
          code: 'error',
          message: `stale managed runtime skill: .agents/skills/${entryName}`,
        })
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

function readUnmanagedRuntimeSkills(
  configPath: string,
  skills: LockSkill[],
): string[] {
  const repoRoot = path.dirname(path.resolve(configPath))
  const runtimeDir = path.join(repoRoot, '.agents/skills')
  const expectedRuntimeNames = new Set(
    skills
      .filter((skill) => skill.enabled)
      .map((skill) => runtimeDirectoryName(String(skill.name))),
  )

  const lockSourceTargets = new Set(
    skills
      .map((skill) =>
        typeof skill.sourcePath === 'string'
          ? path.join(repoRoot, skill.sourcePath)
          : null,
      )
      .filter((sourcePath): sourcePath is string => Boolean(sourcePath)),
  )

  if (!fs.existsSync(runtimeDir)) {
    return []
  }

  return fs
    .readdirSync(runtimeDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .filter((entry) => {
      if (expectedRuntimeNames.has(entry.name)) return false

      const entryPath = path.join(runtimeDir, entry.name)

      if (
        isManagedRuntimeEntry(entryPath) ||
        generatedProxyShapeMatchesAny({ entryPath, skills })
      ) {
        return false
      }

      try {
        if (!fs.lstatSync(entryPath).isSymbolicLink()) return true
        const target = path.resolve(
          path.dirname(entryPath),
          fs.readlinkSync(entryPath),
        )

        return !lockSourceTargets.has(target)
      } catch {
        return true
      }
    })
    .map((entry) => entry.name)
    .sort()
}

/** Returns the read-only skill inventory. */
function listSkills({
  configPath,
  filter,
  lock: preloadedLock,
}: ListSkillsOptions): ListSkillsResult | null {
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
    unmanagedRuntimeSkills: readUnmanagedRuntimeSkills(configPath, allSkills),
  }

  return result
}

export {
  listSkills,
  type ListSkillsResult,
  type SkillProblem,
  type SkillProblemCode,
}
