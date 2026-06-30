import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { removeLegacySkillPackages } from './runtime-artifacts.ts'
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

test('warns when it preserves a drifted legacy package', () => {
  const relativePath = '.agents/skills/workspace-meta'
  const packageDir = writeLegacyPackage(relativePath, 'generated body\n')

  fs.writeFileSync(path.join(packageDir, 'my-notes.md'), 'mine\n')
  const warn = vi.spyOn(process.stderr, 'write').mockReturnValue(true)

  removeLegacySkillPackages(rootDir, [relativePath])

  expect(warn).toHaveBeenCalledTimes(1)
  expect(String(warn.mock.calls[0]?.[0])).toContain(relativePath)
})
