import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { writeIfChanged } from './write-atomic.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-write-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

test('skips a byte-identical write and leaves the mtime untouched', () => {
  // This is the guarantee the no-op lock/schema writes rely on: re-writing the
  // same bytes must not churn the file's mtime. The mtime is the instrument.
  const filePath = path.join(rootDir, 'agentplan.lock.json')
  const content = '{"schemaVersion":1}\n'

  fs.writeFileSync(filePath, content)
  const originalMtime = fs.statSync(filePath).mtimeMs

  writeIfChanged(filePath, content)

  expect(fs.statSync(filePath).mtimeMs).toBe(originalMtime)
  expect(fs.readFileSync(filePath, 'utf8')).toBe(content)
})

test('writes when the content differs', () => {
  const filePath = path.join(rootDir, 'agentplan.schema.json')

  fs.writeFileSync(filePath, '{"old":true}\n')

  writeIfChanged(filePath, '{"new":true}\n')

  expect(fs.readFileSync(filePath, 'utf8')).toBe('{"new":true}\n')
})

test('creates the file when it is absent', () => {
  const filePath = path.join(rootDir, 'agentplan.lock.json')

  writeIfChanged(filePath, '{"created":true}\n')

  expect(fs.readFileSync(filePath, 'utf8')).toBe('{"created":true}\n')
})

test('leaves no temp file behind after a real write', () => {
  // The actual write goes through writeAtomic (temp file + rename); a leftover
  // .tmp-* sibling would mean the rename never ran and atomicity was lost.
  const filePath = path.join(rootDir, 'agentplan.lock.json')

  writeIfChanged(filePath, '{"ok":true}\n')

  const leftovers = fs
    .readdirSync(rootDir)
    .filter((name) => name.startsWith('agentplan.lock.json.tmp-'))

  expect(leftovers).toEqual([])
})
