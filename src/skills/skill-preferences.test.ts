import { expect, test } from 'vitest'

import { checkSkillPreferences } from './skill-preferences.ts'

test('a key with an unknown prefix is reported as such, while a malformed key is a key problem', () => {
  const { findings } = checkSkillPreferences({
    'shared:*': 'enabled',
    'skillset:Bad': 'enabled',
    'skills/skills/**': 'enabled',
    'team-*': 'disabled',
  })

  expect(findings).toEqual([
    { key: 'shared:*', problem: 'unknown-prefix' },
    { key: 'skillset:Bad', problem: 'key' },
  ])
})

test('a file: pin on a path or glob key is a selector problem', () => {
  const { findings } = checkSkillPreferences({
    'skills/team-ask': 'file:skills/team-ask',
    'team-*': 'file:skills/team-ask',
    'team-ask': 'file:skills/team-ask',
  })

  expect(findings).toEqual([
    { key: 'skills/team-ask', problem: 'file-pin-selector' },
    { key: 'team-*', problem: 'file-pin-selector' },
  ])
})
