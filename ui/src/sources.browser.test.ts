// Skill source roots: inherited roots surface with an existence flag, a root
// lists the skills it loads and expands them, globs that match nothing read as
// warnings, exposure is tagged inline with one help line, the empty state is a
// muted line, Browse fills the path, the table aligns its columns, and the
// add-root controls share one height.
import { render } from 'vitest-browser-svelte'
import { page } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import { pickPath, importStore, setupStore } from './test-harness'
import { seedState, seedSkill } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()
setupStore(store)

// 5. Inherited skill roots are surfaced with an existence flag; the user root
// keeps its remove control.
test('skill sources surface inherited roots with an existence flag', async () => {
  const state = seedState()
  state.config.sources.skills = [
    { path: 'base-skills', provenance: 'inherited', exposure: 'global', matched: [] },
    { path: 'my-skills', provenance: 'user', exposure: 'global', matched: ['my-skills'] },
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  const { container } = render(SkillsPane)

  // Both roots render.
  await expect.element(page.getByText('base-skills')).toBeInTheDocument()
  await expect.element(page.getByText('my-skills')).toBeInTheDocument()

  // The inherited, missing root shows the not-found badge and a lock.
  await expect.element(page.getByText('not found')).toBeInTheDocument()
  expect(container.querySelector('.lock')).not.toBeNull()

  // The user root has a remove control; the inherited one does not (it is
  // locked), so exactly one Remove button is present.
  const removeButtons = page.getByRole('button', { name: 'Remove' })
  await expect.element(removeButtons).toBeInTheDocument()
  expect(container.querySelectorAll('button.btn.normal.danger').length).toBe(1)
})

// Every source shows the skills it loads (glob-aware via its matched dirs) and
// expands to list them by name, so a root's contribution is visible.
test('a source root shows the skills it loads and expands to list them', async () => {
  const state = seedState()
  state.config.sources.skills = [
    {
      path: '*/.agents/skills',
      provenance: 'inherited',
      exposure: 'scoped',
      isGlob: true,
      matched: ['domain/.agents/skills', 'frontend/.agents/skills'],
    },
  ]
  // Two skills tagged with this root and one tagged elsewhere, so membership is by
  // the core sourceRoot tag, not just any skill.
  state.config.skills = [
    seedSkill({ name: 'domain-pr', source: 'domain:pr', sourceRoot: '*/.agents/skills' }),
    seedSkill({ name: 'frontend-pr', source: 'frontend:pr', sourceRoot: '*/.agents/skills' }),
    seedSkill({ name: 'unrelated', source: 'skills:unrelated', sourceRoot: 'other/skills' }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  const { container } = render(SkillsPane)

  // The count reflects loaded skills, not matched directories.
  await expect.element(page.getByText('2 skills')).toBeInTheDocument()

  // Expanding lists the skills the root loads, by name. Scope to the source's own
  // list, since these skills also render in the namespace groups below.
  await page.getByRole('button', { name: /Show skills loaded from/ }).click()
  await vi.waitFor(() => {
    const names = [...container.querySelectorAll('.source-skill')].map((li) =>
      li.textContent?.trim(),
    )
    expect(names).toEqual(['domain-pr', 'frontend-pr'])
  })
})

// A glob that resolves to no directory is a warning (it may be intentional,
// pending repos), distinct from a literal root that is genuinely not found.
test('a glob skill root that matches nothing reads as a warning', async () => {
  const state = seedState()
  state.config.sources.skills = [
    { path: '*/.agents/skills', provenance: 'inherited', exposure: 'scoped', isGlob: true, matched: [] },
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  await expect.element(page.getByText('matches nothing')).toBeInTheDocument()
})

// A root's exposure is tagged inline and the table teaches the global/scoped
// distinction once, in a single help line, instead of per-section blurbs.
test('a root is tagged with its exposure and one help line explains the distinction', async () => {
  const state = seedState()
  state.config.sources.skills = [
    { path: 'my-skills', provenance: 'user', exposure: 'global', matched: ['my-skills'] },
    { path: 'team-skills', provenance: 'user', exposure: 'scoped', matched: ['team-skills'] },
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  const { container } = render(SkillsPane)

  // Each root carries its own exposure tag.
  const tags = [...container.querySelectorAll('.tag')].map((tag) => tag.textContent?.trim())
  expect(tags).toEqual(['global', 'scoped'])

  // One quiet help line explains global vs scoped, not two per-section blurbs.
  await expect.element(page.getByText(/links a skill by its own name/)).toBeInTheDocument()
  await expect.element(page.getByText(/namespaces it by its folder/)).toBeInTheDocument()
})

// With no declared roots the table is replaced by a single muted line, so the
// block never renders an empty table.
test('the sources block reads a muted line when no roots are declared', async () => {
  const state = seedState()
  state.config.sources.skills = []
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  await expect.element(page.getByText('No skill roots declared yet.')).toBeInTheDocument()
})

// Browse opens the OS folder dialog (server-side) and drops the chosen
// workspace-relative path straight into the add-source field, ready to Add. A
// sibling folder outside the workspace comes back as a `..` path and works too.
test('Browse fills the source path with the picked folder', async () => {
  store.state = seedState()
  store.section = 'skills'
  pickPath.mockResolvedValue('../skills')

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  await page.getByRole('button', { name: 'Browse' }).click()

  await expect.element(page.getByLabelText('New skill source path')).toHaveValue('../skills')
  expect(pickPath).toHaveBeenCalledWith('folder')
})

// Cancelling the dialog returns null and must leave the field untouched.
test('cancelling Browse leaves the source path empty', async () => {
  store.state = seedState()
  store.section = 'skills'
  pickPath.mockResolvedValue(null)

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  await page.getByRole('button', { name: 'Browse' }).click()

  await vi.waitFor(() => expect(pickPath).toHaveBeenCalledWith('folder'))
  await expect.element(page.getByLabelText('New skill source path')).toHaveValue('')
})

// The sources table is fixed-column: every row's tag, count, and action land on
// the same rail no matter how wide the path or count is. Measure real rendered
// positions across rows of deliberately different widths.
test('the sources table aligns its columns across rows of differing widths', async () => {
  const state = seedState()
  state.config.sources.skills = [
    { path: 'x', provenance: 'inherited', exposure: 'global', matched: ['x'], isGlob: false },
    {
      path: 'a/much/longer/path/.agents/skills',
      provenance: 'inherited',
      exposure: 'scoped',
      matched: ['a/much/longer/path/.agents/skills'],
      isGlob: true,
    },
    { path: 'gone', provenance: 'user', exposure: 'global', matched: [], isGlob: false },
  ]
  state.config.skills = [
    seedSkill({ name: 's1', source: 'x:s1', sourceRoot: 'x' }),
    seedSkill({ name: 's2', source: 'l:s2', sourceRoot: 'a/much/longer/path/.agents/skills' }),
    seedSkill({ name: 's3', source: 'l:s3', sourceRoot: 'a/much/longer/path/.agents/skills' }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  const { container } = render(SkillsPane)

  // Three rows with counts "1 skill", "2 skills", "not found" and very different
  // path lengths, so a ragged layout would show up as a non-zero spread.
  await expect.element(page.getByText('2 skills')).toBeInTheDocument()

  const spread = (els: Element[], edge: (r: DOMRect) => number) => {
    const xs = els.map((el) => edge(el.getBoundingClientRect()))
    return Math.max(...xs) - Math.min(...xs)
  }
  const tags = [...container.querySelectorAll('.tag')]
  const counts = [...container.querySelectorAll('.count-cell')]
  const actions = [...container.querySelectorAll('.action-cell')]
  expect(tags.length).toBe(3)

  // Tags on one left rail, counts on one left rail, actions on one right rail.
  expect(spread(tags, (r) => r.left)).toBeLessThanOrEqual(0.5)
  expect(spread(counts, (r) => r.left)).toBeLessThanOrEqual(0.5)
  expect(spread(actions, (r) => r.right)).toBeLessThanOrEqual(0.5)
})

// The add-root form mixes a text input, a .btn.normal Browse, an exposure select,
// and a .btn.lead Add. The prominence levels carry different default heights, so a
// ragged row is the failure mode. .field-row forces every control onto the full
// control height; measure the real rendered heights to prove they agree.
test('the add-root controls share one height across input, buttons, and select', async () => {
  store.state = seedState()
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  const { container } = render(SkillsPane)

  await expect.element(page.getByLabelText('New skill source path')).toBeInTheDocument()

  const form = container.querySelector('.add-root') as HTMLElement
  const controls = [...form.querySelectorAll('input, select, button')]
  expect(controls.length).toBe(4)

  const heights = controls.map((el) => el.getBoundingClientRect().height)
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(0.5)
})
