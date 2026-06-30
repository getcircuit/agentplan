import { expect, test } from 'vitest'

import type { TuiCapabilities } from './capabilities.ts'
import { marks, task, withSpinner } from './task.ts'

type FakeStream = NodeJS.WriteStream & { written: string[] }

function fakeStream(): FakeStream {
  const written: string[] = []
  const stream = {
    written,
    isTTY: false,
    columns: 80,
    write(chunk: string) {
      written.push(chunk)

      return true
    },
  }

  return stream as unknown as FakeStream
}

function caps(color: boolean): TuiCapabilities {
  // non-interactive so the spinner takes the deterministic plain-line path.
  return { isTty: false, color, interactive: false, columns: 80 }
}

test('marks use unicode glyphs with color and ascii without', () => {
  expect(marks(caps(true)).ok).toBe('✓')
  expect(marks(caps(false)).ok).toBe('+')
  expect(marks(caps(false)).fail).toBe('x')
  // The fallback set must stay genuinely ASCII (every glyph < 0x80) so it
  // renders on terminals without Unicode glyph support.
  for (const glyph of Object.values(marks(caps(false)))) {
    expect(glyph.charCodeAt(0)).toBeLessThan(0x80)
  }
})

test('task.succeed commits the ok mark and label with detail', () => {
  const stream = fakeStream()
  const t = task({ stream, caps: caps(false) }, 'compile')

  t.start()
  t.succeed('2 files')

  expect(stream.written).toContain('+ compile 2 files\n')
})

test('task.skip commits the skip mark and reason', () => {
  const stream = fakeStream()
  const t = task({ stream, caps: caps(false) }, 'vendor')

  t.start()
  t.skip('unchanged')

  expect(stream.written).toContain('- vendor unchanged\n')
})

test('withSpinner succeeds and returns the result', async () => {
  const stream = fakeStream()

  const result = await withSpinner(
    { stream, caps: caps(false) },
    'work',
    () => 42,
  )

  expect(result).toBe(42)
  expect(stream.written.join('')).toContain('✓ work')
})

test('withSpinner fails and rethrows on a thrown error', async () => {
  const stream = fakeStream()
  const boom = new Error('boom')

  await expect(
    withSpinner({ stream, caps: caps(false) }, 'work', () => {
      throw boom
    }),
  ).rejects.toBe(boom)

  expect(stream.written.join('')).toContain('✗ work')
})
