import { expect, test } from 'vitest'

import type { TuiCapabilities } from './capabilities.ts'
import { makeStyler } from './style.ts'

function caps(color: boolean): TuiCapabilities {
  return { isTty: color, color, interactive: color, columns: 80 }
}

test('passes text through unchanged when color is off', () => {
  const style = makeStyler(caps(false))

  expect(style('hello', 'red', 'bold')).toBe('hello')
})

test('wraps text in ANSI codes when color is on', () => {
  const style = makeStyler(caps(true))
  const styled = style('hello', 'red')

  expect(styled).not.toBe('hello')
  expect(styled).toContain('hello')
  // styleText emits the SGR escape sequence introducer.
  expect(styled).toContain('[')
})

test('returns the bare text when no styles are given even with color on', () => {
  const style = makeStyler(caps(true))

  expect(style('hello')).toBe('hello')
})
