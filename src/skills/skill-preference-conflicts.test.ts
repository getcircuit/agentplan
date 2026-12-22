import { expect, test } from 'vitest'

import { bestPolicyMatch } from './skill-helpers.ts'
import { skillPreferenceConflicts } from './skill-preference-conflicts.ts'

const frontendPr = {
  name: 'frontend-pr',
  sourcePath: 'frontend/.agents/skills/pr',
  skillsets: [],
}

test('warns when a broader opposite-state preference still matches the key', () => {
  const warnings = skillPreferenceConflicts({
    configText: '{\n  "skills": {\n    "frontend/**": "disabled"\n  }\n}\n',
    key: 'frontend/.agents/skills/pr',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    'frontend/**: disabled (less specific; frontend/.agents/skills/pr wins)',
  )
  expect(warnings[1]).toContain(
    'when specificity ties, the first matching entry in file order wins',
  )
})

test('warns when an existing more specific preference still wins', () => {
  const warnings = skillPreferenceConflicts({
    configText:
      '{\n  "skills": {\n    "frontend/.agents/skills/pr": "disabled"\n  }\n}\n',
    key: 'frontend/**',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    'frontend/.agents/skills/pr: disabled (more specific; it still wins)',
  )
})

test('no warnings when the same-state preference matches', () => {
  const warnings = skillPreferenceConflicts({
    configText: '{\n  "skills": {\n    "*": "enabled"\n  }\n}\n',
    key: 'frontend/.agents/skills/pr',
    state: 'enabled',
  })

  expect(warnings).toEqual([])
})

test('no warnings when the skills object is missing', () => {
  const warnings = skillPreferenceConflicts({
    configText: '{ "sources": {} }\n',
    key: 'frontend/**',
    state: 'enabled',
  })

  expect(warnings).toEqual([])
})

test('no warnings when two path globs cover different folders', () => {
  const warnings = skillPreferenceConflicts({
    configText: JSON.stringify({ skills: { 'libraries/**': 'disabled' } }),
    key: 'frontend/**',
    state: 'enabled',
  })

  expect(warnings).toEqual([])
})

test('a name key beats a path glob over its folder, as generate resolves it', () => {
  const preferences = { 'frontend/**': 'disabled', 'frontend-pr': 'enabled' }
  const warnings = skillPreferenceConflicts({
    configText: JSON.stringify({ skills: { 'frontend/**': 'disabled' } }),
    key: 'frontend-pr',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    'frontend/**: disabled (less specific; frontend-pr wins)',
  )
  expect(bestPolicyMatch(preferences, frontendPr)?.pattern).toBe('frontend-pr')
})

test('a name key overlaps an exact path whose last folder it matches', () => {
  const warnings = skillPreferenceConflicts({
    configText: JSON.stringify({
      skills: { 'frontend/.agents/skills/pr': 'disabled' },
    }),
    key: 'pr',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    'frontend/.agents/skills/pr: disabled (more specific; it still wins)',
  )
})

test('an exact name outranks a name glob of the same length', () => {
  const warnings = skillPreferenceConflicts({
    configText: JSON.stringify({ skills: { 'frontend-pr': 'disabled' } }),
    key: 'frontend-pr*',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    'frontend-pr: disabled (more specific; it still wins)',
  )
  expect(
    bestPolicyMatch(
      { 'frontend-pr*': 'enabled', 'frontend-pr': 'disabled' },
      frontendPr,
    )?.pattern,
  ).toBe('frontend-pr')
})

test('an exact name wins over an existing name glob that matches it', () => {
  const warnings = skillPreferenceConflicts({
    configText: JSON.stringify({ skills: { 'frontend-*': 'disabled' } }),
    key: 'frontend-pr',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    'frontend-*: disabled (less specific; frontend-pr wins)',
  )
})

test('a name glob beats a path glob whose last folder it matches', () => {
  const preferences = { 'frontend/*/skills/pr': 'disabled', 'pr*': 'enabled' }
  const warnings = skillPreferenceConflicts({
    configText: JSON.stringify({
      skills: { 'frontend/*/skills/pr': 'disabled' },
    }),
    key: 'pr*',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    'frontend/*/skills/pr: disabled (less specific; pr* wins)',
  )
  expect(
    bestPolicyMatch(preferences, { ...frontendPr, name: 'pr' })?.pattern,
  ).toBe('pr*')
})

test('an existing name glob still wins over a path glob set later', () => {
  const warnings = skillPreferenceConflicts({
    configText: JSON.stringify({ skills: { 'pr*': 'disabled' } }),
    key: 'frontend/**',
    state: 'enabled',
  })

  expect(warnings[0]).toContain('pr*: disabled (more specific; it still wins)')
})

test('no warnings when a name glob cannot match the exact name or path', () => {
  const configText = JSON.stringify({
    skills: { review: 'disabled', 'libraries/review': 'disabled' },
  })

  expect(
    skillPreferenceConflicts({ configText, key: 'pr*', state: 'enabled' }),
  ).toEqual([])
})

test('on a tie the warning names the key declared first, as generate resolves it', () => {
  const warnings = skillPreferenceConflicts({
    configText: JSON.stringify({ skills: { '*rontend-pr': 'disabled' } }),
    key: 'frontend-p*',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    '*rontend-pr: disabled (same specificity; it is declared first and still wins)',
  )
  expect(
    bestPolicyMatch(
      { '*rontend-pr': 'disabled', 'frontend-p*': 'enabled' },
      frontendPr,
    )?.pattern,
  ).toBe('*rontend-pr')
})

test('the same path key spelled with ./ is the key being edited, not a conflict', () => {
  const warnings = skillPreferenceConflicts({
    configText: JSON.stringify({ skills: { './skills/review': 'disabled' } }),
    key: 'skills/review',
    state: 'enabled',
  })

  expect(warnings).toEqual([])
})
