// The global "Reset changes" control: it is enabled when the user has any
// override and a two-step confirm wipes every override via one `config.reset` op;
// with nothing to reset it is disabled and a click is inert.
import { render } from 'vitest-browser-svelte'
import { page } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import type { ConfigOp } from './types'
import { applyConfigOp, importStore, setupStore } from './test-harness'
import { seedState } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// 8c. The global "Reset changes" control is enabled when the user has any
// override, and a two-step confirm wipes every override via a single
// `config.reset` op.
test('reset changes confirms then calls config.reset once', async () => {
  const state = seedState()

  // One user override is enough to enable the control.
  state.config.preferences = [
    { key: 'frontend:*', state: 'disabled', provenance: 'user', kind: 'group' },
  ]
  store.state = state

  const Sidebar = (await import('./Sidebar.svelte')).default

  render(Sidebar)

  // The control is enabled and does nothing until confirmed.
  const reset = page.getByRole('button', { name: 'Reset changes' })

  await expect.element(reset).toBeEnabled()
  await reset.click()
  expect(applyConfigOp).not.toHaveBeenCalled()

  // Confirming fires exactly one config.reset op.
  await page.getByRole('button', { name: 'Confirm' }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'config.reset' }>

  expect(op.kind).toBe('config.reset')
})

// 8d. With nothing to reset (no user overrides), the control is disabled and a
// click is inert.
test('reset changes is disabled when there is nothing to reset', async () => {
  // Default seedState() has no user overrides on any surface.
  store.state = seedState()

  const Sidebar = (await import('./Sidebar.svelte')).default

  render(Sidebar)

  const reset = page.getByRole('button', { name: 'Reset changes' })

  await expect.element(reset).toBeDisabled()
  await reset.click({ force: true })
  expect(applyConfigOp).not.toHaveBeenCalled()
})
