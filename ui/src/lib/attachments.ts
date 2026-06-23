// Small, reusable element attachments. Attachments run on mount (and re-run when
// their reactive dependencies change), which is the idiomatic Svelte 5 way to do
// the bit of imperative DOM that genuinely needs an element reference, without
// reaching for an effect.
import type { Attachment } from 'svelte/attachments'

// Focuses its element on mount. Applied to the first input of a form that opens
// on demand (add server, add source, add pattern, the MCP editor's first field),
// so the cursor lands where typing should start.
export const autofocus: Attachment<HTMLElement> = (node) => {
  node.focus()
}

// Scrolls the attached row into view and flashes it once, then clears the
// pending request so it fires exactly once per navigation. The row opts in only
// while it is the pending scroll target, so this stays a declarative reaction to
// store state rather than imperative DOM reaching out from the store.
export function scrollToOnPending(isPending: boolean, clear: () => void): Attachment<HTMLElement> {
  return (node) => {
    if (!isPending) return
    node.scrollIntoView({ behavior: 'smooth', block: 'center' })
    node.classList.add('flash')
    const timer = setTimeout(() => node.classList.remove('flash'), 1200)
    clear()
    return () => clearTimeout(timer)
  }
}
