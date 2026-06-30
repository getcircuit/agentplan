// The external-staleness skills problem (agentplan.jsonc edited outside the
// dashboard, so the lock is behind) is not a raw red error: it reads as an
// actionable warning with a one-click Regenerate that resyncs the runtime.
import { render } from 'vitest-browser-svelte'
import { page } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so the .btn.normal button role and tokens are
// actually applied, matching every other browser-test file.
import './app.css'

import { applyConfigOp, regenerate, importStore, setupStore } from './test-harness'
import { seedState } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// Seeds a state whose skills plan is out of sync because the config was edited
// outside the dashboard. The engine projects this into the demoted, GUI-friendly
// warning on /state (src/issues.ts owns that demotion); the UI just renders the
// projected issue, so the seed carries the already-projected issue here.
function staleState() {
  const state = seedState()

  state.plan.skills!.status = 'out-of-sync'
  state.issues = [
    {
      id: 'skill-problem-0',
      section: 'skills',
      severity: 'warning',
      entity: 'Skills plan',
      message: 'Config was edited outside the dashboard. Regenerate to resync.',
      anchorKey: null,
      action: 'regenerate',
    },
  ]

  return state
}

// The raw CLI problem is demoted to a GUI-friendly warning: amber, not red, with
// reworded copy and a Regenerate affordance instead of the bare CLI sentence.
test('the external-staleness problem reads as an actionable warning, not a red error', async () => {
  store.state = staleState()
  store.trayOpen = false

  // The store demotes it: one issue, severity warning, reworded message, action.
  expect(store.issues).toHaveLength(1)
  const issue = store.issues[0]

  expect(issue.severity).toBe('warning')
  expect(issue.action).toBe('regenerate')
  expect(issue.message).toBe('Config was edited outside the dashboard. Regenerate to resync.')
  // The raw CLI sentence never reaches the GUI.
  expect(issue.message).not.toContain('changed after')

  const Header = (await import('./Header.svelte')).default

  render(Header)

  // Open the tray and confirm the reworded copy renders, not the raw problem.
  await page.getByRole('button', { name: '1 issue' }).click()
  await expect.element(
    page.getByText('Config was edited outside the dashboard. Regenerate to resync.'),
  ).toBeInTheDocument()
})

// Clicking Regenerate runs the resync (the api regenerate, never a config edit)
// and closes the tray.
test('clicking Regenerate calls the regenerate api and closes the tray', async () => {
  store.state = staleState()
  store.trayOpen = false

  const Header = (await import('./Header.svelte')).default

  render(Header)

  await page.getByRole('button', { name: '1 issue' }).click()
  expect(store.trayOpen).toBe(true)

  await page.getByRole('button', { name: 'Regenerate', exact: true }).click()

  // It is a full resync, not a config edit: regenerate fires, applyConfigOp does not.
  await vi.waitFor(() => expect(regenerate).toHaveBeenCalledTimes(1))
  expect(applyConfigOp).not.toHaveBeenCalled()
  // The tray closes on the action.
  await vi.waitFor(() => expect(store.trayOpen).toBe(false))
})

// A regenerate that drops an agent for a harness (a capability skip) comes back
// with a non-error warning. The dashboard surfaces it as a notice toast so the
// user learns the agent was skipped, matching what the CLI prints.
test('a capability-skip warning from regenerate shows as a notice toast', async () => {
  store.state = seedState()
  regenerate.mockResolvedValue({
    state: store.state,
    warnings: ['Skipped agent "scout" for codex: codex cannot express readonly'],
  })

  const App = (await import('./App.svelte')).default

  render(App)

  await store.regenerate()

  await expect
    .element(page.getByText('Skipped agent "scout" for codex: codex cannot express readonly'))
    .toBeInTheDocument()
  expect(store.error).toBeNull()
})
