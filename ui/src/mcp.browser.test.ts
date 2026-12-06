// MCP server editing: a command edit never carries the untouched secret value,
// secret keys are editable value-blind, and every single-line control in the add
// form renders at the one design-system control height.
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import type { ConfigOp } from './types'
import { applyConfigOp, importStore, setupStore } from './test-harness'
import { seedState, localMcpServer } from './test-fixtures'
import { splitCommand, joinCommand } from './mcp-draft'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// splitCommand is the quote-aware tokenizer that turns a single command-line
// field into command + args; joinCommand is its inverse for prefilling the edit
// form. They must round-trip a quoted span (inner spaces preserved).
test('splitCommand tokenizes a plain command line', () => {
  expect(splitCommand('npx -y @sveltejs/mcp')).toEqual(['npx', '-y', '@sveltejs/mcp'])
})

test('splitCommand keeps a double-quoted span intact and strips the quotes', () => {
  expect(splitCommand('cmd --path "a b"')).toEqual(['cmd', '--path', 'a b'])
})

test('joinCommand round-trips a token with spaces back through splitCommand', () => {
  const joined = joinCommand('cmd', ['--path', 'a b'])

  expect(splitCommand(joined)).toEqual(['cmd', '--path', 'a b'])
})

test.for([
  ['', ''],
  ['node', '\\d+ files', ''],
  ['path with spaces', 'trailing \\', 'a"b', "it's literal"],
  ['node', 'line\nbreak', 'tab\tvalue', '\\plain', '"\\'],
])('command tokens preserve exact bytes: %j', (tokens) => {
  expect(splitCommand(joinCommand(tokens[0], tokens.slice(1)))).toEqual(tokens)
})

test('editing the executable preserves quoted and empty arguments in the payload', async () => {
  const state = seedState()
  const args = ['--pattern', '\\d+ files', '', 'trailing \\', 'a"b']

  state.config.mcp = [{ ...localMcpServer(), command: 'node', args }]
  store.state = state
  store.section = 'mcp'
  const McpPane = (await import('./McpPane.svelte')).default

  render(McpPane)
  await page.getByRole('button', { name: 'Select server knip' }).click()
  const command = page.getByRole('textbox', { name: 'Command' })

  await expect.element(command).toHaveValue(joinCommand('node', args))
  await command.fill(joinCommand('bun', args))
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  expect(applyConfigOp).toHaveBeenCalledWith({
    kind: 'mcp.edit', name: 'knip', changes: { command: 'bun', args },
  })
})

