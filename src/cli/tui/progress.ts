import type { TuiCapabilities } from './capabilities.ts'
import { createLiveLine } from './stream.ts'

/**
 * A single-line progress bar. Interactively it redraws a filled bar with a
 * percentage and byte counts; non-interactively it prints a start line and a
 * single completion line with no intermediate redraws.
 */
export type ProgressBar = {
  update(current: number, total?: number): void
  done(label?: string): void
}

const BAR_WIDTH = 10
const FILLED = '█'
const EMPTY = '░'

/**
 * Formats a byte count as a short human-readable string (e.g. `1.2 MB`). Uses
 * binary units and one decimal place above kilobytes.
 */
export function humanByteCount(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = Math.max(0, bytes)
  let unit = 0

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }

  const rounded = unit === 0 ? Math.round(value) : Math.round(value * 10) / 10

  return `${rounded} ${units[unit]}`
}

/**
 * Builds a {@link ProgressBar} over the given stream. When `caps.interactive` is
 * true it renders a clamped bar in place via a {@link LiveLine}; otherwise it
 * prints the start line once and a single completion line on `done`.
 */
export function createProgressBar(
  stream: NodeJS.WriteStream,
  caps: TuiCapabilities,
  label: string,
): ProgressBar {
  if (!caps.interactive) {
    stream.write(`${label}\n`)

    return {
      update() {},
      done(doneLabel) {
        stream.write(`${doneLabel ?? `${label} done`}\n`)
      },
    }
  }

  const line = createLiveLine(stream, caps)

  return {
    update(current, total) {
      const safeTotal = total !== undefined && total > 0 ? total : undefined
      const ratio =
        safeTotal === undefined
          ? 0
          : Math.min(1, Math.max(0, current / safeTotal))

      const filled = Math.round(ratio * BAR_WIDTH)
      const bar = FILLED.repeat(filled) + EMPTY.repeat(BAR_WIDTH - filled)
      const percent = `${Math.round(ratio * 100)}%`
      const counts =
        safeTotal === undefined
          ? humanByteCount(current)
          : `${humanByteCount(current)} / ${humanByteCount(safeTotal)}`

      const text = `${label} [${bar}] ${percent}  ${counts}`

      line.set(text.length > caps.columns ? text.slice(0, caps.columns) : text)
    },
    done(doneLabel) {
      line.commit(doneLabel ?? `${label} done`)
    },
  }
}
