import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import {
  configurePath,
  PATH_BLOCK_BEGIN,
  PATH_BLOCK_END,
} from './configure-path.ts'

const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

/** A fresh temp home dir, pushed for cleanup. */
function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-configpath-'))

  tempRoots.push(home)

  return home
}

/** Count how many managed blocks a file contains. */
function blockCount(contents: string): number {
  return contents.split(PATH_BLOCK_BEGIN).length - 1
}

test('creates a missing ~/.zshrc containing the managed block', () => {
  const home = makeHome()
  const binDir = path.join(home, '.local', 'bin')

  const result = configurePath({
    binDir,
    home,
    env: {},
    shell: '/bin/zsh',
    platform: 'darwin',
  })

  const rc = path.join(home, '.zshrc')

  expect(result).toEqual({ kind: 'configured', file: rc, created: true })

  const contents = fs.readFileSync(rc, 'utf8')

  expect(contents).toBe(
    `${PATH_BLOCK_BEGIN}\nexport PATH="${binDir}:$PATH"\n${PATH_BLOCK_END}\n`,
  )
})

test('a second call is idempotent and leaves exactly one block', () => {
  const home = makeHome()
  const binDir = path.join(home, '.local', 'bin')
  const rc = path.join(home, '.zshrc')

  const first = configurePath({ binDir, home, env: {}, shell: '/bin/zsh' })

  expect(first.kind).toBe('configured')
  const afterFirst = fs.readFileSync(rc, 'utf8')

  const second = configurePath({ binDir, home, env: {}, shell: '/bin/zsh' })

  expect(second).toEqual({ kind: 'already', file: rc })
  // The file was not rewritten and still holds a single block.
  const afterSecond = fs.readFileSync(rc, 'utf8')

  expect(afterSecond).toBe(afterFirst)
  expect(blockCount(afterSecond)).toBe(1)
})

test('appends to an existing rc without disturbing prior content', () => {
  const home = makeHome()
  const binDir = path.join(home, '.local', 'bin')
  const rc = path.join(home, '.zshrc')
  const prior = 'export EDITOR=vim\nalias ll="ls -la"\n'

  fs.writeFileSync(rc, prior, 'utf8')

  const result = configurePath({ binDir, home, env: {}, shell: '/bin/zsh' })

  expect(result).toEqual({ kind: 'configured', file: rc, created: false })

  const contents = fs.readFileSync(rc, 'utf8')

  // Prior content is intact and comes first; the block follows after exactly one
  // separating newline. That separator is what uninstall reclaims, so the prior
  // content (including its own trailing newline) is restored byte-for-byte.
  expect(contents.startsWith(prior)).toBe(true)
  expect(contents).toBe(
    `${prior}\n${PATH_BLOCK_BEGIN}\nexport PATH="${binDir}:$PATH"\n${PATH_BLOCK_END}\n`,
  )
})

test('inserts one separating newline when the existing rc does not end in one', () => {
  const home = makeHome()
  const binDir = path.join(home, '.local', 'bin')
  const rc = path.join(home, '.zshrc')
  // No trailing newline: the block must still start on its own line.
  const prior = 'export EDITOR=vim'

  fs.writeFileSync(rc, prior, 'utf8')

  configurePath({ binDir, home, env: {}, shell: '/bin/zsh' })

  const contents = fs.readFileSync(rc, 'utf8')

  expect(contents).toBe(
    `${prior}\n${PATH_BLOCK_BEGIN}\nexport PATH="${binDir}:$PATH"\n${PATH_BLOCK_END}\n`,
  )
})

test('uses a custom ZDOTDIR for zsh, creating its dir when missing', () => {
  const home = makeHome()
  const zdotdir = path.join(home, 'custom-zsh')
  const binDir = path.join(home, '.local', 'bin')

  const result = configurePath({
    binDir,
    home,
    env: { ZDOTDIR: zdotdir },
    shell: '/bin/zsh',
  })

  const rc = path.join(zdotdir, '.zshrc')

  expect(result).toEqual({ kind: 'configured', file: rc, created: true })
  expect(fs.existsSync(rc)).toBe(true)
})

test('bash targets ~/.bash_profile on darwin and ~/.bashrc on linux', () => {
  const home = makeHome()
  const binDir = path.join(home, '.local', 'bin')

  const darwin = configurePath({
    binDir,
    home,
    env: {},
    shell: '/bin/bash',
    platform: 'darwin',
  })

  expect(darwin).toEqual({
    kind: 'configured',
    file: path.join(home, '.bash_profile'),
    created: true,
  })

  const linux = configurePath({
    binDir,
    home,
    env: {},
    shell: '/bin/bash',
    platform: 'linux',
  })

  expect(linux).toEqual({
    kind: 'configured',
    file: path.join(home, '.bashrc'),
    created: true,
  })
})

test('an unknown/posix shell targets ~/.profile', () => {
  const home = makeHome()
  const binDir = path.join(home, '.local', 'bin')

  const result = configurePath({
    binDir,
    home,
    env: {},
    shell: '/bin/dash',
  })

  expect(result).toEqual({
    kind: 'configured',
    file: path.join(home, '.profile'),
    created: true,
  })
})

test('fish and nu report manual and write nothing', () => {
  const home = makeHome()
  const binDir = path.join(home, '.local', 'bin')

  const fish = configurePath({ binDir, home, env: {}, shell: '/usr/bin/fish' })
  const nu = configurePath({ binDir, home, env: {}, shell: '/usr/bin/nu' })

  expect(fish).toEqual({ kind: 'manual', shell: 'fish' })
  expect(nu).toEqual({ kind: 'manual', shell: 'nu' })
  // No rc files were created for either shell.
  expect(fs.readdirSync(home)).toEqual([])
})

test('a bin dir containing a space stays double-quoted in the export line', () => {
  const home = makeHome()
  const binDir = path.join(home, 'my apps', 'bin')

  configurePath({ binDir, home, env: {}, shell: '/bin/zsh' })

  const contents = fs.readFileSync(path.join(home, '.zshrc'), 'utf8')

  expect(contents).toContain(`export PATH="${binDir}:$PATH"`)
})
