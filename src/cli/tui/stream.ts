import { clearLine, cursorTo } from 'node:readline'

import type { TuiCapabilities } from './capabilities.ts'

/**
 * A single redrawable output line. `set` replaces the current line in place
 * (no newline) so callers can animate; `commit` writes a final line and lets
 * the cursor advance.
 */
export type LiveLine = {
  set(text: string): void
  commit(text: string): void
}

/**
 * Builds a {@link LiveLine} over the given stream. When `caps.interactive` is
 * true, `set` clears and rewrites the current line in place; otherwise `set` is
 * a no-op and only `commit` emits a line, which is the plain-lines fallback for
 * pipes, CI, and dumb terminals.
 */
export function createLiveLine(
  stream: NodeJS.WriteStream,
  caps: TuiCapabilities,
): LiveLine {
  if (!caps.interactive) {
    return {
      set() {},
      commit(text) {
        stream.write(`${text}\n`)
      },
    }
  }

  return {
    set(text) {
      clearLine(stream, 0)
      cursorTo(stream, 0)
      stream.write(text)
    },
    commit(text) {
      clearLine(stream, 0)
      cursorTo(stream, 0)
      stream.write(`${text}\n`)
    },
  }
  // ponytail: commit clears the in-place line first so a half-drawn frame from
  // set() can't bleed into the committed text. The plain-fallback branch above
  // has nothing to clear, so it just writes the line.
}
