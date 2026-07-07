import { expect, test } from 'vitest'

import { canonicalValue, hashCanonicalValue } from './canonical-value.ts'

test('sorts object keys at the top level so key order never changes the hash', () => {
  expect(canonicalValue({ b: 1, a: 2 })).toBe(canonicalValue({ a: 2, b: 1 }))
  expect(hashCanonicalValue({ b: 1, a: 2 })).toBe(
    hashCanonicalValue({ a: 2, b: 1 }),
  )
})

test('sorts object keys at every depth', () => {
  const left = { outer: { z: 1, a: { y: 2, b: 3 } } }
  const right = { outer: { a: { b: 3, y: 2 }, z: 1 } }
  expect(canonicalValue(left)).toBe(canonicalValue(right))
})

test('preserves array order (arrays are semantic, not sorted)', () => {
  expect(canonicalValue([1, 2, 3])).not.toBe(canonicalValue([3, 2, 1]))
  expect(canonicalValue(['a', 'b'])).toBe(canonicalValue(['a', 'b']))
})

test('normalizes number spellings so equal numbers collapse to one hash', () => {
  // Different source spellings of the same number are one value: 100, 1e2, and
  // 100.0 all canonicalize to "100". Written via parse so the formatter cannot
  // fold the literals away before the test runs.
  const spellings = [JSON.parse('100'), JSON.parse('1e2'), JSON.parse('100.0')]
  const [first, ...rest] = spellings.map(canonicalValue)
  expect(first).toBe('100')
  for (const other of rest) expect(other).toBe(first)
  expect(hashCanonicalValue(JSON.parse('1e2'))).toBe(hashCanonicalValue(100))
  // A different numeric value must still differ.
  expect(canonicalValue(1)).not.toBe(canonicalValue(2))
})

test('distinguishes a numeric string from the number it looks like', () => {
  // Semantic types differ: "1" is a string value, 1 is a number.
  expect(canonicalValue('1')).not.toBe(canonicalValue(1))
})

test('null, true, and false render as their literals', () => {
  expect(canonicalValue(null)).toBe('null')
  expect(canonicalValue(true)).toBe('true')
  expect(canonicalValue(false)).toBe('false')
})

test('treats undefined and non-JSON values as null so it is total', () => {
  expect(canonicalValue(undefined)).toBe('null')
  expect(canonicalValue(Number.NaN)).toBe('null')
  expect(canonicalValue(Number.POSITIVE_INFINITY)).toBe('null')
})

test('a nested MCP-server-shaped value hashes identically regardless of source formatting', () => {
  // The realistic case the proof chain depends on: a harness re-serialized the
  // entry with reordered keys and different-but-equal numbers. The hash must not
  // move.
  const authored = {
    type: 'local',
    enabled: true,
    command: ['node', 'server.js'],
    environment: { PORT: '3000', TOKEN: '${TOKEN}' },
  }
  const reserialized = {
    environment: { TOKEN: '${TOKEN}', PORT: '3000' },
    command: ['node', 'server.js'],
    enabled: true,
    type: 'local',
  }
  expect(hashCanonicalValue(authored)).toBe(hashCanonicalValue(reserialized))
})

test('a changed nested value changes the hash', () => {
  const base = { env: { A: '1' } }
  const changed = { env: { A: '2' } }
  expect(hashCanonicalValue(base)).not.toBe(hashCanonicalValue(changed))
})

test('an empty object and an empty array do not collide', () => {
  expect(canonicalValue({})).not.toBe(canonicalValue([]))
})

test('reads only own enumerable keys, never inherited ones', () => {
  // A parsed value must canonicalize by its own data alone. Inherited
  // properties (whether from a crafted prototype or Object.prototype itself)
  // are not part of the value and must not reach the hash.
  const withInherited = Object.create({ inherited: 'ghost' }) as Record<
    string,
    unknown
  >
  withInherited.own = 1
  expect(canonicalValue(withInherited)).toBe('{"own":1}')
})

test('a null-prototype object with an own __proto__ key hashes it as data', () => {
  // The JSONC strategy materializes parsed objects with a null prototype so a
  // member literally named __proto__ is an ordinary own key. Canonicalization
  // must include it — dropping it would collapse two different configs onto one
  // hash (a false ownership proof).
  const value = Object.create(null) as Record<string, unknown>
  value.url = 'u'
  value['__proto__'] = { x: 1 }
  expect(canonicalValue(value)).toBe('{"__proto__":{"x":1},"url":"u"}')
  expect(hashCanonicalValue(value)).not.toBe(hashCanonicalValue({ url: 'u' }))
})

test('two different dates hash apart; the same instant hashes together', () => {
  // A Date has no enumerable keys, so the generic object branch would collapse
  // every date to `{}` — two different datetimes proving identically. Dates
  // canonicalize by their instant instead. TOML datetimes reach here as
  // smol-toml's TomlDate (a Date subclass), so plain Date coverage covers both.
  const a = new Date('2024-01-02T00:00:00Z')
  const b = new Date('2025-02-03T00:00:00Z')
  const aAgain = new Date('2024-01-02T00:00:00.000Z')

  expect(canonicalValue(a)).toBe('"2024-01-02T00:00:00.000Z"')
  expect(hashCanonicalValue(a)).not.toBe(hashCanonicalValue(b))
  expect(hashCanonicalValue(a)).toBe(hashCanonicalValue(aAgain))
  // Never the empty-object collapse.
  expect(canonicalValue(a)).not.toBe('{}')
})

test('an invalid date degrades to null so canonicalization stays total', () => {
  expect(canonicalValue(new Date(Number.NaN))).toBe('null')
})
