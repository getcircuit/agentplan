// Source root master control: a master writes a single path glob rule, reflects
// the group rule rather than the children, stays clickable when a name rule
// holds a member off, commits away from an enabling ambient, unsets when toggled
// back to the ambient default, and writes the override when it diverges from an
// inherited base default.
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { expect, test, vi } from 'vitest'

// Load the real global stylesheet so design-system tokens (--control-height),
// the .field-row form layout, and the button roles are actually applied. Without
// it the suite renders unstyled controls and any layout assertion is meaningless.
import './app.css'

import type { ConfigOp, Skill, SkillReason } from './types'
import { applyConfigOp, deferMutationResponse, importStore, setupStore } from './test-harness'
import { seedState, seedSkill, skillRoots } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// 7. A source root master control writes a path glob rule (`<root>/**`), not
// per-skill keys: bulk-disabling a whole root is one op against its glob. The
// `* enabled` ambient makes the children genuinely on, so disabling the group is
// a real override that writes `<root>/** disabled`, not a redundant restatement.
test('source root master toggle writes skill.set with the <root>/** key', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

  const state = seedState()

  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
  ]
  // The source root's ambient is the enabling `*` default, so disabling it is a
  // real override rather than a restatement.
  state.config.groupAmbients = { 'base/**': 'enabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', sourcePath: 'base/alpha', sourceRoot: 'base', enabled: true }),
    seedSkill({ name: 'beta', sourcePath: 'base/beta', sourceRoot: 'base', enabled: true }),
  ]
  state.config.sources.skills = skillRoots(state.config.skills)
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // Both children are on, so the source root master reads "on"; clicking it
  // disables the whole source root via the single `base/**` rule.
  const master = page.getByRole('checkbox', { name: 'Toggle source base' })

  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>

  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('base/**')
  expect(op.state).toBe('disabled')
})

// 7b. The master is rule-first: with a set group rule it reflects THAT rule, not
// the children. Disabling the whole source root and re-enabling one skill leaves
// the master reading off (the rule), and the diverging member shows as an
// exception annotation rather than turning the master ambiguous.
test('the source root master reflects the group rule and annotates exceptions', async () => {
  const state = seedState()

  // The whole source root is disabled by a group rule, but one skill is re-enabled.
  state.config.preferences = [
    { key: 'base/**', state: 'disabled', provenance: 'user', kind: 'path-glob' },
  ]
  state.config.skills = [
    seedSkill({ name: 'alpha', sourcePath: 'base/alpha', sourceRoot: 'base', enabled: false }),
    seedSkill({
      name: 'beta',
      sourcePath: 'base/beta', sourceRoot: 'base',
      enabled: true,
      reason: { pattern: 'base/beta', kind: 'path', label: 'beta' },
      provenance: 'user',
    }),
  ]
  state.config.sources.skills = skillRoots(state.config.skills)
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // The master reads the rule (disabled -> off), never stuck on mixed.
  const master = page.getByRole('checkbox', { name: 'Toggle source base' })

  await expect.element(master).toHaveAttribute('aria-checked', 'false')

  // The one re-enabled member diverges from the disabled rule, so the group
  // surfaces a quiet "1 set elsewhere" annotation.
  await expect.element(page.getByText('1 set elsewhere')).toBeInTheDocument()
})

// 7c. The stuck-bug fix: a member held off by a MORE-specific name rule (`pr`)
// than the group's own path glob, with no `<root>/**` rule
// set. The master must stay clickable and produce a definite enable op, never
// stick on mixed. Once the rule lands, the master reflects it and the member
// held off surfaces as an exception.
test('the source root master is clickable when a name rule holds a member off', async () => {
  // The name rule that holds `pr` disabled wherever it lives, more
  // specific than `libraries/**` and so winning over it.
  const byName: SkillReason = { pattern: 'pr', kind: 'name', label: 'pr' }
  const members: Skill[] = [
    seedSkill({ name: 'changeset', sourcePath: 'libraries/changeset', sourceRoot: 'libraries', enabled: true }),
    seedSkill({ name: 'coding', sourcePath: 'libraries/coding', sourceRoot: 'libraries', enabled: true }),
    seedSkill({
      name: 'pr',
      sourcePath: 'libraries/pr', sourceRoot: 'libraries',
      enabled: false,
      reason: byName,
      provenance: 'inherited',
    }),
  ]

  // The server response after the click: the new `libraries/**` enabled rule is
  // set, `pr` is still held off by its more-specific name rule.
  applyConfigOp.mockImplementation(async () => {
    const next = seedState()

    next.config.preferences = [
      {
        key: 'libraries/**',
        state: 'enabled',
        provenance: 'user',
        kind: 'path-glob',
      },
    ]
    next.config.skills = members
    next.config.sources.skills = skillRoots(members)

    return { state: next, warnings: [] }
  })

  const state = seedState()

  // No `libraries/**` rule is set yet: the group has no rule of its own.
  state.config.preferences = []
  state.config.skills = members
  state.config.sources.skills = skillRoots(state.config.skills)
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // The master is clickable and writes a single enable rule against `<root>/**`,
  // proving it is not stuck: clicking from the no-rule state enables the group.
  const master = page.getByRole('checkbox', { name: 'Toggle source libraries' })

  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>

  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('libraries/**')
  expect(op.state).toBe('enabled')

  // After the rule lands, the master reflects it (enabled -> on) and the `pr`
  // member, still held off by the name rule, is a single exception.
  await expect.element(master).toHaveAttribute('aria-checked', 'true')
  await expect.element(page.getByText('1 set elsewhere')).toBeInTheDocument()
})

