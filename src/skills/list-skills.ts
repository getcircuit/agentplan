import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parseJsonc } from '../validation.ts'
import {
  normalizedRelativePath,
  resolveUserPath,
  siblingGeneratedPath,
} from '../paths.ts'
import {
  legacyLinkedPackageHash,
  MANAGED_MARKER,
  managedPackageHash,
  markerOwnedPackageHash,
} from '../managed-packages.ts'
import { parseSkillFile, runtimeDirectoryName } from './skill-helpers.ts'
import {
  generatedProxyShapeMatches,
  generatedProxySkillFile,
} from './runtime-skill-state.ts'
import { computeResolvedSkillsWorkspace } from '../generate-workspace.ts'
import {
  missingLedgerRuntimeSkillNames,
  readLockForDrift,
  staleLedgerRuntimeSkillNames,
} from './runtime-drift.ts'

type ListSkillsOptions = {
  configPath: string
  filter?: 'disabled' | 'enabled'
}

/**
 * The per-skill inventory shape the list surface renders. It is the recomputed
 * `SkillLockEntry` (name, namespace, source, materialization, enabled,
 * matchedBy, skillsets) derived from config + on-disk sources. The lock persists
 * no skills snapshot to read. Fields are optional because the shape must still
 * describe partially-resolvable runtime entries the health checks inspect.
 */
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
  nextStep?: string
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
    return (
      markerOwnedPackageHash(entryPath) !== null &&
      markerOwnedPackageHash(entryPath) === managedPackageHash(packagePath)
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
    skill.materialization === 'copied' &&
    typeof skill.sourcePath === 'string'
  ) {
    const sourcePath = path.join(repoRoot, skill.sourcePath)

    if (sourcePath === entryPath) {
      return fs.existsSync(path.join(entryPath, 'SKILL.md'))
    }

    return (
      legacyMarkerIsHealthy(entryPath, sourcePath) ||
      legacyLinkedPackageHash(entryPath, sourcePath) !== null ||
      // Pre-copy runtime links are accepted only until the next generate can
      // migrate them; a repointed link still fails this proof.
      symlinkPointsTo(entryPath, sourcePath)
    )
  }

  return (
    exactGeneratedProxyExists({ entryPath, repoRoot, skill }) ||
    legacyMarkerIsHealthy(entryPath, entryPath)
  )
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
      .map((extendsPath) => resolveUserPath(repoRoot, extendsPath)),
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
  // Runtime names the per-skill disabled branch already reported (a skill that
  // is in the recomputed inventory but disabled, whose managed runtime entry
  // lingers). The ledger-drift block below must not re-report these: it covers
  // only names the recompute no longer knows about (source gone).
  const disabledRuntimeNames = new Set<string>()
  const lockSourceTargets = new Set<string>()
  const repoRoot = path.dirname(path.resolve(configPath))
  const lockFile = siblingGeneratedPath(configPath, 'lock.json')
  const runtimeDir = path.join(repoRoot, '.agents/skills')

  // Compare the config + extends chain against the generated lock's mtime. The
  // lock is still written by `generate`; its timestamp is the "last materialized"
  // marker. When the lock is absent (a fresh clone, nothing generated yet) there
  // is no baseline to compare against, so the staleness check is skipped: the
  // "nothing generated" state is already conveyed by an empty inventory and by
  // any runtime checks below, not by a synthetic staleness error.
  if (fs.existsSync(lockFile)) {
    const lockMtime = fs.statSync(lockFile).mtimeMs

    for (const dependencyPath of configDependencyPaths(configPath)) {
      if (
        fs.existsSync(dependencyPath) &&
        fs.statSync(dependencyPath).mtimeMs > lockMtime
      ) {
        problems.push({
          code: 'external-staleness',
          message: `${configDependencyLabel({ configPath, dependencyPath })} changed after ${path.basename(lockFile)}`,
        })
      }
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
      disabledRuntimeNames.add(runtime)
      problems.push({
        code: 'error',
        message: `disabled skill still has managed runtime entry: ${runtimeLink}`,
      })
    }
  }

  // Ledger-first stale detection: a skill materialized then made undesired
  // (its source deleted/renamed or dropped from config) WITHOUT a regenerate
  // leaves a `skill:` ledger entry and an intact runtime artifact that recompute
  // no longer wants. This covers the linked case (a dangling managed symlink)
  // that the source-target/marker sweep below cannot, since recompute yields no
  // `sourcePath` to rebuild `lockSourceTargets` from and a bare symlink carries
  // no marker. These names suppress the readdir sweep so a proxied stale
  // artifact is never double-reported.
  const staleLedgerNames = new Set(
    staleLedgerRuntimeSkillNames({
      expectedRuntimeNames,
      lock: fs.existsSync(lockFile) ? readLockForDrift(lockFile) : {},
      rootDir: repoRoot,
    }),
  )

  // A disabled-but-materialized skill is still in the recomputed inventory, so
  // it is NOT in `expectedRuntimeNames` (only enabled names are) and its ledger
  // entry reads as stale here. The per-skill loop already reported it with the
  // more specific `disabled skill still has managed runtime entry` message, so
  // emit the ledger-drift `stale managed runtime skill` only for names the
  // recompute no longer knows about (its source is gone). Each runtime path
  // yields exactly one problem, and `list` agrees with `doctor`.
  for (const runtimeName of [...staleLedgerNames].sort()) {
    if (disabledRuntimeNames.has(runtimeName)) continue
    problems.push({
      code: 'error',
      message: `stale managed runtime skill: .agents/skills/${runtimeName}`,
    })
  }

  for (const runtimeName of missingLedgerRuntimeSkillNames({
    expectedRuntimeNames,
    lock: fs.existsSync(lockFile) ? readLockForDrift(lockFile) : {},
    rootDir: repoRoot,
  })) {
    problems.push({
      code: 'error',
      message: `managed runtime skill is missing its ledger entry: .agents/skills/${runtimeName}`,
    })
  }

  if (fs.existsSync(runtimeDir)) {
    for (const entryName of fs.readdirSync(runtimeDir)) {
      if (staleLedgerNames.has(entryName)) continue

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

/**
 * Returns the read-only skill inventory, recomputed purely from config +
 * on-disk sources through the shared discovery+policy pipeline. It reads no
 * `lock.skills` snapshot and performs no writes or runtime materialization.
 *
 * Returns null when there is nothing to list: the config file is absent, or it
 * is present but unresolvable — a shape-invalid config, or a valid-shape config
 * whose resolution fails on a bad preference or an unresolvable `file:` pin.
 * Both are surfaced by doctor's dedicated config validators, so `list` degrades
 * instead of re-reporting or crashing. A present, valid config that discovers
 * no skill sources returns a valid empty inventory (`total: 0`), not null: "no
 * skills discovered" is a real state distinct from "no config".
 */
function listSkills({
  configPath,
  filter,
}: ListSkillsOptions): ListSkillsResult | null {
  const computed = computeResolvedSkillsWorkspace({ configPath })

  // No config, or an unresolvable one (bad shape, bad preference, or an
  // unresolvable `file:` pin), both mean there is nothing to list. Those errors
  // are surfaced by doctor's dedicated config validators, so `list` degrades to
  // the empty path rather than crashing or re-reporting.
  if (computed.kind === 'no-config' || computed.kind === 'invalid-config') {
    return null
  }

  const allSkills: LockSkill[] = computed.skills

  let skills = allSkills

  if (filter === 'enabled') skills = skills.filter((skill) => skill.enabled)
  if (filter === 'disabled') skills = skills.filter((skill) => !skill.enabled)

  const preservedPaths = new Set(
    computed.runtimeDiagnostics.map((diagnostic) => diagnostic.source),
  )

  const problems: SkillProblem[] = [
    ...computed.runtimeDiagnostics.map((diagnostic): SkillProblem => {
      let nextStep: string | undefined
      if (diagnostic.fix?.kind === 'run') nextStep = diagnostic.fix.command
      if (diagnostic.fix?.kind === 'note') nextStep = diagnostic.fix.text
      return { code: 'error', message: diagnostic.summary, nextStep }
    }),
    ...syncProblems(configPath, allSkills).filter(
      (problem) =>
        ![...preservedPaths].some(
          (runtimePath) =>
            runtimePath &&
            problem.message ===
              `missing or stale runtime skill: ${runtimePath}`,
        ),
    ),
  ]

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
