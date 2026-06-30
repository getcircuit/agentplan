import { afterEach, beforeEach, expect, test } from 'vitest'

import { detectCapabilities } from './capabilities.ts'

type FakeStream = { isTTY?: boolean; columns?: number }

function fakeStream(overrides: FakeStream = {}): NodeJS.WriteStream {
  return overrides as NodeJS.WriteStream
}

const COLOR_ENV_KEYS = ['NO_COLOR', 'FORCE_COLOR', 'CI'] as const

const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const key of COLOR_ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  for (const key of COLOR_ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = savedEnv[key]
    }
  }
})

test('a TTY with a clean environment gets color and interactivity', () => {
  const caps = detectCapabilities(fakeStream({ isTTY: true, columns: 120 }))

  expect(caps).toEqual({
    isTty: true,
    color: true,
    interactive: true,
    columns: 120,
  })
})

test('a non-TTY stream is plain and non-interactive', () => {
  const caps = detectCapabilities(fakeStream({ isTTY: false }))

  expect(caps.isTty).toBe(false)
  expect(caps.color).toBe(false)
  expect(caps.interactive).toBe(false)
})

test('NO_COLOR disables color on a TTY', () => {
  process.env.NO_COLOR = '1'

  const caps = detectCapabilities(fakeStream({ isTTY: true }))

  expect(caps.color).toBe(false)
  expect(caps.interactive).toBe(false)
})

test('FORCE_COLOR forces color even off a TTY and even with NO_COLOR set', () => {
  process.env.FORCE_COLOR = '1'
  process.env.NO_COLOR = '1'

  const caps = detectCapabilities(fakeStream({ isTTY: false }))

  expect(caps.color).toBe(true)
  // interactive still requires a real TTY, so forcing color does not force redraw.
  expect(caps.interactive).toBe(false)
})

test('CI gates interactivity even when color is on', () => {
  process.env.CI = 'true'

  const caps = detectCapabilities(fakeStream({ isTTY: true }))

  expect(caps.color).toBe(true)
  expect(caps.interactive).toBe(false)
})

test('columns falls back to 80 when the stream reports none', () => {
  const caps = detectCapabilities(fakeStream({ isTTY: true }))

  expect(caps.columns).toBe(80)
})
