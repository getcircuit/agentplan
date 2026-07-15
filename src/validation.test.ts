import { expect, test } from 'vitest'

import { isPlainObject, parseJsonc } from './validation.ts'

test('parseJsonc rejects empty and comment-only documents', () => {
  expect(() => parseJsonc('')).toThrow(/ValueExpected/)
  expect(() => parseJsonc('// no config')).toThrow(/ValueExpected/)
})

test('isPlainObject accepts an object literal and a null-prototype bag', () => {
  expect(isPlainObject({})).toBe(true)
  expect(isPlainObject({ a: 1 })).toBe(true)
  expect(isPlainObject(Object.create(null) as object)).toBe(true)
})

test('isPlainObject rejects a Date so a datetime is never recursed into', () => {
  expect(isPlainObject(new Date())).toBe(false)
  // A subclass of Date (smol-toml materializes TOML datetimes as one) is excluded
  // by the same prototype check.
  class TomlDateLike extends Date {}
  expect(isPlainObject(new TomlDateLike())).toBe(false)
})

test('isPlainObject rejects arrays, class instances, and non-objects', () => {
  expect(isPlainObject([])).toBe(false)
  expect(isPlainObject([1, 2])).toBe(false)

  class Widget {}
  expect(isPlainObject(new Widget())).toBe(false)
  expect(isPlainObject(new Map())).toBe(false)

  expect(isPlainObject(null)).toBe(false)
  expect(isPlainObject(undefined)).toBe(false)
  expect(isPlainObject('str')).toBe(false)
  expect(isPlainObject(42)).toBe(false)
})
