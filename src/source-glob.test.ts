import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { patternMatchesPath, resolveGlobFiles } from './source-glob.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-glob-'))
  for (const relative of [
    'AGENTS.md',
    'AGENTS.role.md',
    'frontend/AGENTS.md',
    'backend/AGENTS.md',
    'nested/deep/AGENTS.md',
  ]) {
    const target = path.join(rootDir, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, relative)
  }
  // A directory named like the file must not be picked up: sources are files.
  fs.mkdirSync(path.join(rootDir, 'frontend/AGENTS.md.d'), { recursive: true })
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

// Regression: a wildcard in the DIRECTORY portion of a source pattern used to be
// treated as a literal directory name, so `*/AGENTS.md` matched nothing. It must
// now expand across the immediate child directories.
test('resolves a wildcard directory segment', () => {
  expect(resolveGlobFiles(rootDir, '*/AGENTS.md')).toEqual([
    'backend/AGENTS.md',
    'frontend/AGENTS.md',
  ])
})

test('a single wildcard segment does not cross a path separator', () => {
  // `*/AGENTS.md` reaches one level down, never `nested/deep/AGENTS.md`.
  expect(resolveGlobFiles(rootDir, '*/AGENTS.md')).not.toContain(
    'nested/deep/AGENTS.md',
  )
})

test('a double-star segment crosses directories and matches the root', () => {
  expect(resolveGlobFiles(rootDir, '**/AGENTS.md')).toEqual([
    'AGENTS.md',
    'backend/AGENTS.md',
    'nested/deep/AGENTS.md',
    'frontend/AGENTS.md',
  ])
})

test('a basename wildcard still resolves', () => {
  expect(resolveGlobFiles(rootDir, 'AGENTS.*.md')).toEqual(['AGENTS.role.md'])
})

// Regression (gpt-5.5 review): fs.globSync excludes dotfiles, but the resolver
// this replaced matched them via readdir + regex. A `*` must still match a name
// that begins with a dot, or a dotfile source silently drops out of generation.
test('a wildcard matches dotfiles, like the resolver it replaced', () => {
  fs.writeFileSync(path.join(rootDir, '.hidden.md'), 'hidden')
  fs.mkdirSync(path.join(rootDir, '.config'), { recursive: true })
  fs.writeFileSync(path.join(rootDir, '.config/AGENTS.md'), 'x')

  expect(resolveGlobFiles(rootDir, '*.md')).toContain('.hidden.md')
  expect(resolveGlobFiles(rootDir, '*/AGENTS.md')).toContain(
    '.config/AGENTS.md',
  )
  // The pure-string matcher agrees — the two stay in lockstep on dotfiles.
  expect(patternMatchesPath('*.md', '.hidden.md')).toBe(true)
})

// Regression (gpt-5.5 review): a leading `~` must expand to the home directory,
// like every other path the resolver handles. fs.globSync treats `~` literally.
test('expands a leading ~ before resolving', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-home-'))
  const prevHome = process.env.HOME
  process.env.HOME = home
  try {
    fs.mkdirSync(path.join(home, 'shared'), { recursive: true })
    fs.writeFileSync(path.join(home, 'shared/AGENTS.team.md'), 'x')

    expect(resolveGlobFiles(rootDir, '~/shared/AGENTS.*.md')).toEqual([
      path.join(home, 'shared/AGENTS.team.md'),
    ])
  } finally {
    process.env.HOME = prevHome
    fs.rmSync(home, { force: true, recursive: true })
  }
})

test('patternMatchesPath honors wildcard directory segments', () => {
  expect(patternMatchesPath('*/AGENTS.md', 'frontend/AGENTS.md')).toBe(true)
  expect(patternMatchesPath('*/AGENTS.md', 'nested/deep/AGENTS.md')).toBe(false)
  expect(patternMatchesPath('**/AGENTS.md', 'nested/deep/AGENTS.md')).toBe(true)
  expect(patternMatchesPath('**/AGENTS.md', 'AGENTS.md')).toBe(true)
  expect(patternMatchesPath('AGENTS.*.md', 'AGENTS.role.md')).toBe(true)
  expect(patternMatchesPath('AGENTS.md', 'AGENTS.md')).toBe(true)
  expect(patternMatchesPath('AGENTS.md', 'other.md')).toBe(false)
})
