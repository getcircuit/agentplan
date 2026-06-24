// Browser-mode e2e tests for the agentplan dashboard. They mount real Svelte 5
// components in headless Chromium and assert the four shipped behaviors the way
// a user sees them:
//   1. Optimistic toggles flip instantly and the working column never dims.
//   2. An MCP edit never sends a secret value the UI never saw.
//   3. Secret keys can be removed or added value-blind.
//   4. Declared-but-unmatched instruction patterns are flagged.
//   5. Inherited skill roots surface with an existence flag.
//   6. Harness rows show the human label, never the raw agent id.
import { render } from 'vitest-browser-svelte'
import { page } from '@vitest/browser/context'
import { expect, test, vi, beforeEach } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import type {
  ConfigOp,
  McpServer,
  Preference,
  ResolvedState,
  Skill,
  Source,
  Target,
} from './types'

// One in-flight mutation captor, shared across tests. Each test inspects the
// last op it received. `applyConfigOp` resolves with the current seed so the
// store re-renders from authoritative state, mirroring the real server.
const applyConfigOp = vi.fn<(op: ConfigOp) => Promise<unknown>>()
// Captor for the native folder/file picker so Browse tests can stub the chosen path.
const pickPath = vi.fn<(kind: 'folder' | 'file') => Promise<string | null>>()

vi.mock('./api', () => ({
  applyConfigOp: (op: ConfigOp) => applyConfigOp(op),
  fetchState: vi.fn(),
  pickPath: (kind: 'folder' | 'file') => pickPath(kind),
  ApiError: class extends Error {},
}))

// The store is a singleton; importing it here gives every test the same
// instance the components read from. Imported after the mock so the store wires
// to the stubbed api module.
const { store } = await import('./store.svelte')

// A full, valid ResolvedState. Tests override slices of the returned object
// before rendering. Building it fresh per test keeps them independent.
function seedState(): ResolvedState {
  return {
    config: {
      path: '/ws/agentplan.jsonc',
      skills: [],
      targets: [],
      skillsets: [],
      mcp: [],
      sources: { skills: [], instructions: [] },
      preferences: [],
      groupAmbients: {},
    },
    plan: {
      skills: {
        status: 'synced',
        enabled: 0,
        disabled: 0,
        total: 0,
        problems: [],
        globalSkills: [],
        skills: [],
        unmanagedRuntimeSkills: [],
      },
    },
    disk: {
      mcp: null,
      harnesses: {},
    },
    environment: { agents: [] },
  }
}

// A resolved skill with sensible defaults. `source` doubles as the exact
// preference key (matching the store's skillKeyOf), so a `reason.pattern` equal
// to it reads as an exact user override.
function seedSkill(overrides: Partial<Skill> = {}): Skill {
  const source = overrides.source ?? 'demo:demo'
  return {
    name: 'demo',
    source,
    // Core tags namespace from the same authoritative source the key is minted
    // from, so default it from the effective source; an explicit override wins.
    namespace: source.split(':')[0] || 'demo',
    enabled: true,
    description: 'A demo skill.',
    skillsets: [],
    reason: { pattern: 'demo:demo', via: 'manifest', kind: 'exact', label: 'demo' },
    provenance: 'inherited',
    ...overrides,
  }
}

function localMcpServer(overrides: Partial<McpServer> = {}): McpServer {
  return {
    name: 'knip',
    type: 'local',
    enabled: true,
    provenance: 'user',
    materializedTargets: [],
    command: 'npx',
    args: ['@knip/mcp'],
    envKeys: ['GITHUB_TOKEN'],
    ...overrides,
  }
}

beforeEach(() => {
  applyConfigOp.mockReset()
  pickPath.mockReset()
  pickPath.mockResolvedValue(null)
  // Default: resolve immediately with the current authoritative state so the
  // optimistic map clears and the UI reconciles. Individual tests override.
  applyConfigOp.mockImplementation(async () => ({
    state: store.state ?? seedState(),
    warnings: [],
  }))
  // Reset every piece of store state tests touch, so order never matters.
  store.state = seedState()
  store.section = 'skills'
  store.busy = false
  store.error = null
  store.expandedRows = new Set()
  store.collapsedGroups = new Set()
  store.optimistic = new Map()
  store.skillFilter = ''
})

