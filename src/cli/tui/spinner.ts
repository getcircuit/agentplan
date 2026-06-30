import type { TuiCapabilities } from './capabilities.ts'
import { makeStyler } from './style.ts'
import { createLiveLine } from './stream.ts'

/**
 * A single-line progress indicator. Interactively it animates braille frames in
 * place; non-interactively each call prints one plain committed line.
 */
export type Spinner = {
  start(label: string): void
  update(label: string): void
  succeed(label?: string): void
  fail(label?: string): void
  stop(): void
}

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const FRAME_INTERVAL_MS = 80

/**
 * Builds a {@link Spinner} over the given stream. When `caps.interactive` is
 * true it redraws braille frames on a timer via a {@link LiveLine}; otherwise it
 * falls back to one committed plain line per call, matching the existing
 * one-line-per-step cadence.
 *
 * ponytail: one active spinner per stream, no nesting — concurrent spinners on
 * the same TTY would fight over the cursor. Callers must finish one before
 * starting the next.
 */
export function createSpinner(
  stream: NodeJS.WriteStream,
  caps: TuiCapabilities,
): Spinner {
  const style = makeStyler(caps)

  if (!caps.interactive) {
    return {
      start(label) {
        stream.write(`${label}\n`)
      },
      update(label) {
        stream.write(`${label}\n`)
      },
      succeed(label) {
        stream.write(`${style('✓', 'green')} ${label ?? ''}\n`)
      },
      fail(label) {
        stream.write(`${style('✗', 'red')} ${label ?? ''}\n`)
      },
      stop() {},
    }
  }

  const line = createLiveLine(stream, caps)
  let label = ''
  let frame = 0
  let timer: NodeJS.Timeout | undefined

  const render = () => {
    line.set(`${style(FRAMES[frame], 'cyan')} ${label}`)
    frame = (frame + 1) % FRAMES.length
  }

  const clearTimer = () => {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }

  const begin = (next: string) => {
    label = next
    if (timer === undefined) {
      render()
      timer = setInterval(render, FRAME_INTERVAL_MS)
      timer.unref?.()
    }
  }

  return {
    start(next) {
      begin(next)
    },
    update(next) {
      label = next
    },
    succeed(next) {
      clearTimer()
      line.commit(`${style('✓', 'green')} ${next ?? label}`)
    },
    fail(next) {
      clearTimer()
      line.commit(`${style('✗', 'red')} ${next ?? label}`)
    },
    stop() {
      clearTimer()
    },
  }
}
