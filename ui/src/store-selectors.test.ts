import { expect, test } from 'vitest'

import {
  anchorId,
  collectIssues,
  sectionHasIssue,
  targetReallyOn,
} from './store-selectors'
import type { ProjectedIssue, ResolvedState, Target } from './types'

// A minimal ResolvedState carrying only the projected issue list, so the thin UI
// projection (anchorKey to DOM anchor) is the only thing under test. The engine
// owns severity/entity/message; those are tested in src/issues.test.ts.
function stateWithIssues(issues: ProjectedIssue[]): ResolvedState {
  return {
    config: {
      path: '/x/agentplan.jsonc',
      skills: [],
      targets: [],
      skillsets: [],
      mcp: [],
      sources: { skills: [], instructions: [] },
      preferences: [],
      groupAmbients: {},
    },
    plan: { skills: null },
    disk: { mcp: null },
    environment: { agents: [] },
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

// targetReallyOn reads the engine's projected effectiveEnabled verbatim; the gate
// derivation itself lives in the engine, not here.
function target(overrides: Partial<Target> = {}): Target {
  return {
    agentId: 'claudeCode',
    label: 'Claude Code',
    state: 'inherit',
    active: false,
    provenance: 'inherited',
    effectiveEnabled: false,
    ...overrides,
  }
}

test('targetReallyOn returns the engine-projected effectiveEnabled, not a re-derivation', () => {
  expect(targetReallyOn(target({ effectiveEnabled: true }))).toBe(true)
  expect(targetReallyOn(target({ effectiveEnabled: false }))).toBe(false)
  // It must not re-derive from state/active: an enabled-state target whose engine
  // verdict is off (e.g. a surface intrinsic precondition failed) reads off.
  expect(targetReallyOn(target({ state: 'enabled', active: true, effectiveEnabled: false }))).toBe(
    false,
  )
})
