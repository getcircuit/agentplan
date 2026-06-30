import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { buildContext } from './context.ts'

const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = ['NO_COLOR', 'FORCE_COLOR', 'CI'] as const

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  vi.restoreAllMocks()

  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = savedEnv[key]
    }
  }
})

test('buildContext attaches a tui facade', () => {
  const ctx = buildContext({ flags: {}, positionals: [], format: undefined })

  expect(typeof ctx.tui.withSpinner).toBe('function')
  expect(typeof ctx.tui.task).toBe('function')
  expect(typeof ctx.tui.log).toBe('function')
  expect(typeof ctx.tui.style).toBe('function')
})

test('a non-TTY stderr yields a non-interactive facade', () => {
  // The tui is bound to process.stderr, which under the test runner (and in CI
  // and pipes) is not a real TTY, so the facade must report it cannot draw
  // spinners or redraws and primitives degrade to plain lines.
  expect(process.stderr.isTTY).not.toBe(true)

  const ctx = buildContext({ flags: {}, positionals: [], format: undefined })

  expect(ctx.tui.caps.interactive).toBe(false)
  expect(ctx.tui.stream).toBe(process.stderr)
})

test('building a context writes nothing to stdout', () => {
  const writeStdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)

  buildContext({ flags: {}, positionals: [], format: undefined })

  expect(writeStdout).not.toHaveBeenCalled()
})
