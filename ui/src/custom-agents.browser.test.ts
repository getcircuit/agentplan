// The Custom Agents pane: it renders the declared sources and the resolved
// canonical agents, selecting an agent opens its per-harness target rows with
// status badges, and an empty config shows the educative empty state.
import { render } from 'vitest-browser-svelte'
import { page } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens and row chrome apply.
import './app.css'

import { importStore, setupStore } from './test-harness'
import { seedState, seedCustomAgent } from './test-fixtures'
import type { Source } from './types'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

function customSource(overrides: Partial<Source> = {}): Source {
  return {
    path: '.agents/agents',
    provenance: 'user',
    exposure: 'global',
    isGlob: false,
    matched: ['.agents/agents'],
    ...overrides,
  }
}

// The pane lists the declared source roots and every resolved canonical agent, so
// a glance shows what is configured and what resolved.
test('the pane renders the declared sources and the resolved agents', async () => {
  const state = seedState()

  state.customAgents.sources = [customSource()]
  state.customAgents.agents = [
    seedCustomAgent({ name: 'reviewer' }),
    seedCustomAgent({ name: 'planner', harnesses: [] }),
  ]
  store.state = state
  store.section = 'custom-agents'
  store.selected = {}

  const CustomAgentsPane = (await import('./CustomAgentsPane.svelte')).default

  render(CustomAgentsPane)

  // The declared source root shows in the Sources block.
  await expect.element(page.getByText('.agents/agents')).toBeInTheDocument()
  // Both resolved agents are selectable rows.
  await expect
    .element(page.getByRole('button', { name: 'Select agent reviewer' }))
    .toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: 'Select agent planner' }))
    .toBeInTheDocument()
})

// Selecting an agent opens its detail, which lists each harness's verdict with a
// status badge, and a `written` row shows the materialized file path.
test('selecting an agent shows its per-harness target rows', async () => {
  const state = seedState()

  state.customAgents.agents = [
    seedCustomAgent({
      name: 'reviewer',
      harnesses: [
        {
          surfaceId: 'claudeCode',
          label: 'Claude Code',
          status: 'written',
          artifactPath: '.claude/agents/reviewer.md',
        },
        {
          surfaceId: 'cursor',
          label: 'Cursor',
          status: 'skipped-capability',
          artifactPath: null,
        },
        {
          surfaceId: 'codex',
          label: 'Codex',
          status: 'disabled',
          artifactPath: null,
        },
      ],
    }),
  ]
  store.state = state
  store.section = 'custom-agents'
  store.selected = {}

  const CustomAgentsPane = (await import('./CustomAgentsPane.svelte')).default

  render(CustomAgentsPane)

  // Nothing selected: the educative empty placeholder is shown.
  await expect
    .element(page.getByText('Select an agent or source to see details.'))
    .toBeInTheDocument()

  // Selecting the agent opens its detail: each harness verdict and the written
  // file path are present.
  await page.getByRole('button', { name: 'Select agent reviewer' }).click()
  await expect.element(page.getByText('Claude Code')).toBeInTheDocument()
  await expect.element(page.getByText('.claude/agents/reviewer.md')).toBeInTheDocument()
  // The status badges read the per-harness verdict; match exactly so the badge is
  // distinguished from the row summary's "N/M written" text.
  await expect.element(page.getByText('written', { exact: true })).toBeInTheDocument()
  await expect.element(page.getByText('skipped', { exact: true })).toBeInTheDocument()
  await expect.element(page.getByText('disabled', { exact: true })).toBeInTheDocument()
})

// With no sources and no agents, the pane shows its empty state rather than a bare
// column, mirroring how the other panes explain an unconfigured surface.
test('the empty state shows when nothing is configured', async () => {
  const state = seedState()

  state.customAgents = { sources: [], agents: [] }
  store.state = state
  store.section = 'custom-agents'
  store.selected = {}

  const CustomAgentsPane = (await import('./CustomAgentsPane.svelte')).default
  const { container } = render(CustomAgentsPane)

  await expect
    .element(page.getByText('No custom-agent roots declared yet.'))
    .toBeInTheDocument()
  expect(container.textContent).toContain('No custom agents resolved')
})
