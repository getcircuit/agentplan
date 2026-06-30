import type { TuiCapabilities } from './capabilities.ts'
import { makeStyler } from './style.ts'
import { createSpinner } from './spinner.ts'
import type { Spinner } from './spinner.ts'

/** The four status markers a task can resolve to. */
export type Marks = {
  ok: string
  fail: string
  skip: string
  info: string
}

/** Default Unicode status markers. */
export const MARK: Marks = { ok: '✓', fail: '✗', skip: '–', info: '·' }

/** ASCII status markers for terminals without Unicode glyph support. All < 0x80. */
const MARK_ASCII: Marks = { ok: '+', fail: 'x', skip: '-', info: '*' }

/**
 * The status marks for the given capabilities. Unicode when color is on, ASCII
 * otherwise (a simple proxy for "this terminal probably renders glyphs").
 */
export function marks(caps: TuiCapabilities): Marks {
  return caps.color ? MARK : MARK_ASCII
}

/**
 * The slice of the TUI facade the task helpers depend on: a stream to write the
 * final marker line and the capabilities that drive the spinner and styling.
 */
export type TaskDeps = {
  stream: NodeJS.WriteStream
  caps: TuiCapabilities
}

/**
 * A single labeled unit of work. `start` shows a spinner; the terminal calls
 * resolve it to a marked final line.
 */
export type Task = {
  start(): void
  succeed(detail?: string): void
  fail(detail?: string): void
  skip(reason?: string): void
}

function detailLabel(label: string, detail?: string): string {
  return detail === undefined ? label : `${label} ${detail}`
}

/**
 * Builds a {@link Task} for `label` over the given deps. It wraps a spinner for
 * the active phase and commits a marked line (✓/✗/–) on completion. `skip`
 * stops the spinner and prints a skip marker without running the work.
 */
export function task(deps: TaskDeps, label: string): Task {
  const { stream, caps } = deps
  const style = makeStyler(caps)
  const mark = marks(caps)
  const spinner: Spinner = createSpinner(stream, caps)

  return {
    start() {
      spinner.start(label)
    },
    succeed(detail) {
      spinner.stop()
      stream.write(`${style(mark.ok, 'green')} ${detailLabel(label, detail)}\n`)
    },
    fail(detail) {
      spinner.stop()
      stream.write(`${style(mark.fail, 'red')} ${detailLabel(label, detail)}\n`)
    },
    skip(reason) {
      spinner.stop()
      stream.write(`${style(mark.skip, 'dim')} ${detailLabel(label, reason)}\n`)
    },
  }
}

/**
 * Runs `fn` under a spinner: starts it, awaits the result, then succeeds. On a
 * thrown error it fails the spinner and rethrows, so callers see the original
 * error.
 */
export async function withSpinner<T>(
  deps: TaskDeps,
  label: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  const spinner = createSpinner(deps.stream, deps.caps)

  spinner.start(label)

  try {
    const result = await fn()

    spinner.succeed(label)

    return result
  } catch (error) {
    spinner.fail(label)
    throw error
  }
}
