// Harness rows: master-detail like the MCP and Skills panes. A row renders the
// human label and never the raw harness id; the enable Switch sits on the right
// rail; clicking the Switch toggles the gate without selecting the row; clicking
// the row body selects it and opens the detail; an overridden gate's detail
// carries a Reset-to-default that fires harness.unset.
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import type { ConfigOp, Harness } from './types'
import { applyConfigOp, deferMutationResponse, importStore, setupStore } from './test-harness'
import { seedState } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// 6. Harness rows render the human label, never the raw harness id.
test('harness rows show the pretty label, not the raw harness id', async () => {
  const state = seedState()
  const harness: Harness = {
    harnessId: 'claude-code',
    label: 'Claude Code',
    state: 'enabled',
    detected: true,
    provenance: 'user',
    effectiveEnabled: true,
  }

  state.config.harnesses = [harness]
  store.state = state
  store.section = 'harnesses'

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default
  const { container } = render(HarnessesPane)

  await expect.element(page.getByText('Claude Code')).toBeInTheDocument()
  // The raw id must not appear as visible text anywhere in the rendered pane.
  expect(container.textContent).not.toContain('claude-code')
})

// 8c. The enable Switch lives inside the selectable row, but toggling it must NOT
// select the row: the click stops propagating, so a gate flip sends the
// `harness.set` op without opening the harness detail.
test('toggling a row Switch toggles the gate without selecting the row', async () => {
  const state = seedState()

  state.config.harnesses = [
    {
      harnessId: 'claude-code',
      label: 'Claude Code',
      state: 'enabled',
      detected: true,
      provenance: 'user',
      effectiveEnabled: true,
    },
  ]
  store.state = state
  store.section = 'harnesses'

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default

  render(HarnessesPane)

  // The Switch is its own button inside the row; clicking it toggles the gate.
  await page.getByRole('switch', { name: 'Toggle harness Claude Code' }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'harness.set' }>

  expect(op.kind).toBe('harness.set')
  expect(op.harnessId).toBe('claude-code')
  expect(op.state).toBe('disabled')

  // The toggle never selected the row, so the detail stayed closed: the empty
  // placeholder is still showing.
  expect(store.selectedId('harnesses')).toBe(null)
  await expect
    .element(page.getByText('Select a harness to see what it receives.'))
    .toBeInTheDocument()
})

// Selecting the row body (the label, nowhere near the pill) opens the harness
// detail. Selection drives the detail, so revealing the detail reveals what the
// harness receives.
test('selecting a harness opens its detail and the empty placeholder shows when nothing is selected', async () => {
  const state = seedState()

  state.config.harnesses = [
    {
      harnessId: 'claude-code',
      label: 'Claude Code',
      state: 'enabled',
      detected: true,
      provenance: 'user',
      effectiveEnabled: true,
    },
  ]
  store.state = state
  store.section = 'harnesses'

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default

  render(HarnessesPane)

  // Nothing selected yet: the educative placeholder names what the right column
  // is for.
  await expect
    .element(page.getByText('Select a harness to see what it receives.'))
    .toBeInTheDocument()

  // Selecting the row opens the detail: its receives line appears.
  await page.getByRole('button', { name: 'Select harness Claude Code' }).click()
  await expect.element(page.getByText('Receives', { exact: true })).toBeInTheDocument()
})

// 8a. An overridden gate's detail carries a Reset to default; clicking it reverts
// the user gate to the inherited default via harness.unset. The action lives in the
// detail action bar, never on the inline row.
test('reset-to-default on an overridden harness calls harness.unset', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

  const state = seedState()

  state.config.harnesses = [
    {
      harnessId: 'claude-code',
      label: 'Claude Code',
      state: 'enabled',
      detected: true,
      provenance: 'user',
      effectiveEnabled: true,
    },
  ]
  store.state = state
  store.section = 'harnesses'
  store.selected = { harnesses: 'claude-code' }

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default

  render(HarnessesPane)

  await page.getByRole('button', { name: 'Reset to default' }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'harness.unset' }>

  expect(op.kind).toBe('harness.unset')
  expect(op.harnessId).toBe('claude-code')
})
