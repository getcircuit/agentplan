import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import {
  materializeManagedPackages,
  planSkillRuntimeArtifacts,
} from './runtime-artifacts.ts'
import { MANAGED_MARKER, managedPackageHash } from '../managed-packages.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-runtime-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
  vi.restoreAllMocks()
})

/**
 * Writes a copied package with an `.agentplan-owned` marker at `relativePath`
 * whose marker records the real content hash. Returns the absolute package
 * directory.
 */
function writeMarkedPackage(relativePath: string, skillBody: string): string {
  const packageDir = path.join(rootDir, relativePath)

  fs.mkdirSync(packageDir, { recursive: true })
  fs.writeFileSync(path.join(packageDir, 'SKILL.md'), skillBody)
  fs.writeFileSync(
    path.join(packageDir, MANAGED_MARKER),
    `${JSON.stringify({
      schemaVersion: 1,
      packageSha256: managedPackageHash(packageDir),
    })}\n`,
  )

  return packageDir
}

/** Removes one package through the package channel and returns its result. */
function removePackage(relativePath: string, packageSha256: string) {
  const [outcome] = materializeManagedPackages({
    rootDir,
    writes: [],
    removals: [{ rootRelativePath: relativePath, packageSha256 }],
  })

  return outcome?.result
}

test('a stale marked package is removed through the package channel', () => {
  const relativePath = '.agents/skills/workspace-meta'
  const packageDir = writeMarkedPackage(relativePath, 'generated body\n')
  const plan = planSkillRuntimeArtifacts({
    rootDir,
    runtimeSkillsRoot: path.join(rootDir, '.agents/skills'),
    desired: [],
    previousArtifacts: [
      {
        id: 'skill:workspace-meta',
        path: relativePath,
        kind: 'package',
        packageSha256: managedPackageHash(packageDir),
      },
    ],
  })

  expect(plan.packageRemovals).toEqual([
    {
      rootRelativePath: relativePath,
      packageSha256: managedPackageHash(packageDir),
    },
  ])
  materializeManagedPackages({
    rootDir,
    writes: [],
    removals: plan.packageRemovals,
  })
  expect(fs.existsSync(packageDir)).toBe(false)
})

test('preserves a marked package that holds a user-added file, sparing the user file', () => {
  // A recursive delete would take the user's file with it. The user file
  // changes the package's content hash, so the marker no longer proves
  // ownership and the whole directory is preserved.
  const relativePath = '.agents/skills/workspace-meta'
  const packageDir = writeMarkedPackage(relativePath, 'generated body\n')
  const planned = managedPackageHash(packageDir)
  const userFilePath = path.join(packageDir, 'my-notes.md')

  fs.writeFileSync(userFilePath, 'hand-written, do not delete\n')

  expect(removePackage(relativePath, planned)).toBe('declined')
  expect(fs.readFileSync(userFilePath, 'utf8')).toBe(
    'hand-written, do not delete\n',
  )
})

test('leaves a directory whose marker disappeared since planning untouched', () => {
  const relativePath = '.agents/skills/workspace-meta'
  const packageDir = writeMarkedPackage(relativePath, 'generated body\n')
  const planned = managedPackageHash(packageDir)

  fs.rmSync(path.join(packageDir, MANAGED_MARKER))

  expect(removePackage(relativePath, planned)).toBe('declined')
  expect(fs.existsSync(path.join(packageDir, 'SKILL.md'))).toBe(true)
})

test('skips a traversing skill: ledger id, sparing a directory outside the runtime root', () => {
  // A forged lock artifact whose `skill:` id path-traverses out of the runtime
  // root. The planner derives a filesystem path from the id, so a traversing id
  // must be skipped entirely: no operation and no package removal.
  const runtimeSkillsRoot = path.join(rootDir, '.agents/skills')

  fs.mkdirSync(runtimeSkillsRoot, { recursive: true })

  const victimName = '../../../victim-pkg'
  const resolvedVictimDir = path.resolve(
    path.join(runtimeSkillsRoot, victimName),
  )

  fs.mkdirSync(resolvedVictimDir, { recursive: true })
  fs.writeFileSync(
    path.join(resolvedVictimDir, 'important.txt'),
    'not agentplan-owned, do not delete\n',
  )
  fs.writeFileSync(
    path.join(resolvedVictimDir, MANAGED_MARKER),
    `${JSON.stringify({ schemaVersion: 1, packageSha256: 'forged' })}\n`,
  )

  const plan = planSkillRuntimeArtifacts({
    rootDir,
    runtimeSkillsRoot,
    desired: [],
    previousArtifacts: [
      {
        id: `skill:${victimName}`,
        path: '.agents/skills/decoy',
        kind: 'symlink',
        linkTarget: '../decoy-source',
      },
    ],
  })
  const allRemovalPaths = [
    ...plan.packageRemovals.map((op) => op.rootRelativePath),
    ...plan.operations.removals.map((op) => op.rootRelativePath),
    ...plan.operations.linkRemovals.map((op) => op.rootRelativePath),
  ]

  expect(allRemovalPaths).toEqual([])
  expect(
    fs.readFileSync(path.join(resolvedVictimDir, 'important.txt'), 'utf8'),
  ).toBe('not agentplan-owned, do not delete\n')

  // The victim lives outside rootDir, so the afterEach cleanup misses it.
  fs.rmSync(resolvedVictimDir, { force: true, recursive: true })
})

test('spares an outside directory when a symlinked runtime-root ancestor redirects a package removal', () => {
  // A pulled branch commits `.agents/skills` as a symlink pointing outside the
  // workspace. `.agents/skills/victim` is lexically inside root, yet resolves
  // to the outside directory. The outside package carries a marker whose hash
  // matches its content, so only the realpath check prevents the removal.
  const outsideBase = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-outside-'),
  )
  const outsideSkillsDir = path.join(outsideBase, 'skills')
  const victimDir = path.join(outsideSkillsDir, 'victim')

  fs.mkdirSync(victimDir, { recursive: true })
  fs.writeFileSync(path.join(victimDir, 'SKILL.md'), 'outside data\n')
  fs.writeFileSync(
    path.join(victimDir, MANAGED_MARKER),
    `${JSON.stringify({
      schemaVersion: 1,
      packageSha256: managedPackageHash(victimDir),
    })}\n`,
  )
  fs.mkdirSync(path.join(rootDir, '.agents'), { recursive: true })
  fs.symlinkSync(outsideSkillsDir, path.join(rootDir, '.agents/skills'))

  expect(
    removePackage('.agents/skills/victim', managedPackageHash(victimDir)),
  ).toBe('declined')
  expect(fs.readFileSync(path.join(victimDir, 'SKILL.md'), 'utf8')).toBe(
    'outside data\n',
  )

  // The outside tree lives beyond rootDir, so afterEach misses it.
  fs.rmSync(outsideBase, { force: true, recursive: true })
})