// 1. Optimistic toggle: the visual on/off state flips before the mutation
// resolves, and App's working column is never dimmed while busy.
test('toggle flips instantly while the mutation is still pending', async () => {
  // A mutation that never resolves during the test, so any flip we observe must
  // come from the optimistic intent map, not the round-trip.
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  state.config.targets = [
    {
      agentId: 'claudeCode',
      label: 'Claude Code',
      state: 'enabled',
      active: true,
      provenance: 'user',
    },
  ]
  store.state = state
  store.section = 'harnesses'

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default
  render(HarnessesPane)

  const toggle = page.getByRole('switch', { name: 'Toggle harness Claude Code' })
  await expect.element(toggle).toHaveAttribute('aria-checked', 'true')

  await toggle.click()

  // The flip is immediate: the optimistic intent says off even though the
  // mutation promise is still pending (it never resolves).
  await expect.element(toggle).toHaveAttribute('aria-checked', 'false')
  expect(store.busy).toBe(true)
})

test('App working column is not dimmed while a mutation is in flight', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  state.config.targets = [
    {
      agentId: 'claudeCode',
      label: 'Claude Code',
      state: 'enabled',
      active: true,
      provenance: 'user',
    },
  ]
  store.state = state
  store.section = 'harnesses'

  const App = (await import('./App.svelte')).default
  const { container } = render(App)

  const toggle = page.getByRole('switch', { name: 'Toggle harness Claude Code' })
  await toggle.click()
  expect(store.busy).toBe(true)

  // The old `.app.busy .body { opacity }` dim is gone. The body region must
  // render at full opacity even though the app is busy.
  const body = container.querySelector('.body') as HTMLElement
  expect(body).not.toBeNull()
  const opacity = getComputedStyle(body).opacity
  expect(Number(opacity)).toBe(1)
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
  expect(container.querySelector('.lock')).not.toBeNull()

  // The two rows that resolve to no file (matches-nothing, not-found) stay flat
  // with no disclosure control; only the resolving literal is expandable.
  expect(container.querySelectorAll('.accordion').length).toBe(1)
})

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
  expect(container.querySelectorAll('button.danger').length).toBe(1)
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

// The same Browse affordance on Instructions picks a FILE (not a folder) and
// drops its workspace-relative path into the pattern field.
test('Browse on instructions fills the pattern with the picked file', async () => {
  store.state = seedState()
  store.section = 'instructions'
  pickPath.mockResolvedValue('../shared/AGENTS.md')

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  render(InstructionsPane)

  await page.getByRole('button', { name: 'Browse' }).click()

  await expect
    .element(page.getByLabelText('New instruction pattern'))
    .toHaveValue('../shared/AGENTS.md')
  expect(pickPath).toHaveBeenCalledWith('file')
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

// The add-root form mixes a text input, a .secondary Browse, an exposure select,
// and a .primary Add. The button roles carry different default heights, so a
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

// 6. Harness rows render the human label, never the raw agent id.
test('harness rows show the pretty label, not the raw agent id', async () => {
  const state = seedState()
  const target: Target = {
    agentId: 'claudeCode',
    label: 'Claude Code',
    state: 'enabled',
    active: true,
    provenance: 'user',
  }
  state.config.targets = [target]
  store.state = state
  store.section = 'harnesses'

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default
  const { container } = render(HarnessesPane)

  await expect.element(page.getByText('Claude Code')).toBeInTheDocument()
  // The raw id must not appear as visible text anywhere in the rendered pane.
  expect(container.textContent).not.toContain('claudeCode')
})

// 7. A namespace master control writes a wildcard rule (`<ns>:*`), not per-skill
// keys: bulk-disabling a whole namespace is one op against its wildcard. The
// `* enabled` ambient makes the children genuinely on, so disabling the group is
// a real override that writes `<ns>:* disabled`, not a redundant restatement.
test('namespace master toggle writes skill.set with the <ns>:* key', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
  ]
  // The namespace's ambient is the enabling `*` default, so disabling it is a
  // real override rather than a restatement.
  state.config.groupAmbients = { 'shared:*': 'enabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', source: 'shared:alpha', enabled: true }),
    seedSkill({ name: 'beta', source: 'shared:beta', enabled: true }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  // Both children are on, so the namespace master reads "on"; clicking it
  // disables the whole namespace via the single `shared:*` rule.
  const master = page.getByRole('switch', { name: 'Toggle namespace shared' })
  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>
  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('shared:*')
  expect(op.state).toBe('disabled')
})

