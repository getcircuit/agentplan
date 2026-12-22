import fs from 'node:fs'
import path from 'node:path'
import { vol } from 'memfs'
import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('node:fs', async () => {
  const { fs: memfs } = await import('memfs')

  return {
    default: memfs,
    ...memfs,
  }
})

beforeEach(() => {
  vol.reset()
  fs.mkdirSync('/workspace', { recursive: true })
  fs.mkdirSync('/home/agent', { recursive: true })
})

import { computeResolvedSkills, generateSkills } from './generate-skills.ts'
import type { SkillGeneratorOptions } from './generate-skills.ts'
import {
  createSkillWorkspace,
  executePlans,
  writeSkill,
} from '#test/utils/skill-fixtures.ts'
import { loadInheritedConfig, readInheritedConfig } from '../declared-config.ts'

type SkillLockEntry = {
  enabled: boolean
  matchedBy?: string
  name: string
  sourcePath: string
}

/**
 * Runs generate and pairs it with the resolved skill inventory recomputed from
 * the SAME options — the read path `list`/`doctor` use now that the persisted
 * lock carries no skills snapshot. Exposed as `lock` so existing assertions
 * keep reading the resolved entries.
 */
function generateWithInventory(options: SkillGeneratorOptions) {
  return { ...generateSkills(options), lock: computeResolvedSkills(options) }
}

test('user wildcard opt-out keeps concrete entries out and disables materialization', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { '*': 'enabled', 'frontend/**': 'disabled' },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'vercel-react-best-practices',
    relativePath: 'frontend/.agents/skills/vercel-react-best-practices',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)

  expect(options.skills).toEqual({
    '*': 'enabled',
    'frontend/**': 'disabled',
  })

  expect(
    result.lock.find(
      (entry: SkillLockEntry) =>
        entry.name === 'frontend-vercel-react-best-practices',
    ),
  ).toMatchObject({
    name: 'frontend-vercel-react-best-practices',
    sourcePath: 'frontend/.agents/skills/vercel-react-best-practices',
    enabled: false,
    materialization: 'proxied',
  })
  expect(
    fs.existsSync(
      '/workspace/.agents/skills/frontend-vercel-react-best-practices/SKILL.md',
    ),
  ).toBe(false)
})

test('an exact path key beats a path glob over the same folder', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      '*': 'enabled',
      'frontend/**': 'disabled',
      'frontend/.agents/skills/primary': 'enabled',
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'primary',
    relativePath: 'frontend/.agents/skills/primary',
    root: repoRoot,
  })
  writeSkill({
    name: 'secondary',
    relativePath: 'frontend/.agents/skills/secondary',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([
    ['frontend-primary', true],
    ['frontend-secondary', false],
  ])
})

test('an exact path key can disable a default-enabled generated proxy', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      'frontend/.agents/skills/vercel-react-best-practices': 'disabled',
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'vercel-react-best-practices',
    relativePath: 'frontend/.agents/skills/vercel-react-best-practices',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(result.lock).toEqual([
    expect.objectContaining({
      enabled: false,
      matchedBy: 'frontend/.agents/skills/vercel-react-best-practices',
      name: 'frontend-vercel-react-best-practices',
      sourcePath: 'frontend/.agents/skills/vercel-react-best-practices',
    }),
  ])
  expect(
    fs.existsSync(
      '/workspace/.agents/skills/frontend-vercel-react-best-practices/SKILL.md',
    ),
  ).toBe(false)
})

test('a name key matches a public skill name', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      '*': 'disabled',
      'project-linear': 'enabled',
    },
  })

  writeSkill({
    name: 'project-linear',
    relativePath: 'skills/project-linear',
    root: repoRoot,
  })
  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [
      skill.name,
      skill.enabled,
      skill.matchedBy,
    ]),
  ).toEqual([
    ['project-coding', false, '*'],
    ['project-linear', true, 'project-linear'],
  ])
})

