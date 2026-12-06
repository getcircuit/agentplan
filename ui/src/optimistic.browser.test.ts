import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { expect, test, vi } from 'vitest'
import './app.css'
import { applyConfigOp, deferMutationResponse, fetchState, importStore, regenerate, setupStore } from './test-harness'
import { seedState } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

function targetState(enabled = true) {
  const state = seedState()

  state.config.harnesses = [{
    harnessId: 'claude-code', label: 'Claude Code', state: enabled ? 'enabled' : 'disabled',
    detected: enabled, provenance: 'user', effectiveEnabled: enabled,
  }]
  return state
}

async function renderHarnesses() {
  store.state = targetState()
  store.section = 'harnesses'
  const HarnessesPane = (await import('./HarnessesPane.svelte')).default

  render(HarnessesPane)
  return page.getByRole('switch', { name: 'Toggle harness Claude Code' })
}

test('toggle flips before the response and reconciles after it', async () => {
  const response = deferMutationResponse()

  applyConfigOp.mockReturnValueOnce(response.promise)
  const toggle = await renderHarnesses()

  await toggle.click()
  await expect.element(toggle).toHaveAttribute('aria-checked', 'false')
  expect(store.busy).toBe(true)
  response.resolve({ state: targetState(false), warnings: [] })
  await expect.poll(() => store.busy).toBe(false)
  await expect.element(toggle).toHaveAttribute('aria-checked', 'false')
})

test('later edits to the same control stay visible until each request settles', async () => {
  const first = deferMutationResponse()
  const second = deferMutationResponse()

  applyConfigOp.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const toggle = await renderHarnesses()

  await toggle.click()
  await toggle.click()
  await expect.element(toggle).toHaveAttribute('aria-checked', 'true')
  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  first.resolve({ state: targetState(false), warnings: [] })
  await expect.poll(() => applyConfigOp.mock.calls.length).toBe(2)
  expect(applyConfigOp.mock.calls.map(([op]) => op)).toEqual([
    { kind: 'harness.set', harnessId: 'claude-code', state: 'disabled' },
    { kind: 'harness.set', harnessId: 'claude-code', state: 'enabled' },
  ])
  await expect.element(toggle).toHaveAttribute('aria-checked', 'true')
  expect(store.busy).toBe(true)
  second.resolve({ state: targetState(true), warnings: [] })
  await expect.poll(() => store.busy).toBe(false)
  await expect.element(toggle).toHaveAttribute('aria-checked', 'true')
})

test('a failed edit rolls back only its intent and the next edit still completes', async () => {
  const first = deferMutationResponse()
  const second = deferMutationResponse()

  applyConfigOp.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  store.state = targetState()
  const failedEdit = store.setHarness('claude-code', 'disabled')
  const nextEdit = store.setMcpEnabled('knip', false)

  expect(store.optimistic.get('mcp:knip')).toBe(false)
  first.reject(new Error('Could not save harness'))
  await failedEdit
  expect(store.harnessOn(targetState().config.harnesses[0])).toBe(true)
  expect(store.optimistic.get('mcp:knip')).toBe(false)
  expect(store.error).toBe('Could not save harness')
  expect(store.busy).toBe(true)
  expect(applyConfigOp).toHaveBeenLastCalledWith({ kind: 'mcp.enable', name: 'knip', enabled: false })
  second.resolve({ state: targetState(), warnings: ['Saved with a warning'] })
  await nextEdit
  expect(store.error).toBe('Could not save harness')
  expect(store.notices).toEqual(['Saved with a warning'])
  expect(store.busy).toBe(false)
  expect(store.optimistic.size).toBe(0)
  await store.setMcpEnabled('knip', true)
  expect(store.error).toBeNull()
})

test('a later successful edit keeps the warnings from an earlier edit in the same batch', async () => {
  const first = deferMutationResponse()
  const second = deferMutationResponse()

  applyConfigOp.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  store.state = targetState()
  const firstEdit = store.setHarness('claude-code', 'disabled')
  const secondEdit = store.setMcpEnabled('knip', false)

  first.resolve({ state: targetState(false), warnings: ['Skipped a custom agent'] })
  await firstEdit
  second.resolve({ state: targetState(false), warnings: [] })
  await secondEdit
  expect(store.notices).toEqual(['Skipped a custom agent'])

  applyConfigOp.mockResolvedValueOnce({ state: targetState(false), warnings: [] })
  await store.setMcpEnabled('knip', true)
  expect(store.notices).toEqual([])
})

test('regenerate waits for earlier edits and later edits wait for regenerate', async () => {
  const editResponse = deferMutationResponse()
  const generateResponse = deferMutationResponse()

  applyConfigOp.mockReturnValueOnce(editResponse.promise)
  regenerate.mockReturnValueOnce(generateResponse.promise)
  const first = store.setHarness('claude-code', 'disabled')
  const generation = store.regenerate()
  const last = store.setHarness('claude-code', 'enabled')

  expect(regenerate).not.toHaveBeenCalled()
  editResponse.resolve({ state: targetState(false), warnings: [] })
  await first
  expect(regenerate).toHaveBeenCalledTimes(1)
  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  generateResponse.resolve({ state: targetState(false), warnings: [] })
  await generation
  await last
  expect(applyConfigOp).toHaveBeenCalledTimes(2)
  expect(store.busy).toBe(false)
})

test('initial loading cannot overwrite a later edit with an older snapshot', async () => {
  const initial = deferMutationResponse()

  fetchState.mockReturnValueOnce(initial.promise.then((response) => response.state))
  applyConfigOp.mockResolvedValueOnce({ state: targetState(false), warnings: [] })
  store.state = null
  const loading = store.load()
  const editing = store.setHarness('claude-code', 'disabled')

  expect(applyConfigOp).not.toHaveBeenCalled()
  initial.resolve({ state: targetState(), warnings: [] })
  await loading
  await editing
  expect(store.config?.harnesses[0].effectiveEnabled).toBe(false)
  expect(store.busy).toBe(false)
})

test('App working column stays at full opacity while an edit is pending', async () => {
  const response = deferMutationResponse()

  applyConfigOp.mockReturnValueOnce(response.promise)
  store.state = targetState()
  store.section = 'harnesses'
  const App = (await import('./App.svelte')).default
  const { container } = render(App)

  await page.getByRole('switch', { name: 'Toggle harness Claude Code' }).click()
  expect(store.busy).toBe(true)
  const body = container.querySelector('.body')

  if (!body) throw new Error('App body is missing')
  expect(Number(getComputedStyle(body).opacity)).toBe(1)
})
