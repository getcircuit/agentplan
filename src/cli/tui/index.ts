import { detectCapabilities } from './capabilities.ts'
import type { TuiCapabilities } from './capabilities.ts'
import { createProgressBar } from './progress.ts'
import type { ProgressBar } from './progress.ts'
import { createSpinner } from './spinner.ts'
import type { Spinner } from './spinner.ts'
import { makeStyler } from './style.ts'
import type { Style } from './style.ts'
import { createLiveLine } from './stream.ts'
import type { LiveLine } from './stream.ts'
import { task, withSpinner } from './task.ts'
import type { Task } from './task.ts'

/**
 * The assembled TUI facade: capabilities, a styler, and factories for every
 * primitive, all bound to one stream. Callers get a single object instead of
 * threading `stream` and `caps` through every call.
 */
export type Tui = {
  stream: NodeJS.WriteStream
  caps: TuiCapabilities
  style: (text: string, ...styles: Style[]) => string
  liveLine(): LiveLine
  spinner(): Spinner
  progress(label: string): ProgressBar
  task(label: string): Task
  withSpinner<T>(label: string, fn: () => Promise<T> | T): Promise<T>
  /**
   * A `log`-shaped sink existing flows can adopt without changing signatures:
   * interactively it commits a line via a {@link LiveLine}; otherwise it writes
   * to the tui's own stream (stderr), honoring the "TUI status → stderr"
   * contract rather than leaking onto stdout.
   */
  log: (msg: string) => void
}

/**
 * Assembles a {@link Tui} for the given stream by detecting its capabilities and
 * binding a styler plus every primitive factory to it.
 */
export function createTui(stream: NodeJS.WriteStream): Tui {
  const caps = detectCapabilities(stream)
  const style = makeStyler(caps)
  const logLine = caps.interactive ? createLiveLine(stream, caps) : undefined

  return {
    stream,
    caps,
    style,
    liveLine: () => createLiveLine(stream, caps),
    spinner: () => createSpinner(stream, caps),
    progress: (label) => createProgressBar(stream, caps, label),
    task: (label) => task({ stream, caps }, label),
    withSpinner: (label, fn) => withSpinner({ stream, caps }, label, fn),
    log:
      logLine === undefined
        ? (msg) => {
            stream.write(`${msg}\n`)
          }
        : (msg) => {
            logLine.commit(msg)
          },
  }
}

/**
 * Runs one labeled step of a long command, so a failure is attributed to the
 * named step instead of a bare throw after silence.
 *
 * With an interactive Tui the step animates a spinner that commits a single
 * `✓ label` line on success or `✗ label` on failure, then rethrows. With a
 * non-interactive Tui it writes one plain `label` line to the Tui's stream
 * before running. With no Tui it passes the label to `log` when one is given,
 * and otherwise runs silently, leaving the caller in charge of output.
 */
export async function runStep<T>(
  output: { tui?: Tui; log?: (message: string) => void },
  label: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  if (output.tui?.caps.interactive) {
    return output.tui.withSpinner(label, fn)
  }

  if (output.tui) {
    output.tui.stream.write(`${label}\n`)
  } else {
    output.log?.(label)
  }

  return fn()
}
