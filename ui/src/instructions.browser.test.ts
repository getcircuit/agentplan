// Instruction sources: declared-but-unmatched patterns are flagged, covered globs
// read as covered rather than as errors, selecting a pattern opens a detail that
// reads its read-only content, covered globs list their matched files as covered,
// and the Browse affordance picks a file into the pattern field. The pane is
// master-detail: a row IS a selectable item, and Copy / Remove live in the detail.
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import type { Source } from './types'
import {
  applyConfigOp,
  pickPath,
  importStore,
  setupStore,
} from './test-harness'
import { seedState } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// 4. Every declared instruction pattern is shown, including ones that resolve to
// nothing, each flagged with the right badge.
test('instructions flag declared-but-unmatched patterns', async () => {
  const state = seedState()
  const instructions: Source[] = [
    {
      path: '*.potato',
      provenance: 'user',
      match: {
        files: [],
        isGlob: true,
        covered: false,
        matched: [],
        resolution: 'matches-nothing',
        contents: {},
      },
    },
    {
      path: 'fasfdas',
      provenance: 'user',
      match: {
        files: [],
        isGlob: false,
        covered: false,
        matched: [],
        resolution: 'not-found',
        contents: {},
      },
    },
    {
      path: 'AGENTS.base.md',
      provenance: 'inherited',
      match: {
        files: ['AGENTS.base.md'],
        isGlob: false,
        covered: false,
        matched: ['AGENTS.base.md'],
        resolution: 'files',
        contents: {},
      },
    },
  ]

  state.config.sources.instructions = instructions
  store.state = state
  store.section = 'instructions'
  store.selected = {}

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  // The glob that matches nothing reads as a warning, never a hard error.
  await expect.element(page.getByText('*.potato')).toBeInTheDocument()
  await expect.element(page.getByText('matches nothing')).toBeInTheDocument()

  // The literal that finds no file is the one real failure here.
  await expect.element(page.getByText('fasfdas')).toBeInTheDocument()
  await expect.element(page.getByText('file not found')).toBeInTheDocument()

  // The inherited literal that resolves, shown with its file count and a lock.
  await expect.element(page.getByText('AGENTS.base.md')).toBeInTheDocument()
  await expect.element(page.getByText('1 file', { exact: true })).toBeInTheDocument()
  // The inherited row renders its provenance lock in the list.
  expect(container.querySelector('.lock')).not.toBeNull()

  // Every pattern is a selectable row (a single role="button" item); none nests
  // a second control, so the count of selectable rows equals the pattern count.
  const rows = container.querySelectorAll('[role="button"][aria-label^="Select pattern"]')

  expect(rows.length).toBe(3)
})

// The same Browse affordance on Instructions picks a FILE (not a folder) and
// drops its workspace-relative path into the pattern field.
test('Browse on instructions fills the pattern with the picked file', async () => {
  store.state = seedState()
  store.section = 'instructions'
  store.selected = {}
  pickPath.mockResolvedValue('../shared/AGENTS.md')

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default

  render(InstructionsPane)

  await page.getByRole('button', { name: 'Browse' }).click()

  await expect
    .element(page.getByLabelText('New instruction pattern'))
    .toHaveValue('../shared/AGENTS.md')
  expect(pickPath).toHaveBeenCalledWith('file')
})

// The empty placeholder shows when nothing is selected, and selecting a pattern
// opens its content detail.
test('selecting a pattern opens its content detail; empty placeholder otherwise', async () => {
  const state = seedState()

  state.config.sources.instructions = [
    {
      path: 'AGENTS.role.md',
      provenance: 'user',
      match: {
        files: ['AGENTS.role.md'],
        isGlob: false,
        covered: false,
        matched: ['AGENTS.role.md'],
        resolution: 'files',
        contents: { 'AGENTS.role.md': '# Role\nProduct web engineer.' },
      },
    },
  ]
  store.state = state
  store.section = 'instructions'
  store.selected = {}

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default

  render(InstructionsPane)

  // Nothing selected: the educative empty placeholder is shown and the content
  // is not yet rendered.
  await expect
    .element(page.getByText('Select a pattern to read the content it contributes.'))
    .toBeInTheDocument()
  expect(page.getByText('Product web engineer.').elements().length).toBe(0)

  // Selecting the pattern opens its detail and reads the content it contributes.
  await page.getByRole('button', { name: /^Select pattern .*AGENTS\.role\.md for universal$/ }).click()
  await expect.element(page.getByText('Product web engineer.')).toBeInTheDocument()
})