// 7b. The master is rule-first: with a set group rule it reflects THAT rule, not
// the children. Disabling the whole namespace and re-enabling one skill leaves
// the master reading off (the rule), and the diverging member shows as an
// exception annotation rather than turning the master ambiguous.
test('the namespace master reflects the group rule and annotates exceptions', async () => {
  const state = seedState()
  // The whole namespace is disabled by a group rule, but one skill is re-enabled.
  state.config.preferences = [
    { key: 'shared:*', state: 'disabled', provenance: 'user', kind: 'group' },
  ]
  state.config.skills = [
    seedSkill({ name: 'alpha', source: 'shared:alpha', enabled: false }),
    seedSkill({
      name: 'beta',
      source: 'shared:beta',
      enabled: true,
      reason: { pattern: 'shared:beta', via: 'manifest', kind: 'exact', label: 'beta' },
      provenance: 'user',
    }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  // The master reads the rule (disabled -> off), never stuck on mixed.
  const master = page.getByRole('switch', { name: 'Toggle namespace shared' })
  await expect.element(master).toHaveAttribute('aria-checked', 'false')

  // The one re-enabled member diverges from the disabled rule, so the group
  // surfaces a quiet "1 set elsewhere" annotation.
  await expect.element(page.getByText('1 set elsewhere')).toBeInTheDocument()
})

// 7c. The stuck-bug fix: a member held off by a MORE-specific cross-cutting rule
// (`*:.agents/skills/pr`) than the group's own wildcard, with no `<ns>:*` rule
// set. The master must stay clickable and produce a definite enable op, never
// stick on mixed. Once the rule lands, the master reflects it and the member
// held off surfaces as an exception.
test('the namespace master is clickable when a cross-cutting rule holds a member off', async () => {
  // The cross-cutting rule that holds `pr` disabled in every namespace, more
  // specific than `web-packages:*` and so winning over it.
  const crossCutting = { pattern: '*:.agents/skills/pr', via: 'wildcard' }
  const members: Skill[] = [
    seedSkill({ name: 'changeset', source: 'web-packages:changeset', enabled: true }),
    seedSkill({ name: 'coding', source: 'web-packages:coding', enabled: true }),
    seedSkill({
      name: 'pr',
      source: 'web-packages:pr',
      enabled: false,
      reason: crossCutting,
      provenance: 'inherited',
    }),
  ]

  // The server response after the click: the new `web-packages:*` enabled rule is
  // set, `pr` is still held off by its more-specific cross-cutting rule.
  applyConfigOp.mockImplementation(async () => {
    const next = seedState()
    next.config.preferences = [
      {
        key: 'web-packages:*',
        state: 'enabled',
        provenance: 'user',
        kind: 'group',
      },
    ]
    next.config.skills = members
    return { state: next, warnings: [] }
  })

  const state = seedState()
  // No `web-packages:*` rule is set yet: the group has no rule of its own.
  state.config.preferences = []
  state.config.skills = members
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  // The master is clickable and writes a single enable rule against `<ns>:*`,
  // proving it is not stuck: clicking from the no-rule state enables the group.
  const master = page.getByRole('switch', { name: 'Toggle namespace web-packages' })
  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>
  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('web-packages:*')
  expect(op.state).toBe('enabled')

  // After the rule lands, the master reflects it (enabled -> on) and the `pr`
  // member, still held off by the cross-cutting rule, is a single exception.
  await expect.element(master).toHaveAttribute('aria-checked', 'true')
  await expect.element(page.getByText('1 set elsewhere')).toBeInTheDocument()
})

// 7d. The reported bug: a `mixed` master (no group rule, children disagree) over
// an ambient that already equals the "enable" direction. Committing toward that
// ambient would write nothing (it restates the default), leaving the master stuck
// on mixed and the click a silent no-op. The fix commits AWAY from the ambient, so
// clicking writes `<ns>:* disabled` and the group actually turns off.
test('a mixed master with an enabling ambient commits to disabled, never a no-op', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  // `* enabled` makes the children genuinely on; `beta` is held off (e.g. by a
  // more-specific rule), so the namespace reads "mixed" with no `frontend:*` rule.
  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
  ]
  // The namespace's ambient is the enabling `*` default, so committing toward it
  // would be a no-op; the master must commit away from it.
  state.config.groupAmbients = { 'frontend:*': 'enabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', source: 'frontend:alpha', enabled: true }),
    seedSkill({ name: 'beta', source: 'frontend:beta', enabled: false }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  const master = page.getByRole('switch', { name: 'Toggle namespace frontend' })
  await master.click()

  // Away from the enabling ambient: a real `frontend:* disabled` override, not the
  // silent unset that left the old master stuck.
  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>
  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('frontend:*')
  expect(op.state).toBe('disabled')
})

