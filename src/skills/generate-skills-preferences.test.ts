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

type SkillLockEntry = {
  enabled: boolean
  matchedBy?: string
  name: string
  source: string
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
    userSkills: { '*:*': 'enabled', 'frontend:*': 'disabled' },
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
    '*:*': 'enabled',
    'frontend:*': 'disabled',
  })

  expect(
    result.lock.find(
      (entry: SkillLockEntry) =>
        entry.name === 'frontend-vercel-react-best-practices',
    ),
  ).toMatchObject({
    name: 'frontend-vercel-react-best-practices',
    source: 'frontend:.agents/skills/vercel-react-best-practices',
    enabled: false,
    materialization: 'proxied',
  })
  expect(
    fs.existsSync(
      '/workspace/.agents/skills/frontend-vercel-react-best-practices/SKILL.md',
    ),
  ).toBe(false)
})

test('exact user preference beats matching wildcard preference', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      '*:*': 'enabled',
      'frontend:*': 'disabled',
      'frontend:primary': 'enabled',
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

test('exact repo-scoped user preference can disable a default-enabled generated proxy', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      'frontend:vercel-react-best-practices': 'disabled',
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
      matchedBy: 'manifest:frontend:vercel-react-best-practices',
      name: 'frontend-vercel-react-best-practices',
      source: 'frontend:.agents/skills/vercel-react-best-practices',
    }),
  ])
  expect(
    fs.existsSync(
      '/workspace/.agents/skills/frontend-vercel-react-best-practices/SKILL.md',
    ),
  ).toBe(false)
})

test('namespaceless user preference matches a public skill name', () => {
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
    ['project-coding', false, 'manifest:*'],
    ['project-linear', true, 'manifest:project-linear'],
  ])
})

test('longer user wildcard beats broader wildcard preference', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      '*:*': 'disabled',
      'frontend:*': 'enabled',
      'frontend:internal-*': 'disabled',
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
    userSkills: { '*:*': 'enabled', 'frontend:*': 'disabled' },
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
    '*:*': 'enabled',
    'frontend:*': 'disabled',
  })
})

test('user preference wildcards can match either repo or skill name', () => {
  const { options, repoRoot } = createSkillWorkspace({
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'client-frontend', github: 'example-org/client-frontend' },
      { name: 'client-libraries', github: 'example-org/client-libraries' },
    ],
    userSkills: {
      '*:*': 'enabled',
      '*:shared': 'disabled',
      'client*:shared': 'enabled',
      'client-libraries:*-potato': 'disabled',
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
    ['client-libraries-shared', true],
    ['client-libraries-sweet-potato', false],
  ])
})

test('user preferences can match source paths with or without leading dot slash', () => {
  const { options, repoRoot } = createSkillWorkspace({
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'frontend', github: 'example-org/frontend' },
      { name: 'libraries', github: 'example-org/libraries' },
    ],
    userSkills: {
      '*:*': 'enabled',
      'frontend:./.agents/skills/internal-*': 'disabled',
      'libraries:.agents/skills/internal-*': 'disabled',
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
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    }),
  )

  options.extends = 'custom/base.json'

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

test('extends array merges multiple base configs left-to-right', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: { sources: { global: [], scoped: [] }, skills: {} },
  })

  // First base: enables everything, provides sources
  fs.mkdirSync(path.posix.join(repoRoot, 'bases'), { recursive: true })
  fs.writeFileSync(
    path.posix.join(repoRoot, 'bases/common.json'),
    JSON.stringify({
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    }),
  )

  // Second base: disables a specific skill
  fs.writeFileSync(
    path.posix.join(repoRoot, 'bases/strict.json'),
    JSON.stringify({ skills: { 'project-debug': 'disabled' } }),
  )

  options.extends = ['bases/common.json', 'bases/strict.json']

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

test('exact skill key beats skillset key in user preferences', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      'skillset:product-web': 'disabled',
      'skills:project-coding': 'enabled',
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

test('skillset key beats repo:* wildcard in user preferences', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { 'skills:*': 'disabled', 'skillset:product-web': 'enabled' },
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

test('source preference can disable scoped sources while keeping global sources enabled', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills', '*/skills'], scoped: ['*/.agents/skills'] },
      skills: {
        '*:skills': 'enabled',
        '*:.agents/skills/**': 'disabled',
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
    ['frontend-web-helper', false, 'manifest:*:.agents/skills/**'],
    ['project-coding', true, 'manifest:*:skills'],
  ])
})

test('namespace path preference can target one folder source', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { scoped: ['*/.agents/skills'] },
      skills: {
        '*:.agents/skills/**': 'enabled',
        'frontend:.agents/skills/**': 'disabled',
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
    ['frontend-web-helper', false, 'manifest:frontend:.agents/skills/**'],
    ['libraries-package-helper', true, 'manifest:*:.agents/skills/**'],
  ])
})

test('source prefix remains a compatibility alias for source preferences', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { scoped: ['*/.agents/skills'] },
      skills: {
        'source:*/.agents/skills/**': 'disabled',
      },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  writeSkill({
    name: 'web-helper',
    relativePath: 'frontend/.agents/skills/web-helper',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  expect(
    result.lock.map((skill: SkillLockEntry) => [
      skill.name,
      skill.enabled,
      skill.matchedBy,
    ]),
  ).toEqual([
    ['frontend-web-helper', false, 'manifest:source:*/.agents/skills/**'],
  ])
})
