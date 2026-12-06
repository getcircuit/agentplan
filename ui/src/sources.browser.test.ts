// Skill source roots: inherited roots surface with an existence flag, selecting a
// root opens its detail listing the skills it loads (with Remove for a user root),
// globs that match nothing read as warnings, exposure is tagged inline with one
// help line, the empty state is a muted line, Browse fills the path, the source
// list aligns its columns, and the add-root controls share one height.
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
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

// 5. Inherited skill roots are surfaced with an existence flag and a lock; the
// remove control lives in the selected root's detail and is offered only for a
// user root, never an inherited one.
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

  // No Remove sits inline on a list row anymore; it lives in the detail.
  expect(container.querySelectorAll('button.btn.normal.danger').length).toBe(0)

  // Selecting the inherited root opens a locked detail with no Remove.
  await page.getByRole('button', { name: 'Select source base-skills' }).click()
  await vi.waitFor(() =>
    expect(container.querySelectorAll('button.btn.normal.danger').length).toBe(0),
  )

  // Selecting the user root opens its detail, which offers exactly one Remove.
  await page.getByRole('button', { name: 'Select source my-skills' }).click()
  await expect.element(page.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
  await vi.waitFor(() =>
    expect(container.querySelectorAll('button.btn.normal.danger').length).toBe(1),
  )
})

// Every source shows the skills it loads (glob-aware via its matched dirs), and
// selecting it opens a detail that lists them by name, so a root's contribution
// is visible.
test('selecting a source root opens a detail listing the skills it loads', async () => {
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
    seedSkill({ name: 'domain-pr', sourcePath: 'domain/.agents/skills/pr', sourceRoot: '*/.agents/skills' }),
    seedSkill({ name: 'frontend-pr', sourcePath: 'frontend/.agents/skills/pr', sourceRoot: '*/.agents/skills' }),
    seedSkill({ name: 'unrelated', sourcePath: 'other/skills/unrelated', sourceRoot: 'other/skills' }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  const { container } = render(SkillsPane)

  // The count reflects loaded skills, not matched directories.
  await expect.element(page.getByText('2 skills')).toBeInTheDocument()

  // Selecting the source opens its detail, which lists the skills the root loads,
  // by name. The `.source-skill` class is unique to the detail, so the source root
  // groups below do not leak into this assertion.
  await page.getByRole('button', { name: 'Select source */.agents/skills' }).click()
  await vi.waitFor(() => {
    const names = [...container.querySelectorAll('.source-skill')].map((li) =>
      li.textContent?.trim(),
    )

    expect(names).toEqual(['domain-pr', 'frontend-pr'])
  })
})

// Selecting a user root opens a detail whose Remove calls source.skill.remove with
// the root's exposure and path, so the destructive action moved cleanly off the
// list row into the detail.
test('the source detail Remove calls source.skill.remove for a user root', async () => {
  const state = seedState()

  state.config.sources.skills = [
    { path: 'my-skills', provenance: 'user', exposure: 'scoped', matched: ['my-skills'] },
  ]
  store.state = state
  store.section = 'skills'

  const remove = vi.spyOn(store, 'removeSkillSource')

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  await page.getByRole('button', { name: 'Select source my-skills' }).click()
  await page.getByRole('button', { name: 'Remove' }).click()

  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('scoped', 'my-skills'))
  remove.mockRestore()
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

// A root's exposure is tagged inline on its list row.
test('a root is tagged inline with its exposure', async () => {
  const state = seedState()

  state.config.sources.skills = [
    { path: 'my-skills', provenance: 'user', exposure: 'global', matched: ['my-skills'] },
    { path: 'team-skills', provenance: 'user', exposure: 'scoped', matched: ['team-skills'] },
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  const { container } = render(SkillsPane)

  // Each root carries its own exposure tag on its row.
  const tags = [...container.querySelectorAll('.source-row .tag')].map((tag) =>
    tag.textContent?.trim(),
  )

  expect(tags).toEqual(['global', 'scoped'])
})

// The global/scoped distinction is taught once, in a single help line, and that
// line lives in the add form beside the exposure choice it explains.
test('the add form carries one help line explaining global vs scoped', async () => {
  store.state = seedState()
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // The help line is in the add form, which opens in the detail panel.
  await page.getByRole('button', { name: 'Add source' }).click()

  await expect.element(page.getByText(/links a skill by its own name/)).toBeInTheDocument()
  await expect.element(page.getByText(/prefixes it with its folder/)).toBeInTheDocument()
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

  // Browse now lives in the add form, which opens in the detail panel.
  await page.getByRole('button', { name: 'Add source' }).click()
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

  // Browse now lives in the add form, which opens in the detail panel.
  await page.getByRole('button', { name: 'Add source' }).click()
  await page.getByRole('button', { name: 'Browse' }).click()

  await vi.waitFor(() => expect(pickPath).toHaveBeenCalledWith('folder'))
  await expect.element(page.getByLabelText('New skill source path')).toHaveValue('')
})

// The sources list is fixed-column: every row's tag and count land on the same
// rail no matter how wide the path or count is. The action column and inline
// expansion are gone, so the remaining rails are path / tag / count. Measure real
// rendered positions across rows of deliberately different widths.
test('the sources list aligns its columns across rows of differing widths', async () => {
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
    seedSkill({ name: 's1', sourcePath: 'x/s1', sourceRoot: 'x' }),
    seedSkill({ name: 's2', sourcePath: 'a/much/longer/path/.agents/skills/s2', sourceRoot: 'a/much/longer/path/.agents/skills' }),
    seedSkill({ name: 's3', sourcePath: 'a/much/longer/path/.agents/skills/s3', sourceRoot: 'a/much/longer/path/.agents/skills' }),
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

  // Scope to the list rows so the detail's own .tag (if a row is selected) cannot
  // leak in; the detail is unselected here, but scoping keeps the intent clear.
  const tags = [...container.querySelectorAll('.source-row .tag')]
  const paths = [...container.querySelectorAll('.source-row .path')]
  const counts = [...container.querySelectorAll('.source-row .count')]

  expect(tags.length).toBe(3)

  // Paths on one left rail, tags on one left rail, counts on one left rail: a
  // fixed-column grid keeps every rail aligned across rows of differing widths.
  expect(spread(paths, (r) => r.left)).toBeLessThanOrEqual(0.5)
  expect(spread(tags, (r) => r.left)).toBeLessThanOrEqual(0.5)
  expect(spread(counts, (r) => r.left)).toBeLessThanOrEqual(0.5)
})

// The add-root form mixes a text input, a .btn.normal Browse, an exposure select,
// a .btn.lead Add, and a .btn.normal Cancel. The prominence levels carry
// different default heights, so a ragged row is the failure mode. .field-row
// forces every control onto the full control height; measure the real rendered
// heights to prove they agree.
test('the add-root controls share one height across input, buttons, and select', async () => {
  store.state = seedState()
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  const { container } = render(SkillsPane)

  // The form opens in the detail panel.
  await page.getByRole('button', { name: 'Add source' }).click()
  await expect.element(page.getByLabelText('New skill source path')).toBeInTheDocument()

  const form = container.querySelector('.add-root') as HTMLElement
  const controls = [...form.querySelectorAll('input, select, button')]

  // input + Browse + select + Add + Cancel.
  expect(controls.length).toBe(5)

  const heights = controls.map((el) => el.getBoundingClientRect().height)

  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(0.5)
})
