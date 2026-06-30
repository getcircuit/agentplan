import { expect, test } from 'vitest'
import { assertSafeTarEntries, checkTarEntries } from './tar-safety.ts'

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

test('assertSafeTarEntries throws on an escaping entry and names it', () => {
  expect(() =>
    assertSafeTarEntries(['package/ok', 'package/../escape']),
  ).toThrow(/package\/\.\.\/escape/)
})

test('assertSafeTarEntries wraps the failure in a caller error type', () => {
  class Wrapped extends Error {}
  expect(() =>
    assertSafeTarEntries(['/abs'], (message) => new Wrapped(message)),
  ).toThrow(Wrapped)
})

test('assertSafeTarEntries is silent on a safe listing', () => {
  expect(() =>
    assertSafeTarEntries(['package/', 'package/dist/cli.mjs']),
  ).not.toThrow()
})
