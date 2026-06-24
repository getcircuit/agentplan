// MCP server editing: a command edit never carries the untouched secret value,
// secret keys are editable value-blind, and every single-line control in the add
// form renders at the one design-system control height.
import { render } from 'vitest-browser-svelte'
import { page } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import type { ConfigOp } from './types'
import { applyConfigOp, importStore, setupStore } from './test-harness'
import { seedState, localMcpServer } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()
setupStore(store)

// 2. The most important test: editing a server's command must never carry the
// untouched secret value. The op's `changes` has the new command and NO env.
test('mcp edit sends the changed command and never an unseen secret', async () => {
  const state = seedState()
  state.config.mcp = [localMcpServer()]
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default
  render(McpPane)

  // Expand the server card, then open its editor.
  await page.getByRole('button', { name: /knip/ }).click()
  await page.getByRole('button', { name: 'Edit fields' }).click()

  // Change the command to a different value.
  const commandInput = page.getByRole('textbox', { name: 'Command' })
  await commandInput.fill('node')

  await page.getByRole('button', { name: 'Save', exact: true }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'mcp.edit' }>
  expect(op.kind).toBe('mcp.edit')
  expect(op.name).toBe('knip')
  expect(op.changes.command).toBe('node')
  // The untouched GITHUB_TOKEN secret is never sent.
  expect('env' in op.changes).toBe(false)
})

// Every single-line control in the MCP add form (inputs, the transport select,
// and the footer buttons) must render at the one design-system control height.
// Textareas are multi-line and excluded. This is the guarantee that no control
// drifts off the system, which is exactly what min-height-plus-line-height let
// happen before (inputs grew taller than the select and buttons).
test('every control in the MCP add form shares the control height', async () => {
  const state = seedState()
  state.config.mcp = []
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default
  const { container } = render(McpPane)

  await page.getByRole('button', { name: 'Add server' }).click()
  await expect.element(page.getByLabelText('Name')).toBeInTheDocument()

  const form = container.querySelector('.form') as HTMLElement
  const controls = [...form.querySelectorAll('input, select, button')]
  const heights = controls.map((el) => el.getBoundingClientRect().height)
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(0.5)
})

// 3. Secret keys are editable value-blind: remove an existing key (-> null),
// add a new key (-> its value), and nothing else is sent.
test('mcp edit can remove and add secret keys value-blind', async () => {
  const state = seedState()
  state.config.mcp = [localMcpServer()]
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default
  const { container } = render(McpPane)

  await page.getByRole('button', { name: /knip/ }).click()
  await page.getByRole('button', { name: 'Edit fields' }).click()

  // Remove the existing GITHUB_TOKEN key (its value is never read). Scope to the
  // secret row that owns GITHUB_TOKEN so this is the field-level Remove, not the
  // whole-server "Remove server" entity delete.
  const secretRow = [...container.querySelectorAll('.secret-row')].find((row) =>
    row.querySelector('.secret-key')?.textContent?.includes('GITHUB_TOKEN'),
  ) as HTMLElement
  expect(secretRow).toBeTruthy()
  const removeKey = [...secretRow.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Remove',
  ) as HTMLButtonElement
  expect(removeKey).toBeTruthy()
  removeKey.click()

  // Add a brand-new key with a value via the add-secret row controls.
  await page.getByRole('textbox', { name: 'New secret key' }).fill('DOCS_KEY')
  await page.getByRole('textbox', { name: 'New secret value' }).fill('s3cr3t')
  await page.getByRole('button', { name: 'Add variable' }).click()

  await page.getByRole('button', { name: 'Save', exact: true }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'mcp.edit' }>
  expect(op.kind).toBe('mcp.edit')
  expect(op.name).toBe('knip')
  // Removed key -> null, added key -> its value, no other env keys.
  expect(op.changes.env).toEqual({ GITHUB_TOKEN: null, DOCS_KEY: 's3cr3t' })
  expect(op.changes.command).toBeUndefined()
})
