import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import {
  planSkillRuntimeArtifacts,
  removeLegacySkillPackages,
} from './runtime-artifacts.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { MANAGED_MARKER, managedPackageHash } from '../managed-packages.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-legacy-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
  vi.restoreAllMocks()
})

/**
 * Writes a legacy `.agentplan-owned` package at `relativePath` whose marker
 * records the real content hash, the shape the marker era actually produced.
 * Returns the absolute package directory.
 */
function writeLegacyPackage(relativePath: string, skillBody: string): string {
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

test('removes a clean legacy package whose content still matches its marker', () => {
  const relativePath = '.agents/skills/workspace-meta'
  const packageDir = writeLegacyPackage(relativePath, 'generated body\n')

  const removed = removeLegacySkillPackages(rootDir, [relativePath])

  expect(removed).toEqual([relativePath])
  expect(fs.existsSync(packageDir)).toBe(false)
})

test('preserves a legacy package that holds a user-added file, sparing the user file', () => {
  // The data-loss guard: a recursive delete would take the user's file with it.
  // Because the user file changes the package's content hash, the marker no
  // longer proves ownership, so the whole directory is preserved instead.
  const relativePath = '.agents/skills/workspace-meta'
  const packageDir = writeLegacyPackage(relativePath, 'generated body\n')
  const userFilePath = path.join(packageDir, 'my-notes.md')

  fs.writeFileSync(userFilePath, 'hand-written, do not delete\n')

  const removed = removeLegacySkillPackages(rootDir, [relativePath])

  expect(removed).toEqual([])
  expect(fs.existsSync(packageDir)).toBe(true)
  expect(fs.readFileSync(userFilePath, 'utf8')).toBe(
    'hand-written, do not delete\n',
  )
})

test('leaves a directory whose marker disappeared since planning untouched', () => {
  const relativePath = '.agents/skills/workspace-meta'
  const packageDir = writeLegacyPackage(relativePath, 'generated body\n')

  fs.rmSync(path.join(packageDir, MANAGED_MARKER))

  const removed = removeLegacySkillPackages(rootDir, [relativePath])

  expect(removed).toEqual([])
  expect(fs.existsSync(path.join(packageDir, 'SKILL.md'))).toBe(true)
})

test('skips a traversing skill: ledger id, sparing a directory outside the runtime root', () => {
  // Reviewer repro: a forged lock artifact whose `skill:` id path-traverses out
  // of the runtime root. The reconciler derives a filesystem path from the id
  // and, for a legacy-dir, routes it to `legacyRemovals`, which is deleted with
  // a direct recursive `fs.rmSync` that bypasses the executor's within-root
  // guard. A traversing id must be skipped entirely: no operation, no legacy
  // removal, so a real sibling directory outside the workspace stays untouched.
  const runtimeSkillsRoot = path.join(rootDir, '.agents/skills')

  fs.mkdirSync(runtimeSkillsRoot, { recursive: true })

  // The traversal target: a legit-looking managed package OUTSIDE rootDir that a
  // naive `path.join(runtimeSkillsRoot, '../../../victim-pkg')` would resolve to.
  const victimName = '../../../victim-pkg'
  const victimDir = path.join(runtimeSkillsRoot, victimName)
  const resolvedVictimDir = path.resolve(victimDir)

  fs.mkdirSync(resolvedVictimDir, { recursive: true })
  fs.writeFileSync(
    path.join(resolvedVictimDir, 'important.txt'),
    'not agentplan-owned, do not delete\n',
  )
  // Make it classify as a legacy-dir so, unguarded, it would land in
  // `legacyRemovals` and be recursively removed.
  fs.writeFileSync(
    path.join(resolvedVictimDir, MANAGED_MARKER),
    `${JSON.stringify({ schemaVersion: 1, packageSha256: 'forged' })}\n`,
  )

  const forgedLedger: OwnedArtifact[] = [
    {
      id: `skill:${victimName}`,
      path: '.agents/skills/decoy',
      kind: 'symlink',
      linkTarget: '../decoy-source',
    },
  ]

  const plan = planSkillRuntimeArtifacts({
    rootDir,
    runtimeSkillsRoot,
    desired: [],
    previousArtifacts: forgedLedger,
  })

  // The malicious entry is never discovered as stale: no legacy removal, no
  // removal/link operation references it.
  expect(plan.legacyRemovals).toEqual([])
  const allRemovalPaths = [
    ...plan.operations.removals.map((op) => op.rootRelativePath),
    ...plan.operations.linkRemovals.map((op) => op.rootRelativePath),
  ]

  for (const removalPath of allRemovalPaths) {
    expect(path.resolve(rootDir, removalPath)).not.toBe(resolvedVictimDir)
  }

  // Even if the (empty) legacyRemovals were somehow executed, the guarded
  // remover must leave the outside-root directory and its file intact.
  removeLegacySkillPackages(rootDir, plan.legacyRemovals)

  expect(fs.existsSync(resolvedVictimDir)).toBe(true)
  expect(
    fs.readFileSync(path.join(resolvedVictimDir, 'important.txt'), 'utf8'),
  ).toBe('not agentplan-owned, do not delete\n')

  // The victim lives outside rootDir, so the afterEach rootDir cleanup misses
  // it; remove it here.
  fs.rmSync(resolvedVictimDir, { force: true, recursive: true })
})

test('spares an outside directory when a symlinked runtime-root ancestor redirects a legacy removal', () => {
  // The symlinked-ancestor threat the lexical guard alone cannot close. A pulled
  // branch commits `.agents/skills` as a SYMLINK pointing OUTSIDE the workspace.
  // A ledger id like `skill:victim` is lexically inside root, so
  // `pathContainedUnder` passes, yet `<root>/.agents/skills/victim` PHYSICALLY
  // resolves to the outside directory. To isolate the physical guard as the only
  // thing preventing deletion, the outside package carries a marker whose hash
  // genuinely MATCHES its content, so ownership "proves" and only
  // `parentRealpathWithinRoot` stands between the recursive rmSync and the
  // outside data.
  const outsideBase = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-outside-'),
  )
  const outsideSkillsDir = path.join(outsideBase, 'skills')
  fs.mkdirSync(outsideSkillsDir, { recursive: true })

  // Plant an outside "victim" package that would pass ownership: a real content
  // hash recorded in a well-formed marker.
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

  // Sanity: without any physical guard, ownership DOES prove, so nothing but the
  // realpath check protects the outside directory.
  expect(
    fs.existsSync(path.join(victimDir, MANAGED_MARKER)) &&
      JSON.parse(fs.readFileSync(path.join(victimDir, MANAGED_MARKER), 'utf8'))
        .packageSha256 === managedPackageHash(victimDir),
  ).toBe(true)

  // The malicious ancestor symlink: `<root>/.agents/skills -> <outside>/skills`.
  fs.mkdirSync(path.join(rootDir, '.agents'), { recursive: true })
  fs.symlinkSync(outsideSkillsDir, path.join(rootDir, '.agents/skills'))

  // A lexically-safe removal id: `.agents/skills/victim` stays under root by
  // path math, but resolves through the symlink to the outside victim package.
  removeLegacySkillPackages(rootDir, ['.agents/skills/victim'])

  // The physical guard must have refused: the outside package and its file live.
  expect(fs.existsSync(victimDir)).toBe(true)
  expect(fs.readFileSync(path.join(victimDir, 'SKILL.md'), 'utf8')).toBe(
    'outside data\n',
  )

  // The outside tree lives beyond rootDir, so afterEach misses it; clean up here.
  fs.rmSync(outsideBase, { force: true, recursive: true })
})

test('warns when it preserves a drifted legacy package', () => {
  const relativePath = '.agents/skills/workspace-meta'
  const packageDir = writeLegacyPackage(relativePath, 'generated body\n')

  fs.writeFileSync(path.join(packageDir, 'my-notes.md'), 'mine\n')
  const warn = vi.spyOn(process.stderr, 'write').mockReturnValue(true)

  removeLegacySkillPackages(rootDir, [relativePath])

  expect(warn).toHaveBeenCalledTimes(1)
  expect(String(warn.mock.calls[0]?.[0])).toContain(relativePath)
})
