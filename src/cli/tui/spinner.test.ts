import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { TuiCapabilities } from './capabilities.ts'
import { createSpinner } from './spinner.ts'

type FakeStream = NodeJS.WriteStream & { written: string[] }

function fakeStream(): FakeStream {
  const written: string[] = []
  const stream = {
    written,
    isTTY: true,
    columns: 80,
    write(chunk: string) {
      written.push(chunk)

      return true
    },
  }

  return stream as unknown as FakeStream
}

function caps(interactive: boolean): TuiCapabilities {
  return {
    isTty: interactive,
    color: interactive,
    interactive,
    columns: 80,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('interactive spinner clears its interval after succeed', () => {
  const stream = fakeStream()
  const spinner = createSpinner(stream, caps(true))

  spinner.start('building')
  expect(vi.getTimerCount()).toBe(1)

  spinner.succeed('built')
  expect(vi.getTimerCount()).toBe(0)
  expect(stream.written.join('')).toContain('built')
})

test('interactive spinner clears its interval after fail', () => {
  const stream = fakeStream()
  const spinner = createSpinner(stream, caps(true))

  spinner.start('building')
  spinner.fail('broke')

  expect(vi.getTimerCount()).toBe(0)
  expect(stream.written.join('')).toContain('broke')
})

test('interactive spinner clears its interval after stop', () => {
  const stream = fakeStream()
  const spinner = createSpinner(stream, caps(true))

  spinner.start('building')
  spinner.stop()

  expect(vi.getTimerCount()).toBe(0)
})

test('non-interactive spinner prints one plain line per step and no timer', () => {
  const stream = fakeStream()
  const spinner = createSpinner(stream, caps(false))

  spinner.start('step one')
  spinner.update('step two')
  spinner.succeed('all done')

  expect(vi.getTimerCount()).toBe(0)
  expect(stream.written).toEqual(['step one\n', 'step two\n', '✓ all done\n'])
})