test('a longer path glob beats a broader one', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      '*': 'disabled',
      'frontend/**': 'enabled',
      'frontend/.agents/skills/internal-*': 'disabled',
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'internal-audit',
    relativePath: 'frontend/.agents/skills/internal-audit',
    root: repoRoot,
  })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([
    ['frontend-customer-facing', true],
    ['frontend-internal-audit', false],
  ])
})

test('workspace skills apply when no user preference matches', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'], scoped: ['*/.agents/skills'] },
      skills: { '*': 'disabled', 'frontend-*': 'enabled' },
    },
    userSkills: {},
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'workspace-only',
    relativePath: 'skills/workspace-only',
    root: repoRoot,
  })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)

  // User has no overrides — policy skills come from the base config via extends.
  expect(options.skills).toEqual({})

  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([
    ['frontend-customer-facing', true],
    ['workspace-only', false],
  ])
})

test('covered skills are not added as concrete user preferences', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { '*': 'enabled', 'frontend/**': 'disabled' },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  executePlans(generateSkills(options))

  expect(options.skills).toEqual({
    '*': 'enabled',
    'frontend/**': 'disabled',
  })
})

test('a name glob selects across folders and an exact path overrides one copy', () => {
  const { options, repoRoot } = createSkillWorkspace({
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'client-frontend', github: 'example-org/client-frontend' },
      { name: 'client-libraries', github: 'example-org/client-libraries' },
    ],
    userSkills: {
      '*': 'enabled',
      '*-shared': 'disabled',
      'client-frontend/.agents/skills/shared': 'enabled',
      '*-potato': 'disabled',
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'client-frontend'), {
    recursive: true,
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'client-libraries'), {
    recursive: true,
  })
  writeSkill({
    name: 'shared',
    relativePath: 'client-frontend/.agents/skills/shared',
    root: repoRoot,
  })
  writeSkill({
    name: 'shared',
    relativePath: 'client-libraries/.agents/skills/shared',
    root: repoRoot,
  })
  writeSkill({
    name: 'sweet-potato',
    relativePath: 'client-libraries/.agents/skills/sweet-potato',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([
    ['client-frontend-shared', true],
    ['client-libraries-shared', false],
    ['client-libraries-sweet-potato', false],
  ])
})

test('path keys match with or without a leading ./', () => {
  const { options, repoRoot } = createSkillWorkspace({
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'frontend', github: 'example-org/frontend' },
      { name: 'libraries', github: 'example-org/libraries' },
    ],
    userSkills: {
      '*': 'enabled',
      './frontend/.agents/skills/internal-*': 'disabled',
      'libraries/.agents/skills/internal-*': 'disabled',
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  fs.mkdirSync(path.posix.join(repoRoot, 'libraries'), { recursive: true })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })
  writeSkill({
    name: 'internal-audit',
    relativePath: 'frontend/.agents/skills/internal-audit',
    root: repoRoot,
  })
  writeSkill({
    name: 'internal-audit',
    relativePath: 'libraries/.agents/skills/internal-audit',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([
    ['frontend-customer-facing', true],
    ['frontend-internal-audit', false],
    ['libraries-internal-audit', false],
  ])
})

test('skillset keys in skills enable matching skills', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'disabled', 'skillset:product-web': 'enabled' },
    },
  })

  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })
  writeSkill({
    name: 'project-figma',
    relativePath: 'skills/project-figma',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([
    ['project-coding', true],
    ['project-figma', false],
  ])
})

test('extends resolves policy from pointed base file', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: { sources: { global: [], scoped: [] }, skills: {} },
  })

  // Write a custom base at a non-default location
  fs.mkdirSync(path.posix.join(repoRoot, 'custom'), { recursive: true })
  fs.writeFileSync(
    path.posix.join(repoRoot, 'custom/base.json'),
    JSON.stringify({
      sources: { skills: { global: ['skills'] } },
      skills: { '*': 'enabled' },
    }),
  )

  options.inherited = loadInheritedConfig(repoRoot, 'custom/base.json')

  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
  })
  const result = generateWithInventory(options)

  executePlans(result)
  expect(result.lock.map((s: SkillLockEntry) => [s.name, s.enabled])).toEqual([
    ['project-coding', true],
  ])
})

