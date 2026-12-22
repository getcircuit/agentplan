import { expect, test } from 'vitest'

import { ruleChip, whyText } from './skills'

test('a name and a name glob rule both read as a name rule in the chip and the why', () => {
  const name = { pattern: 'team-ask', kind: 'name' as const, label: 'team-ask' }
  const nameGlob = { pattern: 'team-*', kind: 'name-glob' as const, label: 'team-*' }

  expect(ruleChip(name, 'skills/**')).toBe('name: team-ask')
  expect(ruleChip(nameGlob, 'skills/**')).toBe('name: team-*')
  expect(whyText(name, true, 'user')).toBe(
    'On by the team-ask name rule, which applies wherever the skill lives.',
  )
  expect(whyText(nameGlob, false, 'user')).toBe(
    'Off by the team-* name rule, which applies wherever the skill lives.',
  )
})
