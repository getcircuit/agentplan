// The master-detail chassis: the layout shell renders the list plus an educative
// empty placeholder when nothing is selected and swaps in the detail once
// something is, and the store's per-section selection round-trips and stays
// independent across sections. This is groundwork; no pane consumes it yet.
import { render } from 'vitest-browser-svelte'
import { createRawSnippet } from 'svelte'
import { expect, test } from 'vitest'

// Load the real global stylesheet so design-system tokens and the .placeholder
// utility the shell reuses are actually applied.
import './app.css'

import MasterDetail from './lib/MasterDetail.svelte'
import { store } from './store.svelte'

// A bare text snippet, the minimum a Snippet prop needs to render in a test.
const textSnippet = (text: string) =>
  createRawSnippet(() => ({ render: () => `<span>${text}</span>` }))

// With nothing selected the shell shows the list and the educative empty
// placeholder, and does NOT render the detail. The reader is told what the right
// column is for instead of staring at a blank panel.
test('with selected=false it renders the list and the empty placeholder, not the detail', async () => {
  const { container } = render(MasterDetail, {
    selected: false,
    list: textSnippet('the list'),
    detail: textSnippet('the detail'),
    empty: textSnippet('pick something'),
  })

  expect(container.textContent).toContain('the list')
  expect(container.textContent).toContain('pick something')
  expect(container.textContent).not.toContain('the detail')
})

// Without an explicit empty snippet the shell falls back to its own educative
// default copy, so a caller that has no placeholder of its own still gets one.
test('with selected=false and no empty snippet it shows the default placeholder copy', async () => {
  const { container } = render(MasterDetail, {
    selected: false,
    list: textSnippet('the list'),
    detail: textSnippet('the detail'),
  })

  expect(container.textContent).toContain('Select an item to see details.')
  expect(container.textContent).not.toContain('the detail')
})

// With something selected the shell renders the detail and drops the placeholder:
// the right column turns from prompt into content.
test('with selected=true it renders the detail', async () => {
  const { container } = render(MasterDetail, {
    selected: true,
    list: textSnippet('the list'),
    detail: textSnippet('the detail'),
    empty: textSnippet('pick something'),
  })

  expect(container.textContent).toContain('the list')
  expect(container.textContent).toContain('the detail')
  expect(container.textContent).not.toContain('pick something')
})

// On narrow widths the detail overlays the list, so the detail carries a "Back to
// list" affordance that returns to the list. It renders only when an `onBack` is
// wired (the panes always wire it), and invoking it clears the section selection,
// so the list comes back. The narrow-vs-wide visibility is a container query the
// fixed test viewport cannot drive, so we assert the control exists in the detail
// and that calling its handler clears `selectedId`, the observable outcome.
test('the Back affordance clears the selection, returning to the list', async () => {
  store.selected = {}
  store.selectItem('mcp', 'server-1')
  expect(store.selectedId('mcp')).toBe('server-1')

  const { container } = render(MasterDetail, {
    selected: true,
    list: textSnippet('the list'),
    detail: textSnippet('the detail'),
    empty: textSnippet('pick something'),
    onBack: () => store.clearSelection('mcp'),
  })

  // The wide test viewport keeps the button hidden by the container query (it
  // shows only when the detail overlays the list at narrow widths), so query it
  // directly rather than through a visibility-waiting role locator, then fire its
  // handler. The observable outcome is the same: clicking Back clears the
  // selection, so the list returns.
  const back = container.querySelector<HTMLButtonElement>('button.back')
  expect(back?.textContent).toContain('Back to list')
  back?.click()

  expect(store.selectedId('mcp')).toBe(null)
})

// Without an onBack the shell renders no Back affordance: a caller that does not
// wire deselection (none ship today, but the prop is optional) gets a plain detail.
test('with no onBack the detail renders no Back affordance', async () => {
  const { container } = render(MasterDetail, {
    selected: true,
    list: textSnippet('the list'),
    detail: textSnippet('the detail'),
  })

  expect(container.textContent).not.toContain('Back to list')
})

// clearSelection sets a section back to null and never touches another section.
test('clearSelection deselects only its own section', () => {
  store.selected = {}
  store.selectItem('skills', 'skill-1')
  store.selectItem('mcp', 'server-1')

  store.clearSelection('skills')
  expect(store.selectedId('skills')).toBe(null)
  expect(store.selectedId('mcp')).toBe('server-1')
})

// The store selection API round-trips per section: selecting an id reads it back,
// re-selecting the same id clears it (the deselect path), and selecting a
// different id replaces it.
test('selectItem and selectedId round-trip and re-selecting clears', () => {
  store.selected = {}

  expect(store.selectedId('skills')).toBe(null)

  store.selectItem('skills', 'a')
  expect(store.selectedId('skills')).toBe('a')

  // Re-selecting the open id closes it.
  store.selectItem('skills', 'a')
  expect(store.selectedId('skills')).toBe(null)

  // Selecting a different id replaces the selection.
  store.selectItem('skills', 'a')
  store.selectItem('skills', 'b')
  expect(store.selectedId('skills')).toBe('b')
})

// Selection is independent across sections: a selection in one section never
// touches another, so switching panes keeps each section's own selection.
test('selection is independent across sections', () => {
  store.selected = {}

  store.selectItem('skills', 'skill-1')
  store.selectItem('mcp', 'server-1')

  expect(store.selectedId('skills')).toBe('skill-1')
  expect(store.selectedId('mcp')).toBe('server-1')

  // Clearing one leaves the other intact.
  store.selectItem('skills', 'skill-1')
  expect(store.selectedId('skills')).toBe(null)
  expect(store.selectedId('mcp')).toBe('server-1')
})