test('a base that lists skill roots directly under sources is rejected', () => {
  const { repoRoot } = createSkillWorkspace({
    policy: { sources: { global: [], scoped: [] }, skills: {} },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'custom'), { recursive: true })
  fs.writeFileSync(
    path.posix.join(repoRoot, 'custom/base.json'),
    JSON.stringify({
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    }),
  )
  const { diagnostics } = readInheritedConfig(repoRoot, 'custom/base.json')

  expect(
    diagnostics.map((diagnostic) => diagnostic.summary).join('\n'),
  ).toMatch(/unknown key: sources\.global/)
})

test('extends array merges multiple base configs left-to-right', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: { sources: { global: [], scoped: [] }, skills: {} },
  })

  // First base: enables everything, provides sources
  fs.mkdirSync(path.posix.join(repoRoot, 'bases'), { recursive: true })
  fs.writeFileSync(
    path.posix.join(repoRoot, 'bases/common.json'),
    JSON.stringify({
      sources: { skills: { global: ['skills'] } },
      skills: { '*': 'enabled' },
    }),
  )

  // Second base: disables a specific skill
  fs.writeFileSync(
    path.posix.join(repoRoot, 'bases/strict.json'),
    JSON.stringify({ skills: { 'project-debug': 'disabled' } }),
  )

  options.inherited = loadInheritedConfig(repoRoot, [
    'bases/common.json',
    'bases/strict.json',
  ])

  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
  })
  writeSkill({
    name: 'project-debug',
    relativePath: 'skills/project-debug',
    root: repoRoot,
  })
  const result = generateWithInventory(options)

  executePlans(result)
  expect(result.lock.map((s: SkillLockEntry) => [s.name, s.enabled])).toEqual([
    ['project-coding', true],
    ['project-debug', false],
  ])
})

test('user skillset preference overrides base skills', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { 'skillset:product-web': 'enabled' },
    },
    userSkills: { 'skillset:product-web': 'disabled' },
  })

  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([['project-coding', false]])
})

test('an exact path key beats a skillset key', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      'skillset:product-web': 'disabled',
      'skills/project-coding': 'enabled',
    },
  })

  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })
  writeSkill({
    name: 'project-pr',
    relativePath: 'skills/project-pr',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([
    ['project-coding', true],
    ['project-pr', false],
  ])
})

test('an exact name sets one skill apart from its skillset, which a name glob cannot', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      'project-coding': 'enabled',
      'skillset:mobile': 'disabled',
      'project-*': 'enabled',
      'skillset:web': 'enabled',
      'site-*': 'disabled',
      'site-pr': 'disabled',
    },
  })

  for (const [name, skillset] of [
    ['project-coding', 'mobile'],
    ['project-pr', 'mobile'],
    ['site-coding', 'web'],
    ['site-pr', 'web'],
  ]) {
    writeSkill({
      name,
      relativePath: `skills/${name}`,
      root: repoRoot,
      options: { skillsets: [skillset] },
    })
  }

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [
      skill.name,
      skill.enabled,
      skill.matchedBy,
    ]),
  ).toEqual([
    ['project-coding', true, 'project-coding'],
    ['project-pr', false, 'skillset:mobile'],
    ['site-coding', true, 'skillset:web'],
    ['site-pr', false, 'site-pr'],
  ])
  expect(
    fs.existsSync(path.join(repoRoot, '.agents/skills/project-coding')),
  ).toBe(true)
  expect(fs.existsSync(path.join(repoRoot, '.agents/skills/project-pr'))).toBe(
    false,
  )
})

