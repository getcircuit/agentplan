import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { writeAtomic, writeIfChanged } from './write-atomic.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-write-'))
})

afterEach(() => {
  vi.restoreAllMocks()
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

test('applies the given mode so the written file lands executable', () => {
  const filePath = path.join(rootDir, 'statusline.sh')

  writeAtomic(filePath, '#!/bin/sh\n', { mode: 0o755 })

  expect(fs.statSync(filePath).mode & 0o111).toBe(0o111)
  expect(fs.readFileSync(filePath, 'utf8')).toBe('#!/bin/sh\n')
})

test('leaves the mode at the process default when no mode is given', () => {
  const filePath = path.join(rootDir, 'plain.txt')

  writeAtomic(filePath, 'plain\n')

  expect(fs.statSync(filePath).mode & 0o111).toBe(0)
})

test.each([0o600, 0o640, 0o644])(
  'preserves existing permissions %s and ownership',
  (mode) => {
    const filePath = path.join(rootDir, 'config.json')
    fs.writeFileSync(filePath, 'old')
    fs.chmodSync(filePath, mode)
    const before = fs.statSync(filePath)

    writeAtomic(filePath, 'new')

    const after = fs.statSync(filePath)
    expect(after.mode & 0o777).toBe(mode)
    expect([after.uid, after.gid]).toEqual([before.uid, before.gid])
    expect(fs.readFileSync(filePath, 'utf8')).toBe('new')
  },
)

test('keeps temporary bytes private before publishing the requested permissions', () => {
  const filePath = path.join(rootDir, 'config.json')
  const write = fs.writeFileSync
  let observedMode: number | undefined
  vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
    if (typeof file === 'number') observedMode = fs.fstatSync(file).mode & 0o777
    return write(file, data, options)
  })

  writeAtomic(filePath, 'sensitive test content', { mode: 0o644 })

  expect(observedMode).toBe(0o600 & ~process.umask())
  expect(fs.statSync(filePath).mode & 0o777).toBe(0o644)
})

test('an explicit harness-file mode overrides existing permissions', () => {
  const filePath = path.join(rootDir, 'statusline.sh')
  fs.writeFileSync(filePath, 'old', { mode: 0o600 })

  writeAtomic(filePath, '#!/bin/sh\n', { mode: 0o755 })

  expect(fs.statSync(filePath).mode & 0o777).toBe(0o755)
})

test.each(['writeFileSync', 'fchmodSync', 'renameSync'] as const)(
  'preserves the destination and removes temporary files when %s fails',
  (operation) => {
    const filePath = path.join(rootDir, 'config.json')
    fs.writeFileSync(filePath, 'keep me', { mode: 0o600 })
    vi.spyOn(fs, operation).mockImplementation(() => {
      throw new Error('injected I/O failure')
    })

    expect(() => writeAtomic(filePath, 'replacement')).toThrow(
      'injected I/O failure',
    )
    expect(fs.readFileSync(filePath, 'utf8')).toBe('keep me')
    expect(fs.readdirSync(rootDir)).toEqual(['config.json'])
  },
)

/**
 * Makes the temporary file look as if another group (and, for a teammate's
 * file, another user) created it, and applies the operating system's rule for
 * an unprivileged user: a file cannot be handed to another owner, and its group
 * can change only to a group the user belongs to.
 *
 * On macOS a file moved in from a directory owned by another group is the
 * "owns the file, outside its group" case.
 */
function writeAsAnUnprivilegedUser({
  ownsTheFile,
  belongsToItsGroup,
}: {
  ownsTheFile: boolean
  belongsToItsGroup: boolean
}) {
  const fstat = fs.fstatSync
  let temporaryUid: number | bigint | undefined
  vi.spyOn(fs, 'fstatSync').mockImplementation((fd, options) => {
    const stats = fstat(fd, options)
    if (typeof stats.uid === 'number' && !ownsTheFile) stats.uid += 1
    if (typeof stats.gid === 'number') stats.gid += 1
    temporaryUid = stats.uid
    return stats
  })

  return vi.spyOn(fs, 'fchownSync').mockImplementation((_fd, uid) => {
    const handsTheFileToAnotherOwner = uid !== temporaryUid
    if (handsTheFileToAnotherOwner || !belongsToItsGroup) {
      throw Object.assign(new Error('EPERM: operation not permitted, fchown'), {
        code: 'EPERM',
      })
    }
  })
}

