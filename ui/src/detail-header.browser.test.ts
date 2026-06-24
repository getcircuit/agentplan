// DetailHeader is the reusable top of a master-detail detail panel: an identity
// row (title, optional eyebrow, optional provenance pushed right) over an action
// bar (benign actions left, a flexible gap, then the danger action and the
// status line on the right). It encodes the grammar "identity, then what you can
// do, then why". This is additive groundwork; no pane consumes it yet.
import { render } from 'vitest-browser-svelte'
import { createRawSnippet } from 'svelte'
import { expect, test } from 'vitest'

// Load the real global stylesheet so the design tokens the header consumes are
// applied (the layout assertions read computed structure, not raw markup).
import './app.css'

import DetailHeader from './lib/DetailHeader.svelte'

// A bare snippet carrying an identifiable marker, the minimum a Snippet prop
// needs to render in a test.
const markerSnippet = (cls: string, text: string) =>
  createRawSnippet(() => ({
    render: () => `<span class="${cls}">${text}</span>`,
  }))

// Svelte appends a scoped-style hash to an element's class list, so compare the
// first (semantic) class token rather than the full className string.
const leadClass = (el: Element) => el.className.split(/\s+/)[0]

// The title is the identity of the selection and always renders, weight 500 at
// body size.
test('renders the title', () => {
  const { container } = render(DetailHeader, { title: 'my-skill' })

  const title = container.querySelector('.title')
  expect(title?.textContent).toBe('my-skill')
})

// The action, danger, and status snippets all land in the action bar, below the
// identity row.
test('the actions, dangerAction, and status snippets land in the action bar', () => {
  const { container } = render(DetailHeader, {
    title: 'my-skill',
    actions: markerSnippet('marker-action', 'Reset'),
    dangerAction: markerSnippet('marker-danger', 'Remove'),
    status: markerSnippet('marker-status', 'Enabled'),
  })

  const actionBar = container.querySelector('.action-bar')
  expect(actionBar).not.toBeNull()
  expect(actionBar?.querySelector('.marker-action')).not.toBeNull()
  expect(actionBar?.querySelector('.marker-danger')).not.toBeNull()
  expect(actionBar?.querySelector('.marker-status')).not.toBeNull()
})

// The danger action is separated to the right of the benign actions: it sits in
// the auto-margined right cluster, so a destructive verb is never adjacent to a
// benign one. Document order is actions, then dangerAction, then status.
test('the danger action is set apart to the right, ordered after benign actions and before status', () => {
  const { container } = render(DetailHeader, {
    title: 'my-skill',
    actions: markerSnippet('marker-action', 'Reset'),
    dangerAction: markerSnippet('marker-danger', 'Remove'),
    status: markerSnippet('marker-status', 'Enabled'),
  })

  // The danger action lives in the right cluster, not among the benign actions,
  // so the two stakes are structurally apart rather than adjacent siblings.
  const right = container.querySelector('.right')
  expect(right?.querySelector('.marker-danger')).not.toBeNull()
  expect(right?.querySelector('.marker-status')).not.toBeNull()
  const actions = container.querySelector('.actions')
  expect(actions?.querySelector('.marker-danger')).toBeNull()

  // The benign actions and the right cluster are distinct siblings in the action
  // bar, with the right cluster following the actions.
  const actionBar = container.querySelector('.action-bar')
  expect([...actionBar!.children].map(leadClass)).toEqual(['actions', 'right'])

  // The right cluster is pushed off the benign actions: it begins to the right
  // of where the benign actions end, so a destructive verb never sits adjacent
  // to a benign one.
  const actionsEnd = (actions as Element).getBoundingClientRect().right
  const rightStart = (right as Element).getBoundingClientRect().left
  expect(rightStart).toBeGreaterThan(actionsEnd)

  // Reading order across the whole header: action, then danger, then status.
  const markers = [...container.querySelectorAll('[class^="marker-"]')].map(
    (el) => el.className,
  )
  expect(markers).toEqual(['marker-action', 'marker-danger', 'marker-status'])

  // The danger action precedes the status line inside the right cluster.
  const danger = right?.querySelector('.marker-danger') as Element
  const status = right?.querySelector('.marker-status') as Element
  expect(
    danger.compareDocumentPosition(status) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
})

// The identity row shows the eyebrow tags right after the title, and the
// provenance marker pushed to the right rail.
test('the identity row shows the eyebrow and the provenance', () => {
  const { container } = render(DetailHeader, {
    title: 'my-skill',
    eyebrow: markerSnippet('marker-eyebrow', 'remote'),
    provenance: markerSnippet('marker-provenance', 'inherited'),
  })

  const identity = container.querySelector('.identity')
  expect(identity?.querySelector('.marker-eyebrow')).not.toBeNull()
  expect(identity?.querySelector('.marker-provenance')).not.toBeNull()

  // The eyebrow follows the title; the provenance follows the eyebrow.
  const order = [...identity!.children].map(leadClass)
  expect(order).toEqual(['title', 'eyebrow', 'provenance'])

  // Provenance is pushed to the right rail: it begins to the right of where the
  // title-plus-eyebrow content ends.
  const eyebrow = container.querySelector('.eyebrow') as Element
  const provenance = container.querySelector('.provenance') as Element
  expect(provenance.getBoundingClientRect().left).toBeGreaterThan(
    eyebrow.getBoundingClientRect().right,
  )
})