test('a file: pin enables a skill whose skillset is disabled', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      'skillset:mobile': 'disabled',
      'project-coding': 'file:skills/project-coding',
    },
  })

  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
    options: { skillsets: ['mobile'] },
  })

  expect(
    computeResolvedSkills(options).map((skill) => [skill.name, skill.enabled]),
  ).toEqual([['project-coding', true]])
})

test('a skillset key beats a path glob', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { 'skills/**': 'disabled', 'skillset:product-web': 'enabled' },
  })

  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })
  writeSkill({
    name: 'project-other',
    relativePath: 'skills/project-other',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([
    ['project-coding', true],
    ['project-other', false],
  ])
})

test('skillset key in skills enables matching skills', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'disabled', 'skillset:product-web': 'enabled' },
    },
    userSkills: {},
  })

  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })
  writeSkill({
    name: 'project-other',
    relativePath: 'skills/project-other',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [skill.name, skill.enabled]),
  ).toEqual([
    ['project-coding', true],
    ['project-other', false],
  ])
})

test('path globs can disable scoped sources while keeping global sources enabled', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills', '*/skills'], scoped: ['*/.agents/skills'] },
      skills: {
        '*/skills/**': 'enabled',
        '*/.agents/skills/**': 'disabled',
      },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'shared'), { recursive: true })
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  writeSkill({
    name: 'project-coding',
    relativePath: 'shared/skills/project-coding',
    root: repoRoot,
  })
  writeSkill({
    name: 'web-helper',
    relativePath: 'frontend/.agents/skills/web-helper',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [
      skill.name,
      skill.enabled,
      skill.matchedBy,
    ]),
  ).toEqual([
    ['frontend-web-helper', false, '*/.agents/skills/**'],
    ['project-coding', true, '*/skills/**'],
  ])
})

test('a path glob can target one folder source', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { scoped: ['*/.agents/skills'] },
      skills: {
        '*/.agents/skills/**': 'enabled',
        'frontend/.agents/skills/**': 'disabled',
      },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  fs.mkdirSync(path.posix.join(repoRoot, 'libraries'), { recursive: true })
  writeSkill({
    name: 'web-helper',
    relativePath: 'frontend/.agents/skills/web-helper',
    root: repoRoot,
  })
  writeSkill({
    name: 'package-helper',
    relativePath: 'libraries/.agents/skills/package-helper',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  expect(
    result.lock.map((skill: SkillLockEntry) => [
      skill.name,
      skill.enabled,
      skill.matchedBy,
    ]),
  ).toEqual([
    ['frontend-web-helper', false, 'frontend/.agents/skills/**'],
    ['libraries-package-helper', true, '*/.agents/skills/**'],
  ])
})

test('a key with a namespace fails generate and names its replacement', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { 'frontend:*': 'disabled' },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  writeSkill({
    name: 'web-helper',
    relativePath: 'frontend/.agents/skills/web-helper',
    root: repoRoot,
  })

  expect(() => generateWithInventory(options)).toThrow(
    'Skill key "frontend:*" has the unknown prefix "frontend:"; a skill key is a name, a path from the project root, or skillset:<name>. agentplan 2.0 removed skill namespaces; use "frontend/**"',
  )
})

test('a skill from a source outside the project root is matched by its ../ path', () => {
  const { options } = createSkillWorkspace({
    policy: {
      sources: { global: ['../shared/skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: { '../shared/skills/outside-helper': 'disabled' },
  })

  writeSkill({
    name: 'outside-helper',
    relativePath: 'shared/skills/outside-helper',
    root: '/',
  })

  const result = generateWithInventory(options)

  expect(result.lock).toEqual([
    expect.objectContaining({
      name: 'outside-helper',
      sourcePath: '../shared/skills/outside-helper',
      enabled: false,
      matchedBy: '../shared/skills/outside-helper',
    }),
  ])
})
