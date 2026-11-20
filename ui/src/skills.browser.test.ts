// Skill rows and the issues tray: the row chip reads in plain language only when
// a non-obvious rule applies, reset-to-default unsets the exact key, and the
// issues tray is keyboard-dismissable with Escape.
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import type { ConfigOp } from './types'
import { applyConfigOp, deferMutationResponse, importStore, setupStore } from './test-harness'
import { seedState, seedSkill } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// The row chip speaks plain language and appears only when a non-obvious rule
// governs the skill. A cross-cutting rule gets a human chip; a plain group-default
// skill gets none; and the raw preference key never shows as a row label.
test('the skill row chip reads in plain language, only when a non-obvious rule applies', async () => {
  const state = seedState()

  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
  ]
  state.config.skills = [
    seedSkill({
      name: 'frontend-coding',
      source: 'frontend:coding',
      enabled: true,
      reason: { pattern: 'frontend:*', via: 'manifest', kind: 'group', label: 'frontend' },
    }),
    seedSkill({
      name: 'frontend-pr',
      source: 'frontend:pr',
      enabled: false,
      reason: { pattern: '*:.agents/skills/pr', via: 'manifest', kind: 'cross-cutting', label: 'pr' },
    }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  const { container } = render(SkillsPane)

  // The cross-cutting skill gets a plain-language chip.
  await expect.element(page.getByText('pr · every repo')).toBeInTheDocument()
  // The raw key is only in the tooltip, never rendered text; the group-default
  // skill carries no chip at all.
  expect(container.textContent).not.toContain('*:.agents/skills/pr')
  expect(container.textContent).not.toContain('frontend:*')
})

// The issues tray is keyboard-dismissable: opening it from the pill and pressing
// Escape closes it, so a keyboard user is never trapped inside the dialog.
test('pressing Escape closes the issues tray', async () => {
  const state = seedState()

  // One projected issue makes the pill active. The engine owns the projection
  // (src/issues.ts); the UI just renders the list, so the seed carries it here.
  state.issues = [
    {
      id: 'skill-problem-0',
      section: 'skills',
      severity: 'error',
      entity: 'Skills plan',
      message: 'A skills plan problem.',
      anchorKey: null,
    },
  ]
  store.state = state
  store.trayOpen = false

  const Header = (await import('./Header.svelte')).default

  render(Header)

  // Open the tray from the pill, then confirm the dialog is shown.
  await page.getByRole('button', { name: /issue/ }).click()
  await expect.element(page.getByRole('dialog', { name: 'Issues' })).toBeInTheDocument()
  expect(store.trayOpen).toBe(true)

  // Escape closes it: the store flips shut and the dialog leaves the DOM.
  await page.getByRole('dialog', { name: 'Issues' }).element().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  )
  await vi.waitFor(() => expect(store.trayOpen).toBe(false))
})

// 8a. Resetting a user-overridden skill unsets its exact key. Reset now lives in
// the detail panel, so the skill is selected first; selecting opens its detail
// where the Reset to default action sits.
test('reset-to-default on a skill calls skill.unset with the exact key', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

  const state = seedState()

  // A skill whose winning rule is the user's own exact key (source == pattern).
  state.config.skills = [
    seedSkill({
      name: 'pinned',
      source: 'base:pinned',
      enabled: true,
      provenance: 'user',
      reason: { pattern: 'base:pinned', via: 'manifest', kind: 'exact', label: 'pinned' },
    }),
  ]
  store.state = state
  store.section = 'skills'
  store.selected = { skills: 'base:pinned' }

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  await page.getByRole('button', { name: 'Reset to default' }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.unset' }>

  expect(op.kind).toBe('skill.unset')
  expect(op.key).toBe('base:pinned')
})

// Selecting a skill opens its detail with the plain-language why; with nothing
// selected the educative empty placeholder shows instead.
test('selecting a skill opens its detail and shows the why', async () => {
  const state = seedState()

  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
  ]
  state.config.skills = [
    seedSkill({
      name: 'pr',
      source: 'frontend:pr',
      enabled: false,
      reason: { pattern: '*:.agents/skills/pr', via: 'manifest', kind: 'cross-cutting', label: 'pr' },
    }),
  ]
  store.state = state
  store.section = 'skills'
  store.selected = {}

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // Nothing selected: the educative empty placeholder is shown.
  await expect
    .element(page.getByText('Select a skill or source to see details.'))
    .toBeInTheDocument()

  // Selecting the row opens its detail, which carries the plain-language why for
  // the cross-cutting rule plus the winning preference key.
  await page.getByRole('button', { name: 'Select skill pr' }).click()
  await expect
    .element(page.getByText('Off by the pr rule, which applies in every repo.'))
    .toBeInTheDocument()
  // The skill is off and inherited (not yet overridden), so its action offers to
  // override-and-enable.
  await expect
    .element(page.getByRole('button', { name: 'Override and enable' }))
    .toBeInTheDocument()
})