test('same-path audiences select independently and removing a harness-limited entry keeps its audience', async () => {
  const state = seedState()

  state.config.sources.instructions = [
    {
      path: 'shared.md',
      provenance: 'user',
      match: {
        files: ['shared.md'],
        isGlob: false,
        covered: false,
        matched: ['shared.md'],
        resolution: 'files',
        contents: { 'shared.md': '# Universal' },
      },
    },
    {
      path: 'shared.md',
      key: 'shared.md\0claude-code',
      harnesses: ['claude-code'],
      provenance: 'user',
      match: {
        files: ['shared.md'],
        isGlob: false,
        covered: false,
        matched: ['shared.md'],
        resolution: 'files',
        contents: { 'shared.md': '# Claude' },
      },
    },
  ]
  store.state = state
  store.section = 'instructions'

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)
  const rows = [
    ...container.querySelectorAll<HTMLElement>(
      '[role="button"][aria-label^="Select pattern"]',
    ),
  ]

  expect(rows).toHaveLength(2)
  expect(rows[0]?.getAttribute('aria-label')).toContain('for universal')
  expect(rows[1]?.getAttribute('aria-label')).toContain('for claude-code')
  expect(rows[0]?.getAttribute('aria-label')).not.toBe(
    rows[1]?.getAttribute('aria-label'),
  )
  rows[0].click()
  await vi.waitFor(() => {
    expect(rows[0].getAttribute('aria-current')).toBe('true')
    expect(rows[1].getAttribute('aria-current')).toBeNull()
  })
  expect(page.getByText(/Targets .* instruction bridges/).elements()).toHaveLength(0)

  rows[1].click()
  await vi.waitFor(() => {
    expect(rows[0].getAttribute('aria-current')).toBeNull()
    expect(rows[1].getAttribute('aria-current')).toBe('true')
  })
  await expect
    .element(page.getByText('Feeds only the claude-code instruction files, not AGENTS.md.'))
    .toBeInTheDocument()

  await page.getByRole('button', { name: 'Remove' }).click()
  expect(applyConfigOp).toHaveBeenCalledWith({
    kind: 'source.instruction.remove',
    pattern: 'shared.md',
    harnesses: ['claude-code'],
  })
})

// 9. A covered glob (matches files already contributed by an earlier pattern) is
// rendered as a quiet `covered` badge, never as a red error.
test('a covered glob renders as covered, not as an error', async () => {
  const state = seedState()

  state.config.sources.instructions = [
    {
      path: 'docs/*.md',
      provenance: 'user',
      match: {
        files: [],
        isGlob: true,
        covered: true,
        matched: ['docs/one.md'],
        resolution: 'covered',
        contents: {},
      },
    },
  ]
  store.state = state
  store.section = 'instructions'
  store.selected = {}

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  // The covered badge appears on the pattern row.
  await expect.element(page.getByText('covered').first()).toBeInTheDocument()
  // It is neither of the failure states.
  expect(container.textContent).not.toContain('file not found')
  expect(container.textContent).not.toContain('matches nothing')
  // No red failure badge is painted for a redundant glob.
  expect(container.querySelector('.badge.danger')).toBeNull()
})

// 9b. A literal pattern that resolves to a file opens a detail that reads the
// read-only content that file contributes to AGENTS.md.
test('selecting a literal pattern reads its content', async () => {
  const state = seedState()

  state.config.sources.instructions = [
    {
      path: 'AGENTS.role.md',
      provenance: 'user',
      match: {
        files: ['AGENTS.role.md'],
        isGlob: false,
        covered: false,
        matched: ['AGENTS.role.md'],
        resolution: 'files',
        contents: { 'AGENTS.role.md': '# Role\nProduct web engineer.' },
      },
    },
  ]
  store.state = state
  store.section = 'instructions'
  store.selected = {}

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  // The row shows the pattern and its file count; selecting it opens the detail.
  await expect.element(page.getByText('AGENTS.role.md')).toBeInTheDocument()
  await expect.element(page.getByText('1 file', { exact: true })).toBeInTheDocument()
  await page.getByRole('button', { name: /^Select pattern .*AGENTS\.role\.md for universal$/ }).click()

  // The file's content is rendered read-only below its path header.
  await expect.element(page.getByText('Product web engineer.')).toBeInTheDocument()
  const body = container.querySelector('.file-content') as HTMLElement

  expect(body).not.toBeNull()
})

