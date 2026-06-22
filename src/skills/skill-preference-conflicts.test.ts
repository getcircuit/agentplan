import { expect, test } from 'vitest'

import { skillPreferenceConflicts } from './skill-preference-conflicts.ts'

test('warns when a broader opposite-state preference still matches the key', () => {
  const warnings = skillPreferenceConflicts({
    configText: '{\n  "skills": {\n    "frontend:*": "disabled"\n  }\n}\n',
    key: 'frontend:pr',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    'frontend:*: disabled (less specific; frontend:pr wins)',
  )
  expect(warnings[1]).toContain(
    'when specificity ties, the first matching entry in file order wins',
  )
})

test('warns when an existing more specific preference still wins', () => {
  const warnings = skillPreferenceConflicts({
    configText: '{\n  "skills": {\n    "frontend:pr": "disabled"\n  }\n}\n',
    key: 'frontend:*',
    state: 'enabled',
  })

  expect(warnings[0]).toContain(
    'frontend:pr: disabled (more specific; it still wins)',
  )
})

test('no warnings when the same-state preference matches', () => {
  const warnings = skillPreferenceConflicts({
    configText: '{\n  "skills": {\n    "*": "enabled"\n  }\n}\n',
    key: 'frontend:pr',
    state: 'enabled',
  })

  expect(warnings).toEqual([])
})

test('no warnings when the skills object is missing', () => {
  const warnings = skillPreferenceConflicts({
    configText: '{ "sources": {} }\n',
    key: 'frontend:*',
    state: 'enabled',
  })

  expect(warnings).toEqual([])
})