// 7d. The reported bug: a `mixed` master (no group rule, children disagree) over
// an ambient that already equals the "enable" direction. Committing toward that
// ambient would write nothing (it restates the default), leaving the master stuck
// on mixed and the click a silent no-op. The fix commits AWAY from the ambient, so
// clicking writes `<root>/** disabled` and the group actually turns off.
test('a mixed master with an enabling ambient commits to disabled, never a no-op', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

  const state = seedState()

  // `* enabled` makes the children genuinely on; `beta` is held off (e.g. by a
  // more-specific rule), so the source root reads "mixed" with no `frontend/**` rule.
  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
  ]
  // The source root's ambient is the enabling `*` default, so committing toward it
  // would be a no-op; the master must commit away from it.
  state.config.groupAmbients = { 'frontend/**': 'enabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', sourcePath: 'frontend/alpha', sourceRoot: 'frontend', enabled: true }),
    seedSkill({ name: 'beta', sourcePath: 'frontend/beta', sourceRoot: 'frontend', enabled: false }),
  ]
  state.config.sources.skills = skillRoots(state.config.skills)
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  const master = page.getByRole('checkbox', { name: 'Toggle source frontend' })

  // No group rule with disagreeing children renders the master as mixed: the
  // Checkbox carries aria-checked="mixed", distinct from a plain on/off.
  await expect.element(master).toHaveAttribute('aria-checked', 'mixed')
  await master.click()

  // Away from the enabling ambient: a real `frontend/** disabled` override, not the
  // silent unset that left the old master stuck.
  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>

  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('frontend/**')
  expect(op.state).toBe('disabled')
})

// 7d-min. Minimal config preserved: toggling a group BACK to its ambient default
// unsets the user rule rather than writing a redundant restatement. A user
// `frontend/** disabled` over an enabling ambient reads "off"; clicking targets
// "enabled", which equals the ambient, so the minimal op is an unset.
test('toggling a group back to its ambient default unsets the rule', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

  const state = seedState()

  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
    { key: 'frontend/**', state: 'disabled', provenance: 'user', kind: 'path-glob' },
  ]
  // With the user rule removed, the source root falls back to the enabling `*`
  // default, so re-enabling restates the ambient and the minimal op is an unset.
  state.config.groupAmbients = { 'frontend/**': 'enabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', sourcePath: 'frontend/alpha', sourceRoot: 'frontend', enabled: false }),
    seedSkill({ name: 'beta', sourcePath: 'frontend/beta', sourceRoot: 'frontend', enabled: false }),
  ]
  state.config.sources.skills = skillRoots(state.config.skills)
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  const master = page.getByRole('checkbox', { name: 'Toggle source frontend' })

  await master.click()

  // Enabling restates the ambient `* enabled`, so the minimal op removes the rule.
  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.unset' }>

  expect(op.kind).toBe('skill.unset')
  expect(op.key).toBe('frontend/**')
})

// 7e. A real override IS written: an inherited base `base/** disabled` is the
// ambient default, so toggling the master to "enabled" diverges from it and must
// write the rule. The inherited rule makes the master read "off", so the click
// targets `enabled` (Switch: off -> enabled).
test('master toggle writes a rule that overrides an inherited base default', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

  const state = seedState()

  // The base disables this source root; the global default would otherwise enable.
  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
    {
      key: 'base/**',
      state: 'disabled',
      provenance: 'inherited',
      kind: 'path-glob',
    },
  ]
  // The base disables this source root, so its ambient is disabled; enabling it
  // from the master is a real divergence that writes the rule.
  state.config.groupAmbients = { 'base/**': 'disabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', sourcePath: 'base/alpha', sourceRoot: 'base', enabled: false }),
    seedSkill({ name: 'beta', sourcePath: 'base/beta', sourceRoot: 'base', enabled: false }),
  ]
  state.config.sources.skills = skillRoots(state.config.skills)
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // The inherited `base/** disabled` makes the master read "off"; clicking it
  // targets `enabled`, which overrides the base default, so a rule is written.
  const master = page.getByRole('checkbox', { name: 'Toggle source base' })

  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>

  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('base/**')
  expect(op.state).toBe('enabled')
})

// 7f. Disabling against an enabling ambient writes the override: `* enabled` makes
// the source root on, so toggling the master to "disabled" is a real divergence and
// must write `<root>/** disabled`. Children all on with no rule make the master read
// "on", so the click targets `disabled` (Switch: on -> disabled).
test('master toggle writes a disable rule when the ambient default is enabled', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

  const state = seedState()

  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
  ]
  // The source root's ambient is the enabling `*` default, so disabling it writes
  // a real `frontend/** disabled` override.
  state.config.groupAmbients = { 'frontend/**': 'enabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', sourcePath: 'frontend/alpha', sourceRoot: 'frontend', enabled: true }),
    seedSkill({ name: 'beta', sourcePath: 'frontend/beta', sourceRoot: 'frontend', enabled: true }),
  ]
  state.config.sources.skills = skillRoots(state.config.skills)
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  const master = page.getByRole('checkbox', { name: 'Toggle source frontend' })

  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>

  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('frontend/**')
  expect(op.state).toBe('disabled')
})
