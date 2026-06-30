import { afterEach, beforeEach, expect, test } from 'vitest'

import { createTui } from './index.ts'

type FakeStream = NodeJS.WriteStream & { written: string[] }

function fakeStream(isTTY: boolean): FakeStream {
  const written: string[] = []
  const stream = {
    written,
    isTTY,
    columns: 80,
    write(chunk: string) {
      written.push(chunk)

      return true
    },
  }

  return stream as unknown as FakeStream
}

const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = ['NO_COLOR', 'FORCE_COLOR', 'CI'] as const

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = savedEnv[key]
    }
  }
})

test('createTui assembles capabilities and every factory', () => {
  const tui = createTui(fakeStream(false))

  expect(tui.caps.interactive).toBe(false)
  expect(typeof tui.spinner().start).toBe('function')
  expect(typeof tui.progress('x').update).toBe('function')
  expect(typeof tui.task('x').start).toBe('function')
  expect(typeof tui.liveLine().commit).toBe('function')
})

test('non-interactive log writes to the bound stream, never stdout', () => {
  const stream = fakeStream(false)
  const tui = createTui(stream)
  const stdout: string[] = []
  const original = console.log

  console.log = (msg: string) => {
    stdout.push(msg)
  }

  try {
    tui.log('hello')
  } finally {
    console.log = original
  }

  // The status line lands on the tui's own stream (stderr), honoring the
  // "TUI status → stderr" contract, and never leaks onto stdout.
  expect(stream.written.join('')).toContain('hello\n')
  expect(stdout).toEqual([])
})

test('interactive log commits a line to the stream', () => {
  const stream = fakeStream(true)
  const tui = createTui(stream)

  tui.log('hello')

  expect(stream.written.join('')).toContain('hello\n')
})
