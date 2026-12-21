import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, test } from 'vitest'

import { gitTracksPath } from './git-tracked.ts'

const tempRoots: string[] = []
const savedPath = process.env.PATH

afterEach(() => {
  process.env.PATH = savedPath

  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-git-'))

  tempRoots.push(root)

  return root
}

/** Creates a repo with `tracked.json` committed and `untracked.json` on disk. */
function repoWithFiles(): string {
  const repo = tempDir()
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' })

  git('init', '-q')
  fs.writeFileSync(path.join(repo, 'tracked.json'), '{}\n')
  fs.writeFileSync(path.join(repo, 'untracked.json'), '{}\n')
  git('add', 'tracked.json')

  return repo
}

test('a committed or staged file counts as tracked and a new file does not', () => {
  const repo = repoWithFiles()

  expect(gitTracksPath(repo, 'tracked.json')).toBe(true)
  expect(gitTracksPath(repo, 'untracked.json')).toBe(false)
})

test('a file outside any repository counts as untracked', () => {
  const folder = tempDir()

  fs.writeFileSync(path.join(folder, 'config.json'), '{}\n')

  expect(gitTracksPath(folder, 'config.json')).toBe(false)
})

test('a broken repository counts as tracked so the secrets warning still fires', () => {
  const repo = tempDir()

  fs.writeFileSync(path.join(repo, '.git'), 'gitdir: /nonexistent\n')
  fs.writeFileSync(path.join(repo, 'config.json'), '{}\n')

  expect(gitTracksPath(repo, 'config.json')).toBe(true)
})

test('without git installed, a file in a repository counts as tracked and one outside does not', () => {
  const repo = repoWithFiles()
  const folder = tempDir()

  process.env.PATH = ''

  expect(gitTracksPath(repo, 'untracked.json')).toBe(true)
  expect(gitTracksPath(folder, 'config.json')).toBe(false)
})
