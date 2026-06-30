/** Terminal capabilities derived from a write stream and the environment. */
export type TuiCapabilities = {
  isTty: boolean
  color: boolean
  interactive: boolean
  columns: number
}

/**
 * Detects what the given stream can do, so the TUI can pick between rich output
 * (color, spinners, redraws) and plain output (pipes, CI, dumb terminals).
 *
 * Precedence for `color`: `FORCE_COLOR` (any non-empty value) forces color on,
 * overriding everything else; otherwise `NO_COLOR` (any non-empty value) forces
 * it off; otherwise color follows whether the stream is a real TTY. This matches
 * the de-facto `FORCE_COLOR` > `NO_COLOR` > auto convention.
 */
export function detectCapabilities(
  stream: NodeJS.WriteStream,
): TuiCapabilities {
  const isTty = stream.isTTY === true
  const forceColor = Boolean(process.env.FORCE_COLOR)
  const noColor = Boolean(process.env.NO_COLOR)
  const color = forceColor || (isTty && !noColor)
  const interactive = isTty && color && !process.env.CI
  const columns = stream.columns ?? 80

  return { isTty, color, interactive, columns }
}
