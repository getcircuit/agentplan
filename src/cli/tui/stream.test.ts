import { expect, test } from 'vitest'

import type { TuiCapabilities } from './capabilities.ts'
import { createLiveLine } from './stream.ts'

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

test('non-interactive set() writes nothing and only commit() emits a line', () => {
  const stream = fakeStream()
  const line = createLiveLine(stream, caps(false))

  line.set('drawing')
  expect(stream.written).toEqual([])

  line.commit('final')
  expect(stream.written).toEqual(['final\n'])
})

test('interactive set() emits redraw escapes without a newline', () => {
  const stream = fakeStream()
  const line = createLiveLine(stream, caps(true))

  line.set('frame')

  const output = stream.written.join('')

  // readline clearLine/cursorTo emit CSI escape sequences before the text.
  expect(output).toContain('\x1b[')
  expect(output).toContain('frame')
  expect(output.endsWith('\n')).toBe(false)
})

test('interactive commit() ends the line with a newline', () => {
  const stream = fakeStream()
  const line = createLiveLine(stream, caps(true))

  line.commit('done')

  expect(stream.written.join('')).toContain('done\n')
})