// 7d-min. Minimal config preserved: toggling a group BACK to its ambient default
// unsets the user rule rather than writing a redundant restatement. A user
// `frontend:* disabled` over an enabling ambient reads "off"; clicking targets
// "enabled", which equals the ambient, so the minimal op is an unset.
test('toggling a group back to its ambient default unsets the rule', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
    { key: 'frontend:*', state: 'disabled', provenance: 'user', kind: 'group' },
  ]
  // With the user rule removed, the namespace falls back to the enabling `*`
  // default, so re-enabling restates the ambient and the minimal op is an unset.
  state.config.groupAmbients = { 'frontend:*': 'enabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', source: 'frontend:alpha', enabled: false }),
    seedSkill({ name: 'beta', source: 'frontend:beta', enabled: false }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  const master = page.getByRole('switch', { name: 'Toggle namespace frontend' })
  await master.click()

  // Enabling restates the ambient `* enabled`, so the minimal op removes the rule.
  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.unset' }>
  expect(op.kind).toBe('skill.unset')
  expect(op.key).toBe('frontend:*')
})

// 7e. A real override IS written: an inherited base `shared:* disabled` is the
// ambient default, so toggling the master to "enabled" diverges from it and must
// write the rule. The inherited rule makes the master read "off", so the click
// targets `enabled` (MasterControl: off -> enabled).
test('master toggle writes a rule that overrides an inherited base default', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  // The base disables this namespace; the global default would otherwise enable.
  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
    {
      key: 'shared:*',
      state: 'disabled',
      provenance: 'inherited',
      kind: 'group',
    },
  ]
  // The base disables this namespace, so its ambient is disabled; enabling it
  // from the master is a real divergence that writes the rule.
  state.config.groupAmbients = { 'shared:*': 'disabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', source: 'shared:alpha', enabled: false }),
    seedSkill({ name: 'beta', source: 'shared:beta', enabled: false }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  // The inherited `shared:* disabled` makes the master read "off"; clicking it
  // targets `enabled`, which overrides the base default, so a rule is written.
  const master = page.getByRole('switch', { name: 'Toggle namespace shared' })
  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>
  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('shared:*')
  expect(op.state).toBe('enabled')
})

// 7f. Disabling against an enabling ambient writes the override: `* enabled` makes
// the namespace on, so toggling the master to "disabled" is a real divergence and
// must write `<ns>:* disabled`. Children all on with no rule make the master read
// "on", so the click targets `disabled` (MasterControl: on -> disabled).
test('master toggle writes a disable rule when the ambient default is enabled', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
  ]
  // The namespace's ambient is the enabling `*` default, so disabling it writes
  // a real `frontend:* disabled` override.
  state.config.groupAmbients = { 'frontend:*': 'enabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', source: 'frontend:alpha', enabled: true }),
    seedSkill({ name: 'beta', source: 'frontend:beta', enabled: true }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  const master = page.getByRole('switch', { name: 'Toggle namespace frontend' })
  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>
  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('frontend:*')
  expect(op.state).toBe('disabled')
})

// 8a. Resetting a user-overridden skill unsets its exact key.
test('reset-to-default on a skill calls skill.unset with the exact key', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  // A skill whose winning rule is the user's own exact key (source == pattern).
  state.config.skills = [
    seedSkill({
      name: 'pinned',
      source: 'shared:pinned',
      enabled: true,
      provenance: 'user',
      reason: { pattern: 'shared:pinned', via: 'manifest', kind: 'exact', label: 'pinned' },
    }),
  ]
  store.state = state
  store.section = 'skills'
  store.expandedRows = new Set(['shared:pinned'])

  const SkillsPane = (await import('./SkillsPane.svelte')).default
  render(SkillsPane)

  await page.getByRole('button', { name: 'Reset to default' }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.unset' }>
  expect(op.kind).toBe('skill.unset')
  expect(op.key).toBe('shared:pinned')
})

