import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'

import {
  isPathInside,
  expandHome,
  isCaseInsensitiveFilesystem,
  isHomeFolder,
  resolveUserPath,
} from './paths.ts'

const tmpDirs: string[] = []
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTmpDir(suffix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `agentplan-fs-${suffix}-`))
  tmpDirs.push(dir)
  return dir
}

test('isCaseInsensitiveFilesystem probes without writing any file into the root', () => {
  const dir = makeTmpDir('probe')
  const before = fs.readdirSync(dir)

  isCaseInsensitiveFilesystem(dir)

  // The old probe wrote a temp file into the root that a crash could leave
  // behind (committable). The inode-based probe must touch nothing.
  expect(fs.readdirSync(dir)).toEqual(before)
})

test('isCaseInsensitiveFilesystem agrees with the actual filesystem it runs on', () => {
  const dir = makeTmpDir('truth')

  // Ground truth, computed independently: create a lowercase-named entry and see
  // whether its uppercased spelling resolves to the same inode.
  fs.writeFileSync(path.join(dir, 'casecheck'), '')
  let groundTruth = false
  try {
    groundTruth =
      fs.statSync(path.join(dir, 'casecheck')).ino ===
      fs.statSync(path.join(dir, 'CASECHECK')).ino
  } catch {
    groundTruth = false
  }

  expect(isCaseInsensitiveFilesystem(dir)).toBe(groundTruth)
})

test('isCaseInsensitiveFilesystem defaults to case-sensitive for an unflippable basename', () => {
  // A purely numeric last segment has no letter to case-flip, so the probe
  // cannot run — it must assume case-sensitive rather than guess a collision.
  const parent = makeTmpDir('numeric')
  const numeric = path.join(parent, '12345')
  fs.mkdirSync(numeric)

  expect(isCaseInsensitiveFilesystem(numeric)).toBe(false)
})

test('expandHome expands a leading ~ to the home directory and leaves other paths alone', () => {
  expect(expandHome('~')).toBe(os.homedir())
  expect(expandHome('~/Projects/skills')).toBe(
    path.join(os.homedir(), 'Projects/skills'),
  )
  // Relative, absolute, and `~user` forms are not home shorthand and pass through.
  expect(expandHome('../skills')).toBe('../skills')
  expect(expandHome('/abs/skills')).toBe('/abs/skills')
  expect(expandHome('~user/skills')).toBe('~user/skills')
})

test('resolveUserPath expands ~, resolves relative paths against rootDir, and leaves absolute paths unchanged', () => {
  const rootDir = '/workspace/root'

  expect(resolveUserPath(rootDir, '~')).toBe(os.homedir())
  expect(resolveUserPath(rootDir, '~/x/y')).toBe(path.join(os.homedir(), 'x/y'))
  expect(resolveUserPath(rootDir, 'relative/path.md')).toBe(
    path.resolve(rootDir, 'relative/path.md'),
  )
  expect(resolveUserPath(rootDir, '/abs/path.md')).toBe('/abs/path.md')
})

test('isPathInside compares by path segment, so a folder named ..foo is inside', () => {
  expect(isPathInside('/repo', '/repo')).toBe(true)
  expect(isPathInside('/repo', '/repo/skills/a')).toBe(true)
  expect(isPathInside('/repo', '/repo/..foo')).toBe(true)
  expect(isPathInside('/repo', '/repo-other')).toBe(false)
  expect(isPathInside('/repo', '/')).toBe(false)
  expect(isPathInside('/repo/a', '/repo/b/../a/c')).toBe(true)
})

test.runIf(isCaseInsensitiveFilesystem(os.tmpdir()))(
  'a home folder spelled in other letter case is still the home folder',
  () => {
    const parent = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-home-')),
    )
    const home = path.join(parent, 'Home')

    fs.mkdirSync(home)
    vi.stubEnv('HOME', home)

    try {
      expect(isHomeFolder(path.join(parent, 'HOME'))).toBe(true)
      expect(isHomeFolder(parent)).toBe(false)
    } finally {
      vi.unstubAllEnvs()
      fs.rmSync(parent, { recursive: true, force: true })
    }
  },
)