// 2. The most important test: editing a server's command must never carry the
// untouched secret value. The op's `changes` has the new command and NO env.
test('mcp edit sends the changed command and never an unseen secret', async () => {
  const state = seedState()

  state.config.mcp = [localMcpServer()]
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default

  render(McpPane)

  // Selecting a non-inherited server opens its detail as a live editor; there is
  // no separate "edit" step.
  await page.getByRole('button', { name: 'Select server knip' }).click()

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

// The add form's single Command field accepts a whole command line and is
// shell-split into command + args, written with NO `type` and NO `enabled`.
test('mcp add splits the command line into command and args', async () => {
  const state = seedState()

  state.config.mcp = []
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default

  render(McpPane)

  await page.getByRole('button', { name: 'Add server' }).click()
  await page.getByLabelText('Name').fill('svelte')
  await page.getByRole('textbox', { name: 'Command' }).fill('npx -y @sveltejs/mcp')
  await page.getByRole('button', { name: 'Save server' }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'mcp.set' }>

  expect(op.kind).toBe('mcp.set')
  expect(op.name).toBe('svelte')
  expect(op.server).toEqual({ command: 'npx', args: ['-y', '@sveltejs/mcp'] })
  expect('type' in op.server).toBe(false)
  expect('enabled' in op.server).toBe(false)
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

  render(McpPane)

  await page.getByRole('button', { name: 'Select server knip' }).click()

  // Remove the existing GITHUB_TOKEN key (its value is never read). Each secret
  // action is labeled with its key, so this targets the field-level Remove for
  // GITHUB_TOKEN, not the whole-server "Remove server" entity delete.
  await page.getByRole('button', { name: 'Remove GITHUB_TOKEN' }).click()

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

// The editor never offers a silent no-op. With a freshly-opened (unchanged)
// editor, Save and Revert are disabled and a hint says so; a real edit enables
// them; clearing the required Command field is an error state that re-disables
// Save, not a swallowed submit.
test('Save and Revert are gated on a real, valid change', async () => {
  const state = seedState()

  state.config.mcp = [localMcpServer()]
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default

  render(McpPane)

  await page.getByRole('button', { name: 'Select server knip' }).click()

  const save = page.getByRole('button', { name: 'Save', exact: true })
  const revert = page.getByRole('button', { name: 'Revert' })
  const command = page.getByRole('textbox', { name: 'Command' })

  // Unchanged: nothing to commit and nothing to undo.
  await expect.element(save).toBeDisabled()
  await expect.element(revert).toBeDisabled()
  await expect.element(page.getByText('No changes yet.')).toBeInTheDocument()

  // A real change enables both.
  await command.fill('node server.js')
  await expect.element(save).toBeEnabled()
  await expect.element(revert).toBeEnabled()

  // Clearing the required field is an error, not a silent rejection.
  await command.fill('')
  await expect.element(page.getByText('Command is required.')).toBeInTheDocument()
  await expect.element(save).toBeDisabled()
})

// Master-detail: with nothing selected the list shows the educative empty
// placeholder, and selecting a non-inherited server row opens its detail as a
// live editor (the Command field), with no separate "edit" step. The detail is
// for explaining and doing; the list is for finding.
test('selecting a server opens its editor and the empty placeholder shows when nothing is selected', async () => {
  const state = seedState()

  state.config.mcp = [localMcpServer()]
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default

  render(McpPane)

  // Nothing selected yet: the educative placeholder names what the right column
  // is for, and no editor is shown.
  await expect
    .element(page.getByText('Select a server to see how it resolves and edit it.'))
    .toBeInTheDocument()

  // Selecting the row opens the detail as its live editor: the Command field is
  // present immediately, no "Edit fields" click required.
  await page.getByRole('button', { name: 'Select server knip' }).click()
  await expect.element(page.getByRole('textbox', { name: 'Command' })).toBeInTheDocument()
})

// The enable Switch lives inside the selectable row, but toggling it must NOT
// select the row: the click stops propagating, so an enable flip sends the
// `mcp.enable` op without opening the server's detail.
test('toggling a row Switch enables the server without selecting the row', async () => {
  const state = seedState()

  state.config.mcp = [localMcpServer({ enabled: true })]
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default

  render(McpPane)

  // The Switch is its own button inside the row; clicking it toggles enable.
  await page.getByRole('switch', { name: 'Toggle server knip' }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'mcp.enable' }>

  expect(op.kind).toBe('mcp.enable')
  expect(op.name).toBe('knip')
  expect(op.enabled).toBe(false)
  // The toggle never selected the row, so the detail stayed closed: the empty
  // placeholder is still showing.
  expect(store.selectedId('mcp')).toBe(null)
  await expect
    .element(page.getByText('Select a server to see how it resolves and edit it.'))
    .toBeInTheDocument()
})

// The drift badge: the engine judges per-entry drift (a managed entry whose
// on-disk canonical value no longer hashes to the lock proof) and ships the
// affected server names on disk.mcp.driftedServers; the row renders the danger
// badge from that wire field alone, and undrifted rows stay badge-free.
test('a server named in disk.mcp.driftedServers renders the drift badge; others do not', async () => {
  const state = seedState()

  state.config.mcp = [
    localMcpServer(),
    localMcpServer({ name: 'clean-server' }),
  ]
  state.disk.mcp = { driftedServers: ['knip'] }
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default
  const { container } = render(McpPane)

  const badges = [...container.querySelectorAll('.server-row')].map((row) => ({
    name: row.textContent?.includes('clean-server') ? 'clean-server' : 'knip',
    hasDrift: row.textContent?.includes('drift') ?? false,
  }))

  expect(badges).toContainEqual({ name: 'knip', hasDrift: true })
  expect(badges).toContainEqual({ name: 'clean-server', hasDrift: false })
})

// Generate keeps a hand-edited entry as the user's, so the drift note must
// name the steps that hand it back rather than promise a plain regenerate.
test('a drifted server explains how to hand its edited entry back', async () => {
  const state = seedState()

  state.config.mcp = [localMcpServer()]
  state.disk.mcp = { driftedServers: ['knip'] }
  store.state = state
  store.section = 'mcp'

  const McpPane = (await import('./McpPane.svelte')).default

  render(McpPane)
  await page.getByRole('button', { name: 'Select server knip' }).click()

  const note = page.getByText(/edited by hand/)

  await expect.element(note).toHaveTextContent(/restore the generated value or delete the entry/)
  await expect.element(note).toHaveTextContent(/agentplan generate/)
  await expect.element(note).not.toHaveTextContent(/make generate/)
})
