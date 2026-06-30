import { styleText } from 'node:util'

import type { TuiCapabilities } from './capabilities.ts'

/** A single text style the TUI styler accepts. Each name maps 1:1 to a `styleText` format. */
export type Style =
  | 'bold'
  | 'dim'
  | 'red'
  | 'green'
  | 'yellow'
  | 'cyan'
  | 'blue'

/**
 * Builds a styler bound to the given capabilities. When `caps.color` is false the
 * styler is an identity passthrough; when true it wraps text via `node:util`
 * `styleText`. This is the single capability-driven entry point for colored output.
 */
export function makeStyler(
  caps: TuiCapabilities,
): (text: string, ...styles: Style[]) => string {
  if (!caps.color) {
    return (text) => text
  }

  return (text, ...styles) =>
    styles.length === 0
      ? text
      : styleText(styles, text, { validateStream: false })
}
