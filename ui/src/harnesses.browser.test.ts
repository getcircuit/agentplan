// Harness rows: they render the human label and never the raw agent id, and the
// whole row is the switch so clicking the label body flips the gate via target.set.
import { render } from 'vitest-browser-svelte'
import { page } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import type { ConfigOp, Target } from './types'
import { applyConfigOp, importStore, setupStore } from './test-harness'
import { seedState } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()
setupStore(store)

// 6. Harness rows render the human label, never the raw agent id.
test('harness rows show the pretty label, not the raw agent id', async () => {
  const state = seedState()
  const target: Target = {
    agentId: 'claudeCode',
    label: 'Claude Code',
    state: 'enabled',
    active: true,
    provenance: 'user',
  }
  state.config.targets = [target]
  store.state = state
  store.section = 'harnesses'

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default
  const { container } = render(HarnessesPane)

  await expect.element(page.getByText('Claude Code')).toBeInTheDocument()
  // The raw id must not appear as visible text anywhere in the rendered pane.
  expect(container.textContent).not.toContain('claudeCode')
})

// 8c. The whole harness row IS the switch: clicking the row body (the label,
// nowhere near the pill) flips the gate via target.set. The row is one accessible
// control, so this is the same switch a keyboard user operates.
test('clicking a harness row toggles the target', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  state.config.targets = [
    {
      agentId: 'claudeCode',
      label: 'Claude Code',
      state: 'enabled',
      active: true,
      provenance: 'user',
    },
  ]
  store.state = state
  store.section = 'harnesses'

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default
  render(HarnessesPane)

  // Click the label text, not the pill, to prove the whole strip is the target.
  await page.getByText('Claude Code').click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'target.set' }>
  expect(op.kind).toBe('target.set')
  expect(op.agentId).toBe('claudeCode')
  expect(op.state).toBe('disabled')
})