// 8c. The whole harness row IS the switch: clicking the row body (the label,
// nowhere near the pill) flips the gate via target.set. The row is one accessible
// control, so this is the same switch a keyboard user operates.
test('clicking a harness row toggles the target', async () => {
  applyConfigOp.mockImplementation(() => new Promise<never>(() => {}))

  const state = seedState()
  state.config.targets = [
    {
      agentId: 'claudeCode',
      label: 'Claude Code',
      state: 'enabled',
      active: true,
      provenance: 'user',
    },
  ]
  store.state = state
  store.section = 'harnesses'

  const HarnessesPane = (await import('./HarnessesPane.svelte')).default
  render(HarnessesPane)

  // Click the label text, not the pill, to prove the whole strip is the target.
  await page.getByText('Claude Code').click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'target.set' }>
  expect(op.kind).toBe('target.set')
  expect(op.agentId).toBe('claudeCode')
  expect(op.state).toBe('disabled')
})

// 8c. The global "Reset changes" control is enabled when the user has any
// override, and a two-step confirm wipes every override via a single
// `config.reset` op.
test('reset changes confirms then calls config.reset once', async () => {
  const state = seedState()
  // One user override is enough to enable the control.
  state.config.preferences = [
    { key: 'frontend:*', state: 'disabled', provenance: 'user', kind: 'group' },
  ]
  store.state = state

  const Sidebar = (await import('./Sidebar.svelte')).default
  render(Sidebar)

  // The control is enabled and does nothing until confirmed.
  const reset = page.getByRole('button', { name: 'Reset changes' })
  await expect.element(reset).toBeEnabled()
  await reset.click()
  expect(applyConfigOp).not.toHaveBeenCalled()

  // Confirming fires exactly one config.reset op.
  await page.getByRole('button', { name: 'Confirm' }).click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'config.reset' }>
  expect(op.kind).toBe('config.reset')
})

// 8d. With nothing to reset (no user overrides), the control is disabled and a
// click is inert.
test('reset changes is disabled when there is nothing to reset', async () => {
  // Default seedState() has no user overrides on any surface.
  store.state = seedState()

  const Sidebar = (await import('./Sidebar.svelte')).default
  render(Sidebar)

  const reset = page.getByRole('button', { name: 'Reset changes' })
  await expect.element(reset).toBeDisabled()
  await reset.click({ force: true })
  expect(applyConfigOp).not.toHaveBeenCalled()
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

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  // The covered badge appears on the pattern row (a glob can also tag its files
  // "covered" once expanded, so scope this assertion to the row's Badge).
  await expect.element(page.getByText('covered').first()).toBeInTheDocument()
  // It is neither of the failure states.
  expect(container.textContent).not.toContain('file not found')
  expect(container.textContent).not.toContain('matches nothing')
  // No red failure badge is painted for a redundant glob.
  expect(container.querySelector('.badge.danger')).toBeNull()
})

// 9b. A literal pattern that resolves to a file is expandable, and expanding it
// reveals the read-only content that file contributes to AGENTS.md.
test('a literal pattern expands to read its content', async () => {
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

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  // The row shows the pattern and its file count, and carries a disclosure
  // control: a resolving literal now expands to read the content it contributes.
  await expect.element(page.getByText('AGENTS.role.md')).toBeInTheDocument()
  await expect.element(page.getByText('1 file', { exact: true })).toBeInTheDocument()
  const header = container.querySelector('button[aria-expanded]') as HTMLButtonElement
  expect(header).not.toBeNull()
  header.click()

  // The file's content is rendered read-only below its path header.
  await expect.element(page.getByText('Product web engineer.')).toBeInTheDocument()
  const body = container.querySelector('.file-content') as HTMLElement
  expect(body).not.toBeNull()
})

// 9c. A covered glob fans out across files, so it IS expandable. Expanding it
// lists every file it matches, each marked covered because an earlier pattern
// already contributed them all (the glob contributes none of its own).
test('a covered glob expands to show its matched files as covered', async () => {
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

  const InstructionsPane = (await import('./InstructionsPane.svelte')).default
  const { container } = render(InstructionsPane)

  // The glob is expandable: clicking its disclosure header reveals the matched
  // files. (Literals never render an accordion, so this one must be present.)
  // The header is the only button carrying aria-expanded; the Copy button shares
  // the pattern text, so scope to the disclosure control directly.
  const header = container.querySelector('button[aria-expanded]') as HTMLButtonElement
  expect(header).not.toBeNull()
  header.click()

  // Both matched files are revealed, and both are tagged covered because the
  // glob contributes none of them (every match was claimed earlier).
  await expect.element(page.getByText('AGENTS.role.md')).toBeInTheDocument()
  await expect.element(page.getByText('AGENTS.user.md')).toBeInTheDocument()
  const coveredFiles = container.querySelectorAll('.file.covered')
  expect(coveredFiles.length).toBe(2)
})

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
