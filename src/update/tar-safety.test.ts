import { expect, test } from 'vitest'
import {
  assertSafeTarEntries,
  checkTarEntries,
  checkTarEntryTypes,
} from './tar-safety.ts'

test('accepts a well-formed package/ listing', () => {
  const entries = [
    'package/',
    'package/package.json',
    'package/dist/cli.mjs',
    'package/dist/ui-dist/index.html',
  ]

  expect(checkTarEntries(entries)).toEqual({ ok: true })
})

test('tolerates blank lines and surrounding whitespace', () => {
  const entries = ['', '  package/package.json  ', '\tpackage/dist/cli.mjs', '']

  expect(checkTarEntries(entries).ok).toBe(true)
})

test('rejects an entry that escapes via ..', () => {
  const check = checkTarEntries(['package/package.json', 'package/../escape'])

  expect(check).toMatchObject({
    ok: false,
    reason: expect.stringContaining('..'),
  })
})

test('rejects a bare relative traversal entry', () => {
  expect(checkTarEntries(['../escape']).ok).toBe(false)
})

test('rejects an absolute path entry', () => {
  const check = checkTarEntries(['package/ok', '/etc/passwd'])

  expect(check).toMatchObject({ ok: false, reason: 'absolute path' })
})

test('rejects an entry outside package/', () => {
  const check = checkTarEntries(['package/ok', 'other/thing'])

  expect(check).toMatchObject({
    ok: false,
    reason: expect.stringContaining('package/'),
  })
})

test('rejects a listing with no package/ entries at all', () => {
  expect(checkTarEntries(['', '   ']).ok).toBe(false)
})

test('checkTarEntryTypes accepts regular files and directories', () => {
  // bsdtar verbose lines: a directory and two regular files.
  const verbose = [
    'drwxr-xr-x  0 user staff  0 Jun 30 16:48 package/',
    '-rw-r--r--  0 user staff  3 Jun 30 16:48 package/package.json',
    '-rw-r--r--  0 user staff  4 Jun 30 16:48 package/dist/cli.mjs',
  ]

  expect(checkTarEntryTypes(verbose)).toEqual({ ok: true })
})

test('checkTarEntryTypes rejects a symlink entry (bsdtar format)', () => {
  const verbose = [
    'drwxr-xr-x  0 user staff  0 Jun 30 16:48 package/',
    'lrwxr-xr-x  0 user staff  0 Jun 30 16:48 package/evil-link -> /etc/passwd',
    '-rw-r--r--  0 user staff  3 Jun 30 16:48 package/package.json',
  ]

  expect(checkTarEntryTypes(verbose)).toMatchObject({
    ok: false,
    reason: 'symlink entry',
  })
})

test('checkTarEntryTypes rejects a symlink entry (GNU tar format)', () => {
  // GNU tar uses owner/group as one column; the leading mode char is the same.
  const verbose = [
    'drwxr-xr-x user/group        0 2026-06-30 16:48 package/',
    'lrwxrwxrwx user/group        0 2026-06-30 16:48 package/evil-link -> /etc/passwd',
  ]

  expect(checkTarEntryTypes(verbose)).toMatchObject({
    ok: false,
    reason: 'symlink entry',
  })
})

test('checkTarEntryTypes rejects a hardlink, device, and fifo entry', () => {
  expect(
    checkTarEntryTypes(['hrw-r--r-- 0 u g 0 d t package/hard']),
  ).toMatchObject({ ok: false, reason: 'hardlink entry' })
  expect(
    checkTarEntryTypes(['crw-r--r-- 0 u g 0 d t package/dev']),
  ).toMatchObject({ ok: false, reason: 'device entry' })
  expect(
    checkTarEntryTypes(['prw-r--r-- 0 u g 0 d t package/pipe']),
  ).toMatchObject({ ok: false, reason: 'fifo entry' })
})

test('checkTarEntryTypes tolerates blank and leading-whitespace lines', () => {
  const verbose = ['', '  -rw-r--r-- 0 u g 3 d t package/package.json', '']

  expect(checkTarEntryTypes(verbose).ok).toBe(true)
})

test('assertSafeTarEntries throws on an escaping name and names it', () => {
  expect(() =>
    assertSafeTarEntries(['package/ok', 'package/../escape'], []),
  ).toThrow(/package\/\.\.\/escape/)
})

test('assertSafeTarEntries throws on a symlink type entry', () => {
  expect(() =>
    assertSafeTarEntries(
      ['package/', 'package/evil-link'],
      [
        'drwxr-xr-x  0 u g 0 d t package/',
        'lrwxr-xr-x  0 u g 0 d t package/evil-link -> /etc/passwd',
      ],
    ),
  ).toThrow(/symlink entry/)
})

test('assertSafeTarEntries wraps the failure in a caller error type', () => {
  class Wrapped extends Error {}

  expect(() =>
    assertSafeTarEntries(['/abs'], [], (message) => new Wrapped(message)),
  ).toThrow(Wrapped)
})

test('assertSafeTarEntries is silent on a safe listing of both kinds', () => {
  expect(() =>
    assertSafeTarEntries(
      ['package/', 'package/dist/cli.mjs'],
      [
        'drwxr-xr-x  0 u g 0 d t package/',
        '-rw-r--r--  0 u g 4 d t package/dist/cli.mjs',
      ],
    ),
  ).not.toThrow()
})
