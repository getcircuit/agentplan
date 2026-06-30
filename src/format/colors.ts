import { detectCapabilities } from '../cli/tui/capabilities.ts'
import { makeStyler } from '../cli/tui/style.ts'
import type { Style } from '../cli/tui/style.ts'

/** A styler argument: a single style or an array of styles. */
export type StyleTextStyle = Style | Style[]

/**
 * Wraps {@link makeStyler} so the format renderers can keep their
 * `(text, style)` call shape. Capabilities are detected per call because tests
 * (and callers) may flip `process.env` or the stream's TTY state between calls;
 * detection is cheap (no allocation beyond a small object), so memoization would
 * only trade testability for nothing.
 */
function colorFor(
  stream: NodeJS.WriteStream,
  text: string,
  code: StyleTextStyle,
): string {
  const style = makeStyler(detectCapabilities(stream))

  return Array.isArray(code) ? style(text, ...code) : style(text, code)
}

/**
 * Colors text for stderr, honoring `FORCE_COLOR` > `NO_COLOR` > TTY auto via the
 * shared capability detection.
 */
export function stderrColor(text: string, code: StyleTextStyle): string {
  return colorFor(process.stderr, text, code)
}

/**
 * Colors text for stdout, honoring `FORCE_COLOR` > `NO_COLOR` > TTY auto via the
 * shared capability detection. Piped (non-TTY) stdout emits no ANSI.
 */
export function stdoutColor(text: string, code: StyleTextStyle): string {
  return colorFor(process.stdout, text, code)
}