// 9b-bis. A literal resolves to itself, so its detail must NOT add a second
// Copy button: the file equals the pattern, whose own Copy (in the header) already
// covers it. Only the header's pattern Copy remains.
test('a literal does not repeat its Copy button in the detail', async () => {
  const state = seedState()

  state.config.sources.instructions = [
    {
      path: 'AGENTS.role.md',
      provenance: 'user',
      match: {
        files: ['AGENTS.role.md'],
        isGlob: false,
        covered: false,
        matched: ['AGENTS.role.md'],
        resolution: 'files',
        contents: { 'AGENTS.role.md': '# Role' },
      },
    },
  ]
  store.state = state
  store.section = 'instructions'
  store.selected = {}

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  await page.getByRole('button', { name: /^Select pattern .*AGENTS\.role\.md for universal$/ }).click()
  await expect.element(page.getByText('# Role')).toBeInTheDocument()

  // Exactly one Copy (the header's pattern Copy). The file row adds none, because
  // the file IS the pattern; a second Copy of the same path would be redundant.
  const copies = [...container.querySelectorAll('button.copy')]

  expect(copies.length).toBe(1)
  expect(copies[0].getAttribute('aria-label')).toMatch(/^Copy pattern/)
})

// 9b-ter. A glob fans out to concrete files whose paths differ from the glob
// string, so each matched file keeps its own Copy (those are not redundant).
test('a glob keeps a Copy on each matched file in the detail', async () => {
  const state = seedState()

  state.config.sources.instructions = [
    {
      path: 'docs/*.md',
      provenance: 'user',
      match: {
        files: ['docs/a.md', 'docs/b.md'],
        isGlob: true,
        covered: false,
        matched: ['docs/a.md', 'docs/b.md'],
        resolution: 'files',
        contents: {},
      },
    },
  ]
  store.state = state
  store.section = 'instructions'
  store.selected = {}

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  await page.getByRole('button', { name: /^Select pattern .*docs\/\*\.md for universal$/ }).click()
  await expect.element(page.getByText(/docs\/a\.md$/)).toBeInTheDocument()

  // The header's pattern Copy (the glob) plus one Copy per matched file: three
  // total, all distinct values, so none is redundant.
  const copies = [...container.querySelectorAll('button.copy')]

  expect(copies.length).toBe(3)
})

// 9c. A covered glob fans out across files, so selecting it lists every file it
// matches, each marked covered because an earlier pattern already contributed
// them all (the glob contributes none of its own).
test('a covered glob detail shows its matched files as covered', async () => {
  const state = seedState()

  state.config.sources.instructions = [
    {
      path: 'AGENTS.*.md',
      provenance: 'user',
      match: {
        files: [],
        isGlob: true,
        covered: true,
        matched: ['AGENTS.role.md', 'AGENTS.user.md'],
        resolution: 'covered',
        contents: {},
      },
    },
  ]
  store.state = state
  store.section = 'instructions'
  store.selected = {}

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  // Selecting the glob opens its detail, listing the matched files.
  await page.getByRole('button', { name: /^Select pattern .*AGENTS\.\*\.md for universal$/ }).click()

  // Both matched files are revealed, and both are tagged covered because the
  // glob contributes none of them (every match was claimed earlier).
  await expect.element(page.getByText(/AGENTS\.role\.md$/)).toBeInTheDocument()
  await expect.element(page.getByText(/AGENTS\.user\.md$/)).toBeInTheDocument()
  const coveredFiles = container.querySelectorAll('.file.covered')

  expect(coveredFiles.length).toBe(2)
})

test('a home config describes user-level instruction files instead of AGENTS.md', async () => {
  const state = seedState()

  state.config.atHome = true
  state.config.sources.instructions = [
    {
      path: 'rules.md',
      provenance: 'user',
      harnesses: ['codex'],
      match: {
        files: ['rules.md'],
        isGlob: false,
        covered: false,
        matched: ['rules.md'],
        resolution: 'files',
        contents: {},
      },
    },
  ]
  store.state = state
  store.section = 'instructions'
  store.selected = {}

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  await expect
    .element(page.getByText(/feed every agent's user-level instruction file/))
    .toBeInTheDocument()
  container
    .querySelector<HTMLElement>('[role="button"][aria-label^="Select pattern"]')
    ?.click()
  await expect
    .element(page.getByText('Feeds only the codex user-level instruction files.'))
    .toBeInTheDocument()
  expect(page.getByText(/not AGENTS\.md/).elements()).toHaveLength(0)
})
