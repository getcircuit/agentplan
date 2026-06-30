// Skillsets: a set row expands to reveal its member skills, each shown as resolved
// via that set.
import { render } from 'vitest-browser-svelte'
import { page } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import { importStore, setupStore } from './test-harness'
import { seedState, seedSkill } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// 10. A skillset row expands to reveal its member skills.
test('a skillset expands to reveal its members', async () => {
  const state = seedState()

  state.config.skillsets = [{ name: 'frontend', state: 'enabled' }]
  state.config.skills = [
    seedSkill({
      name: 'react',
      source: 'shared:react',
      skillsets: ['frontend'],
      reason: { pattern: 'skillset:frontend', via: 'manifest', kind: 'skillset', label: 'frontend' },
    }),
    seedSkill({
      name: 'svelte',
      source: 'shared:svelte',
      skillsets: ['frontend'],
      reason: { pattern: 'skillset:frontend', via: 'manifest', kind: 'skillset', label: 'frontend' },
    }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // The set header shows its member count and expands on click. Its accessible
  // name is the set name plus the member count, which the namespace rows lack.
  await expect.element(page.getByText('2 members')).toBeInTheDocument()
  await page.getByRole('button', { name: 'frontend 2 members' }).click()

  // Members are revealed, each shown as resolved via this set. The names also
  // appear as namespace rows, so scope to the first match.
  await expect.element(page.getByText('react').first()).toBeInTheDocument()
  await expect.element(page.getByText('svelte').first()).toBeInTheDocument()
  await expect.element(page.getByText('via this set').first()).toBeInTheDocument()
})
