import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { isOnPath, isWritableDir, selectBinDir } from './bin-dir.ts'

const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-bindir-'))

  tempRoots.push(home)

  return home
}

test('isWritableDir reports true for a writable dir and false for a missing one', () => {
  const home = makeHome()

  expect(isWritableDir(home)).toBe(true)
  expect(isWritableDir(path.join(home, 'does-not-exist'))).toBe(false)
})

test('isOnPath canonicalizes both sides so equivalent paths match', () => {
  const home = makeHome()
  const dir = path.join(home, '.local', 'bin')

  fs.mkdirSync(dir, { recursive: true })
  expect(isOnPath(dir, `${dir}${path.delimiter}/usr/bin`)).toBe(true)
  expect(isOnPath(dir, '/usr/bin')).toBe(false)
})

test('selectBinDir prefers ~/.local/bin when it is on PATH and writable', () => {
  const home = makeHome()
  const localBin = path.join(home, '.local', 'bin')

  fs.mkdirSync(localBin, { recursive: true })
  // Both ~/.local/bin and ~/bin are on PATH; ~/.local/bin wins by precedence.
  const otherBin = path.join(home, 'bin')

  fs.mkdirSync(otherBin, { recursive: true })

  const selected = selectBinDir({
    home,
    pathEnv: `${localBin}${path.delimiter}${otherBin}`,
  })

  expect(selected.dir).toBe(localBin)
  expect(selected.onPath).toBe(true)
  expect(selected.created).toBe(false)
})

test('selectBinDir falls back to ~/bin when ~/.local/bin is not on PATH', () => {
  const home = makeHome()
  const localBin = path.join(home, '.local', 'bin')
  const otherBin = path.join(home, 'bin')

  fs.mkdirSync(localBin, { recursive: true })
  fs.mkdirSync(otherBin, { recursive: true })

  // Only ~/bin is on PATH, so it is chosen even though ~/.local/bin exists.
  const selected = selectBinDir({ home, pathEnv: otherBin })

  expect(selected.dir).toBe(otherBin)
  expect(selected.onPath).toBe(true)
})

test('selectBinDir creates ~/.local/bin as the fallback when nothing is on PATH', () => {
  const home = makeHome()
  // Neither candidate exists nor is on PATH; the fallback owns ~/.local/bin,
  // creating it, and reports it is not on PATH so the caller prints guidance.
  const selected = selectBinDir({ home, pathEnv: '/usr/bin' })

  expect(selected.dir).toBe(path.join(home, '.local', 'bin'))
  expect(selected.created).toBe(true)
  expect(selected.onPath).toBe(false)
  expect(fs.existsSync(selected.dir)).toBe(true)
})

test('selectBinDir never returns a Homebrew or system bin even when on PATH', () => {
  const home = makeHome()
  // A brew-style dir is on PATH and writable, but selectBinDir only ever
  // considers ~/.local/bin and ~/bin, so it falls back to creating ~/.local/bin.
  const brewBin = path.join(home, 'homebrew', 'bin')

  fs.mkdirSync(brewBin, { recursive: true })

  const selected = selectBinDir({ home, pathEnv: brewBin })

  expect(selected.dir).toBe(path.join(home, '.local', 'bin'))
  expect(selected.dir).not.toBe(brewBin)
})
