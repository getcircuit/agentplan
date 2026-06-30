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

// Makes a transient popover (the issues tray) keyboard-accessible without a focus
// trap. On mount it records the element that had focus (the trigger), moves focus
// into the popover, and listens for Escape; pressing Escape calls onClose. On
// cleanup it removes the listener and returns focus to the trigger, so closing
// the popover by any path lands the user back where they opened it. The popover
// is mounted only while open (an `{#if}`), so mount/cleanup map to open/close.
export function popoverDismiss(onClose: () => void): Attachment<HTMLElement> {
  return (node) => {
    const previouslyFocused = document.activeElement

    node.focus()

    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }

    window.addEventListener('keydown', onKeydown)

    return () => {
      window.removeEventListener('keydown', onKeydown)
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus()
    }
  }
}
