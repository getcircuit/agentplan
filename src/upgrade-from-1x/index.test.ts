import { expect, test } from 'vitest'

import { upgradeHint, withUpgradeHint } from './index.ts'
import { namespaceKeyReplacement } from './skill-keys.ts'

test('a key with a namespace maps to the key that selects the same skills', () => {
  const cases: Array<[string, string | null]> = [
    ['shared:*', 'shared/**'],
    ['*:team-ask', 'team-ask'],
    ['*:.agents/skills/pr', '*/.agents/skills/pr'],
    ['skills:skills/team-ask', 'skills/skills/team-ask'],
    ['skills:./skills/team-ask', 'skills/skills/team-ask'],
    ['skills:team-ask', 'team-ask'],
    ['skills:team-*', 'team-*'],
    ['*:*', '*'],
    ['source:skills/skills', 'skills/skills/**'],
    ['source:./skills/', 'skills/**'],
    ['local:team-ask', null],
    ['workspace:skills/team-ask', null],
    ['root:pr', null],
    ['ns:', null],
  ]

  for (const [key, replacement] of cases) {
    expect([key, namespaceKeyReplacement(key)]).toEqual([key, replacement])
  }
})

test('a namespace key hint names the replacement, or the two forms to choose from', () => {
  expect(upgradeHint({ kind: 'skill-key', key: '*:team-ask' })).toBe(
    'agentplan 2.0 removed skill namespaces; use "team-ask"',
  )
  expect(upgradeHint({ kind: 'skill-key', key: 'shared:*' })).toBe(
    'agentplan 2.0 removed skill namespaces; use "shared/**"',
  )
  expect(upgradeHint({ kind: 'skill-key', key: 'local:team-ask' })).toBe(
    "agentplan 2.0 removed skill namespaces; use the skill's name or its path from the project root",
  )
})

test('a hint that turns one namespace into a name says when to use the path instead', () => {
  expect(upgradeHint({ kind: 'skill-key', key: 'frontend:review' })).toBe(
    `agentplan 2.0 removed skill namespaces; use "review", or the skill's path from the project root when other folders have a skill of that name`,
  )
})

test('each 1.x spelling gets a hint naming its 2.0 form', () => {
  expect(
    upgradeHint({ kind: 'config-key', scope: 'root', key: 'targets' }),
  ).toBe('agentplan 2.0 renamed it to "harnesses"')
  expect(
    upgradeHint({ kind: 'config-key', scope: 'sources', key: 'global' }),
  ).toBe('agentplan 2.0 renamed it to "sources.skills.global"')
  expect(upgradeHint({ kind: 'harness-id', id: 'claudeCode' })).toBe(
    'agentplan 2.0 renamed it to "claude-code"',
  )
  expect(upgradeHint({ kind: 'custom-agent-field', field: 'surface' })).toBe(
    'agentplan 2.0 replaced it with "launchable": write "launchable: true" for surface: primary, and delete surface: delegate',
  )
  expect(
    upgradeHint({ kind: 'cli-flag', command: 'update', flag: '--target' }),
  ).toBe(
    'agentplan 2.0 removed --target; pass the version as an argument: agentplan update <version>',
  )
})

test('input that was never a 1.x spelling gets no hint and keeps its message', () => {
  expect(
    upgradeHint({ kind: 'config-key', scope: 'root', key: 'bogus' }),
  ).toBeNull()
  expect(upgradeHint({ kind: 'harness-id', id: 'constructor' })).toBeNull()
  expect(
    withUpgradeHint('unknown key: bogus', {
      kind: 'config-key',
      scope: 'root',
      key: 'bogus',
    }),
  ).toBe('unknown key: bogus')
})
