import { expect, test } from 'vitest'

import type { TuiCapabilities } from './capabilities.ts'
import { createProgressBar, humanByteCount } from './progress.ts'

type FakeStream = NodeJS.WriteStream & { written: string[] }

function fakeStream(columns = 80): FakeStream {
  const written: string[] = []
  const stream = {
    written,
    isTTY: true,
    columns,
    write(chunk: string) {
      written.push(chunk)

      return true
    },
  }

  return stream as unknown as FakeStream
}

function caps(interactive: boolean, columns = 80): TuiCapabilities {
  return {
    isTty: interactive,
    color: interactive,
    interactive,
    columns,
  }
}

test('humanByteCount scales through binary units', () => {
  expect(humanByteCount(512)).toBe('512 B')
  expect(humanByteCount(1024)).toBe('1 KB')
  expect(humanByteCount(1_258_291)).toBe('1.2 MB')
})

test('interactive progress renders a clamped percentage', () => {
  const stream = fakeStream()
  const bar = createProgressBar(stream, caps(true), 'fetch')

  bar.update(50, 100)

  const output = stream.written.join('')

  expect(output).toContain('50%')
  expect(output).toContain('fetch')
})

test('interactive progress clamps the line to the column width', () => {
  const stream = fakeStream(20)
  const bar = createProgressBar(
    stream,
    caps(true, 20),
    'downloading-a-big-file',
  )

  bar.update(1, 2)

  const line = stream.written.join('').replace(/\[[0-9;]*[A-Za-z]/g, '')

  expect(line.length).toBeLessThanOrEqual(20)
})

test('progress never overflows past 100% even when current exceeds total', () => {
  const stream = fakeStream()
  const bar = createProgressBar(stream, caps(true), 'fetch')

  bar.update(150, 100)

  expect(stream.written.join('')).toContain('100%')
})

test('non-interactive progress prints a start line and a single done line', () => {
  const stream = fakeStream()
  const bar = createProgressBar(stream, caps(false), 'fetch')

  bar.update(1, 10)
  bar.update(5, 10)
  bar.done('fetched')

  expect(stream.written).toEqual(['fetch\n', 'fetched\n'])
})
