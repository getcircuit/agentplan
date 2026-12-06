import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { readNativeSource, resolveNativeSourceFiles } from './native-source.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-native-source-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

/**
 * Builds a source tree with a symlinked directory inside it:
 *
 *   src/a.md
 *   src/real/b.md
 *   src/link -> real   (a directory symlink)
 */
function buildTreeWithSymlinkedDir(): void {
  const srcDir = path.join(rootDir, 'src')
  fs.mkdirSync(path.join(srcDir, 'real'), { recursive: true })
  fs.writeFileSync(path.join(srcDir, 'a.md'), 'a\n')
  fs.writeFileSync(path.join(srcDir, 'real', 'b.md'), 'b\n')
  fs.symlinkSync('real', path.join(srcDir, 'link'))
}

test('resolves the files under a folder source without following a symlinked dir', () => {
  const srcDir = path.join(rootDir, 'src')
  fs.mkdirSync(path.join(srcDir, 'real'), { recursive: true })
  fs.writeFileSync(path.join(srcDir, 'a.md'), 'a\n')
  fs.writeFileSync(path.join(srcDir, 'real', 'b.md'), 'b\n')

  expect(resolveNativeSourceFiles(rootDir, 'src/')).toEqual([
    'src/a.md',
    'src/real/b.md',
  ])
})

test('rejects a symlinked directory reached through a folder source', () => {
  buildTreeWithSymlinkedDir()

  expect(() => resolveNativeSourceFiles(rootDir, 'src/')).toThrow(
    /symlinked directory/,
  )
})

test('rejects a symlinked directory reached through an explicit ** glob', () => {
  buildTreeWithSymlinkedDir()

  expect(() => resolveNativeSourceFiles(rootDir, 'src/**/*.md')).toThrow(
    /symlinked directory/,
  )
})

test('rejects a folder source whose own folder is a symlink to a directory outside the project', () => {
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-outside-'),
  )
  try {
    fs.writeFileSync(path.join(outsideDir, 'secret.md'), 'secret\n')
    fs.symlinkSync(outsideDir, path.join(rootDir, 'linked'))

    expect(() => resolveNativeSourceFiles(rootDir, 'linked/')).toThrow(
      /symlinked directory/,
    )
    expect(() => resolveNativeSourceFiles(rootDir, 'linked/*.md')).toThrow(
      /symlinked directory/,
    )
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('rejects a glob source whose literal prefix passes through a symlinked directory', () => {
  buildTreeWithSymlinkedDir()

  expect(() => resolveNativeSourceFiles(rootDir, 'src/link/*.md')).toThrow(
    /symlinked directory/,
  )
})

test('reads a valid UTF-8 source file as text', () => {
  const filePath = path.join(rootDir, 'statusline.sh')
  fs.writeFileSync(filePath, '#!/bin/sh\necho café\n')

  expect(readNativeSource(filePath)).toBe('#!/bin/sh\necho café\n')
})

test('rejects a binary (non-UTF-8) source with a fatal, path-naming error', () => {
  const filePath = path.join(rootDir, 'logo.png')
  // 0xFF is not a valid UTF-8 start byte; a lenient 'utf8' read would silently
  // replace it, so the strict decode must reject it instead.
  fs.writeFileSync(filePath, Buffer.from([0xff, 0xfe, 0x00, 0x01]))

  expect(() => readNativeSource(filePath)).toThrow(/not valid UTF-8/)
  expect(() => readNativeSource(filePath)).toThrow(/logo\.png/)
})
