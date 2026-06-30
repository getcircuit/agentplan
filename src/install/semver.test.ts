import { expect, test } from 'vitest'
import { compareSemver, isSemverString, parseSemver } from './semver.ts'

test('isSemverString accepts supported release versions', () => {
  for (const value of [
    '0.0.0',
    '1.2.3',
    'v1.2.3',
    '1.0.0-rc.1',
    '1.2.3+build.5',
    '10.20.30',
  ]) {
    expect(isSemverString(value), value).toBe(true)
  }
})

test('isSemverString rejects malformed versions', () => {
  for (const value of [
    '',
    '1.2',
    '1.2.3.4',
    '01.2.3',
    'x.y.z',
    'v1',
    '1.2.3-',
  ]) {
    expect(isSemverString(value), value).toBe(false)
  }
})

test('parseSemver splits parts and prerelease, null on invalid', () => {
  expect(parseSemver('1.2.3')).toEqual({
    major: '1',
    minor: '2',
    patch: '3',
    prerelease: [],
  })
  expect(parseSemver('v2.0.0-rc.1')).toEqual({
    major: '2',
    minor: '0',
    patch: '0',
    prerelease: ['rc', '1'],
  })
  expect(parseSemver('nope')).toBeNull()
})

test('compareSemver orders by major, then minor, then patch', () => {
  expect(compareSemver('1.0.0', '1.0.1')).toBeLessThan(0)
  expect(compareSemver('1.2.0', '1.1.9')).toBeGreaterThan(0)
  expect(compareSemver('2.0.0', '1.9.9')).toBeGreaterThan(0)
  expect(compareSemver('1.2.3', '1.2.3')).toBe(0)
  // A leading v is accepted and does not change ordering.
  expect(compareSemver('v1.2.3', '1.2.3')).toBe(0)
})

test('compareSemver ranks a prerelease below its release', () => {
  expect(compareSemver('1.0.0-rc.1', '1.0.0')).toBeLessThan(0)
  expect(compareSemver('1.0.0', '1.0.0-rc.1')).toBeGreaterThan(0)
})

test('compareSemver compares prerelease identifiers, numeric parts numerically', () => {
  expect(compareSemver('1.0.0-alpha', '1.0.0-beta')).toBeLessThan(0)
  // Numeric identifiers compare as numbers, so rc.2 precedes rc.10.
  expect(compareSemver('1.0.0-rc.2', '1.0.0-rc.10')).toBeLessThan(0)
  // A shorter prerelease set precedes a longer one with the same prefix.
  expect(compareSemver('1.0.0-alpha', '1.0.0-alpha.1')).toBeLessThan(0)
})

test('compareSemver returns null when either version is invalid', () => {
  expect(compareSemver('1.0.0', 'bad')).toBeNull()
  expect(compareSemver('bad', '1.0.0')).toBeNull()
})
