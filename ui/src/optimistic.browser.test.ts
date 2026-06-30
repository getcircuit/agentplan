// Optimistic-mutation behavior: a toggle flips instantly from the optimistic
// intent map before the round-trip resolves, and App's working column is never
// dimmed while a mutation is in flight.
import { render } from 'vitest-browser-svelte'
import { page } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import { applyConfigOp, importStore, setupStore } from './test-harness'
import { seedState } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// 1. Optimistic toggle: the visual on/off state flips before the mutation
// resolves, and App's working column is never dimmed while busy.
test('toggle flips instantly while the mutation is still pending', async () => {
  // A mutation that never resolves during the test, so any flip we observe must
  // come from the optimistic intent map, not the round-trip.
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()

  state.config.targets = [
    {
      agentId: 'claudeCode',
      label: 'Claude Code',
      state: 'enabled',
      active: true,
      provenance: 'user',
      effectiveEnabled: true,
    },
  ]
  store.state = state
  store.section = 'harnesses'

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default

  render(HarnessesPane)

  const toggle = page.getByRole('switch', { name: 'Toggle harness Claude Code' })

  await expect.element(toggle).toHaveAttribute('aria-checked', 'true')

  await toggle.click()

  // The flip is immediate: the optimistic intent says off even though the
  // mutation promise is still pending (it never resolves).
  await expect.element(toggle).toHaveAttribute('aria-checked', 'false')
  expect(store.busy).toBe(true)
})

test('App working column is not dimmed while a mutation is in flight', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()

  state.config.targets = [
    {
      agentId: 'claudeCode',
      label: 'Claude Code',
      state: 'enabled',
      active: true,
      provenance: 'user',
      effectiveEnabled: true,
    },
  ]
  store.state = state
  store.section = 'harnesses'

  const App = (await import('./App.svelte')).default
  const { container } = render(App)

  const toggle = page.getByRole('switch', { name: 'Toggle harness Claude Code' })

  await toggle.click()
  expect(store.busy).toBe(true)

  // The old `.app.busy .body { opacity }` dim is gone. The body region must
  // render at full opacity even though the app is busy.
  const body = container.querySelector('.body') as HTMLElement

  expect(body).not.toBeNull()
  const {opacity} = getComputedStyle(body)

  expect(Number(opacity)).toBe(1)
})
