import { expect, test } from 'vitest'

import {
  anchorId,
  collectIssues,
  sectionHasIssue,
  harnessReallyOn,
  skillGroups,
  skillsetMemberStatus,
} from './store-selectors'
import { seedSkill, seedState, skillRoots } from './test-fixtures'
import type { ProjectedIssue, ResolvedState, Harness } from './types'

// A minimal ResolvedState carrying only the projected issue list, so the thin UI
// projection (anchorKey to DOM anchor) is the only thing under test. The engine
// owns severity/entity/message; those are tested in src/issues.test.ts.
function stateWithIssues(issues: ProjectedIssue[]): ResolvedState {
  return {
    config: {
      path: '/x/agentplan.jsonc',
      atHome: false,
      skills: [],
      harnesses: [],
      skillsets: [],
      mcp: [],
      sources: { skills: [], instructions: [] },
      preferences: [],
      groupAmbients: {},
    },
    plan: { skills: null },
    disk: { mcp: null },
    environment: { harnesses: [] },
    customAgents: { sources: [], agents: [] },
    issues,
  }
}

function issue(overrides: Partial<ProjectedIssue> = {}): ProjectedIssue {
  return {
    id: 'i0',
    section: 'custom-agents',
    severity: 'error',
    entity: 'scout',
    message: 'boom',
    anchorKey: null,
    ...overrides,
  }
}

test('collectIssues resolves a projected anchorKey to the section DOM anchor', () => {
  const state = stateWithIssues([issue({ section: 'custom-agents', anchorKey: 'scout' })])

  const [rendered] = collectIssues(state)

  expect(rendered.anchor).toBe(anchorId('custom-agents', 'scout'))
  // The DOM-only field is the sole addition; severity/message pass straight through.
  expect(rendered.severity).toBe('error')
  expect(rendered.message).toBe('boom')
  expect('anchorKey' in rendered).toBe(false)
})

test('collectIssues leaves the anchor null when the issue has no anchorKey', () => {
  const state = stateWithIssues([issue({ section: 'skills', anchorKey: null })])

  expect(collectIssues(state)[0].anchor).toBeNull()
})

test('collectIssues preserves the optional regenerate action', () => {
  const state = stateWithIssues([issue({ section: 'skills', action: 'regenerate' })])

  expect(collectIssues(state)[0].action).toBe('regenerate')
})

test('sectionHasIssue lights every section that has a projected issue', () => {
  const state = stateWithIssues([
    issue({ id: 'a', section: 'custom-agents' }),
    issue({ id: 'b', section: 'mcp' }),
  ])

  const lit = sectionHasIssue(collectIssues(state))

  expect(lit['custom-agents']).toBe(true)
  expect(lit.mcp).toBe(true)
  expect(lit.skills).toBe(false)
})

// harnessReallyOn reads the engine's projected effectiveEnabled verbatim; the gate
// derivation itself lives in the engine, not here.
function harness(overrides: Partial<Harness> = {}): Harness {
  return {
    harnessId: 'claude-code',
    label: 'Claude Code',
    state: 'inherit',
    detected: false,
    provenance: 'inherited',
    effectiveEnabled: false,
    ...overrides,
  }
}

test('harnessReallyOn returns the engine-projected effectiveEnabled, not a re-derivation', () => {
  expect(harnessReallyOn(harness({ effectiveEnabled: true }))).toBe(true)
  expect(harnessReallyOn(harness({ effectiveEnabled: false }))).toBe(false)
  // It must not re-derive from state/detected: an enabled-state harness whose engine
  // verdict is off (e.g. a surface intrinsic precondition failed) reads off.
  expect(harnessReallyOn(harness({ state: 'enabled', detected: true, effectiveEnabled: false }))).toBe(
    false,
  )
})

test('skills group by source root in declared order, each with its path glob key', () => {
  const state = seedState()

  state.config.sources.skills = skillRoots([
    seedSkill({ sourceRoot: 'skills/skills' }),
    seedSkill({ sourceRoot: '.workspace/skills' }),
  ])
  state.config.skills = [
    seedSkill({ name: 'loose', sourcePath: 'elsewhere/loose', sourceRoot: null }),
    seedSkill({ name: 'meta', sourcePath: '.workspace/skills/meta', sourceRoot: '.workspace/skills' }),
    seedSkill({ name: 'ask', sourcePath: 'skills/skills/ask', sourceRoot: 'skills/skills' }),
  ]

  const groups = skillGroups(state, '', { on: false, off: false, mine: false, unmaterialized: false }, new Map())

  expect(
    groups.map((group) => [group.sourceRoot, group.ruleKey, group.skills.map((skill) => skill.name)]),
  ).toEqual([
    ['skills/skills', 'skills/skills/**', ['ask']],
    ['.workspace/skills', '.workspace/skills/**', ['meta']],
    [null, null, ['loose']],
  ])
})

test('the Unmaterialized facet keeps only skills with no runtime entry on disk', () => {
  const state = seedState()

  state.config.sources.skills = skillRoots([seedSkill()])
  state.config.skills = [
    seedSkill({ name: 'built', sourcePath: 'skills/built', materialization: 'copied' }),
    seedSkill({ name: 'pending', sourcePath: 'skills/pending' }),
    seedSkill({ name: 'off', sourcePath: 'skills/off', enabled: false }),
  ]

  const groups = skillGroups(state, '', { on: false, off: false, mine: false, unmaterialized: true }, new Map())

  expect(groups.flatMap((group) => group.skills.map((skill) => skill.name)).sort()).toEqual(['off', 'pending'])
})

test('a skillset member held by an exact name rule reads as more specific, not as a resettable override', () => {
  const reason = { pattern: 'ask', kind: 'name' as const, label: 'ask' }

  expect(skillsetMemberStatus(seedSkill({ reason, provenance: 'user' }), 'mobile')).toBe('more-specific')
  expect(skillsetMemberStatus(seedSkill({ provenance: 'user' }), 'mobile')).toBe('your-override')
})
