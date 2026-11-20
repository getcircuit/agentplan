// Namespace master control: a master writes a single wildcard rule, reflects the
// group rule rather than the children, stays clickable when a cross-cutting rule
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
import { seedState, seedSkill } from './test-fixtures'

vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())

const store = await importStore()

setupStore(store)

// 7. A namespace master control writes a wildcard rule (`<ns>:*`), not per-skill
// keys: bulk-disabling a whole namespace is one op against its wildcard. The
// `* enabled` ambient makes the children genuinely on, so disabling the group is
// a real override that writes `<ns>:* disabled`, not a redundant restatement.
test('namespace master toggle writes skill.set with the <ns>:* key', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

  const state = seedState()

  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
  ]
  // The namespace's ambient is the enabling `*` default, so disabling it is a
  // real override rather than a restatement.
  state.config.groupAmbients = { 'base:*': 'enabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', source: 'base:alpha', enabled: true }),
    seedSkill({ name: 'beta', source: 'base:beta', enabled: true }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // Both children are on, so the namespace master reads "on"; clicking it
  // disables the whole namespace via the single `base:*` rule.
  const master = page.getByRole('checkbox', { name: 'Toggle namespace base' })

  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>

  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('base:*')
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
    { key: 'base:*', state: 'disabled', provenance: 'user', kind: 'group' },
  ]
  state.config.skills = [
    seedSkill({ name: 'alpha', source: 'base:alpha', enabled: false }),
    seedSkill({
      name: 'beta',
      source: 'base:beta',
      enabled: true,
      reason: { pattern: 'base:beta', via: 'manifest', kind: 'exact', label: 'beta' },
      provenance: 'user',
    }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // The master reads the rule (disabled -> off), never stuck on mixed.
  const master = page.getByRole('checkbox', { name: 'Toggle namespace base' })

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
  // specific than `libraries:*` and so winning over it.
  const crossCutting: SkillReason = { pattern: '*:.agents/skills/pr', via: 'wildcard', kind: 'cross-cutting', label: 'pr' }
  const members: Skill[] = [
    seedSkill({ name: 'changeset', source: 'libraries:changeset', enabled: true }),
    seedSkill({ name: 'coding', source: 'libraries:coding', enabled: true }),
    seedSkill({
      name: 'pr',
      source: 'libraries:pr',
      enabled: false,
      reason: crossCutting,
      provenance: 'inherited',
    }),
  ]

  // The server response after the click: the new `libraries:*` enabled rule is
  // set, `pr` is still held off by its more-specific cross-cutting rule.
  applyConfigOp.mockImplementation(async () => {
    const next = seedState()

    next.config.preferences = [
      {
        key: 'libraries:*',
        state: 'enabled',
        provenance: 'user',
        kind: 'group',
      },
    ]
    next.config.skills = members

    return { state: next, warnings: [] }
  })

  const state = seedState()

  // No `libraries:*` rule is set yet: the group has no rule of its own.
  state.config.preferences = []
  state.config.skills = members
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // The master is clickable and writes a single enable rule against `<ns>:*`,
  // proving it is not stuck: clicking from the no-rule state enables the group.
  const master = page.getByRole('checkbox', { name: 'Toggle namespace libraries' })

  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>

  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('libraries:*')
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
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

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

  const master = page.getByRole('checkbox', { name: 'Toggle namespace frontend' })

  // No group rule with disagreeing children renders the master as mixed: the
  // Checkbox carries aria-checked="mixed", distinct from a plain on/off.
  await expect.element(master).toHaveAttribute('aria-checked', 'mixed')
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
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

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

  const master = page.getByRole('checkbox', { name: 'Toggle namespace frontend' })

  await master.click()

  // Enabling restates the ambient `* enabled`, so the minimal op removes the rule.
  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.unset' }>

  expect(op.kind).toBe('skill.unset')
  expect(op.key).toBe('frontend:*')
})

// 7e. A real override IS written: an inherited base `base:* disabled` is the
// ambient default, so toggling the master to "enabled" diverges from it and must
// write the rule. The inherited rule makes the master read "off", so the click
// targets `enabled` (Switch: off -> enabled).
test('master toggle writes a rule that overrides an inherited base default', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

  const state = seedState()

  // The base disables this namespace; the global default would otherwise enable.
  state.config.preferences = [
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
    {
      key: 'base:*',
      state: 'disabled',
      provenance: 'inherited',
      kind: 'group',
    },
  ]
  // The base disables this namespace, so its ambient is disabled; enabling it
  // from the master is a real divergence that writes the rule.
  state.config.groupAmbients = { 'base:*': 'disabled' }
  state.config.skills = [
    seedSkill({ name: 'alpha', source: 'base:alpha', enabled: false }),
    seedSkill({ name: 'beta', source: 'base:beta', enabled: false }),
  ]
  store.state = state
  store.section = 'skills'

  const SkillsPane = (await import('./SkillsPane.svelte')).default

  render(SkillsPane)

  // The inherited `base:* disabled` makes the master read "off"; clicking it
  // targets `enabled`, which overrides the base default, so a rule is written.
  const master = page.getByRole('checkbox', { name: 'Toggle namespace base' })

  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>

  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('base:*')
  expect(op.state).toBe('enabled')
})

// 7f. Disabling against an enabling ambient writes the override: `* enabled` makes
// the namespace on, so toggling the master to "disabled" is a real divergence and
// must write `<ns>:* disabled`. Children all on with no rule make the master read
// "on", so the click targets `disabled` (Switch: on -> disabled).
test('master toggle writes a disable rule when the ambient default is enabled', async () => {
  applyConfigOp.mockReturnValueOnce(deferMutationResponse().promise)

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

  const master = page.getByRole('checkbox', { name: 'Toggle namespace frontend' })

  await master.click()

  expect(applyConfigOp).toHaveBeenCalledTimes(1)
  const op = applyConfigOp.mock.calls[0][0] as Extract<ConfigOp, { kind: 'skill.set' }>

  expect(op.kind).toBe('skill.set')
  expect(op.key).toBe('frontend:*')
  expect(op.state).toBe('disabled')
})