test('replaces a file on a mount that does not support ownership changes', () => {
  const filePath = path.join(rootDir, 'config.json')
  fs.writeFileSync(filePath, 'old')
  fs.chmodSync(filePath, 0o644)
  const fstat = fs.fstatSync
  vi.spyOn(fs, 'fstatSync').mockImplementation((fd, options) => {
    const stats = fstat(fd, options)
    if (typeof stats.uid === 'number') stats.uid += 1
    return stats
  })
  vi.spyOn(fs, 'fchownSync').mockImplementation(() => {
    throw Object.assign(new Error('ENOTSUP: operation not supported, fchown'), {
      code: 'ENOTSUP',
    })
  })

  writeAtomic(filePath, 'new')

  expect(fs.readFileSync(filePath, 'utf8')).toBe('new')
  expect(fs.statSync(filePath).mode & 0o777).toBe(0o644)
})

test.each([0o600, 0o644, 0o755])(
  'replaces a file whose group this user cannot keep when mode %s gives the group and everyone else the same access',
  (mode) => {
    const filePath = path.join(rootDir, 'config.json')
    fs.writeFileSync(filePath, 'old')
    fs.chmodSync(filePath, mode)
    writeAsAnUnprivilegedUser({ ownsTheFile: true, belongsToItsGroup: false })

    writeAtomic(filePath, 'new')

    expect(fs.readFileSync(filePath, 'utf8')).toBe('new')
    expect(fs.statSync(filePath).mode & 0o777).toBe(mode)
    expect(fs.readdirSync(rootDir)).toEqual(['config.json'])
  },
)

test.each([0o640, 0o660, 0o664, 0o604])(
  'keeps a file whose group this user cannot keep when mode %s gives the group different access from everyone else',
  (mode) => {
    const filePath = path.join(rootDir, 'config.json')
    fs.writeFileSync(filePath, 'keep me')
    fs.chmodSync(filePath, mode)
    writeAsAnUnprivilegedUser({ ownsTheFile: true, belongsToItsGroup: false })

    expect(() => writeAtomic(filePath, 'replacement')).toThrow(
      `Cannot replace ${filePath}`,
    )
    expect(fs.readFileSync(filePath, 'utf8')).toBe('keep me')
    expect(fs.readdirSync(rootDir)).toEqual(['config.json'])
  },
)

test("replaces a teammate's group-writable file and keeps its group when this user belongs to that group", () => {
  const filePath = path.join(rootDir, 'config.json')
  fs.writeFileSync(filePath, 'old')
  fs.chmodSync(filePath, 0o664)
  const existing = fs.statSync(filePath)
  const changeOwnership = writeAsAnUnprivilegedUser({
    ownsTheFile: false,
    belongsToItsGroup: true,
  })

  writeAtomic(filePath, 'new')

  expect(fs.readFileSync(filePath, 'utf8')).toBe('new')
  expect(fs.statSync(filePath).mode & 0o777).toBe(0o664)
  // The last ownership change keeps this user as the owner and sets the group
  // the replaced file had.
  expect(changeOwnership).toHaveBeenLastCalledWith(
    expect.any(Number),
    existing.uid + 1,
    existing.gid,
  )
})

test("keeps a teammate's group-writable file when this user is outside its group", () => {
  const filePath = path.join(rootDir, 'config.json')
  fs.writeFileSync(filePath, 'keep me')
  fs.chmodSync(filePath, 0o664)
  writeAsAnUnprivilegedUser({ ownsTheFile: false, belongsToItsGroup: false })

  expect(() => writeAtomic(filePath, 'replacement')).toThrow(
    `Cannot replace ${filePath}`,
  )
  expect(fs.readFileSync(filePath, 'utf8')).toBe('keep me')
  expect(fs.readdirSync(rootDir)).toEqual(['config.json'])
})

test("replaces a teammate's file from outside its group when mode 644 gives the group nothing extra", () => {
  const filePath = path.join(rootDir, 'config.json')
  fs.writeFileSync(filePath, 'old')
  fs.chmodSync(filePath, 0o644)
  writeAsAnUnprivilegedUser({ ownsTheFile: false, belongsToItsGroup: false })

  writeAtomic(filePath, 'new')

  expect(fs.readFileSync(filePath, 'utf8')).toBe('new')
  expect(fs.statSync(filePath).mode & 0o777).toBe(0o644)
})

test('replaces a generated symlink without changing its referent', () => {
  const referent = path.join(rootDir, 'user.txt')
  const filePath = path.join(rootDir, 'generated.txt')
  fs.writeFileSync(referent, 'user content', { mode: 0o600 })
  fs.symlinkSync(referent, filePath)

  writeAtomic(filePath, 'generated content')

  expect(fs.lstatSync(filePath).isSymbolicLink()).toBe(false)
  expect(fs.readFileSync(referent, 'utf8')).toBe('user content')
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
