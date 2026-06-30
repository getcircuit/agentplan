// DetailHeader is the reusable top of a master-detail detail panel: an identity
// row (title, optional eyebrow, optional provenance, all inline) over an action
// bar (the status line leads, benign actions follow, a flexible gap, then the
// danger action isolated on the far right). It encodes the grammar "identity,
// then what you can do, then why".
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

// The status leads the action bar, benign actions follow, and the danger action
// is isolated on the far right by a flexible gap, so a destructive verb is never
// adjacent to a benign one. Document order is status, then actions, then danger.
test('status leads, benign actions follow, and the danger action is isolated on the far right', () => {
  const { container } = render(DetailHeader, {
    title: 'my-skill',
    actions: markerSnippet('marker-action', 'Reset'),
    dangerAction: markerSnippet('marker-danger', 'Remove'),
    status: markerSnippet('marker-status', 'Enabled'),
  })

  // The danger action is not among the benign actions: the two stakes are
  // structurally apart rather than adjacent siblings.
  const actions = container.querySelector('.actions')

  expect(actions?.querySelector('.marker-danger')).toBeNull()

  // The action bar's children, in order: the status line, the benign actions,
  // then the danger action.
  const actionBar = container.querySelector('.action-bar')

  expect([...actionBar!.children].map(leadClass)).toEqual([
    'status',
    'actions',
    'danger-action',
  ])

  // Reading order across the bar: status, then action, then danger.
  const markers = [...container.querySelectorAll('[class^="marker-"]')].map(
    (el) => el.className,
  )

  expect(markers).toEqual(['marker-status', 'marker-action', 'marker-danger'])

  // The danger action is pushed to the far right: it begins to the right of where
  // the benign actions end, so a destructive verb never sits adjacent to one.
  const dangerCell = container.querySelector('.danger-action') as Element
  const actionsEnd = (actions as Element).getBoundingClientRect().right

  expect(dangerCell.getBoundingClientRect().left).toBeGreaterThan(actionsEnd)
})

// The identity row shows the eyebrow tags right after the title, and the
// provenance marker inline right after the eyebrow (part of the identity, not
// orphaned on a far rail).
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

  // Provenance follows the eyebrow inline: it begins to the right of where the
  // eyebrow ends, part of the identity cluster rather than a far rail.
  const eyebrow = container.querySelector('.eyebrow') as Element
  const provenance = container.querySelector('.provenance') as Element

  expect(provenance.getBoundingClientRect().left).toBeGreaterThan(
    eyebrow.getBoundingClientRect().right,
  )
})
