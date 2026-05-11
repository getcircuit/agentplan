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

import { generateSkills } from './generate-skills.ts'
import {
  createSkillWorkspace,
  executeActions,
  writeSkill,
} from '#test/utils/skill-fixtures.ts'

type SkillLockEntry = {
  enabled: boolean
  name: string
  source: string
}

type UserPreferenceSchemaProperty = {
  description?: string
  oneOf: Array<{ enum?: string[]; type?: string; pattern?: string; description?: string }>
}

type UserSkillsSchema = {
  skillsProperty: {
    properties: Record<string, UserPreferenceSchemaProperty>
    [key: string]: unknown
  }
}

function expectUserPreferenceSchemaProperty(
  property: UserPreferenceSchemaProperty | undefined,
): void {
  expect(property?.oneOf?.[0]).toEqual({ enum: ['disabled', 'enabled'] })
  expect(property?.oneOf?.[1]).toMatchObject({
    type: 'string',
    pattern: '^file:',
  })
}

test('standalone skills symlink source package entries and folder-scoped skills are proxied', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'], scoped: ['*/.agents/skills'] },
      skills: { '*': 'enabled' },
    },
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'workspace-meta',
    relativePath: 'skills/workspace-meta',
    root: repoRoot,
    options: { body: 'Original workspace meta body.' },
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'skills/workspace-meta/references'), {
    recursive: true,
  })
  fs.writeFileSync(
    path.posix.join(repoRoot, 'skills/workspace-meta/references/guide.md'),
    'Reference file.\n',
  )
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  executeActions(generateSkills(options))

  const standalonePath = '/workspace/.agents/skills/workspace-meta/SKILL.md'
  expect(fs.existsSync(standalonePath)).toBe(true)
  expect(fs.readlinkSync(standalonePath)).toBe(
    '../../../skills/workspace-meta/SKILL.md',
  )
  expect(fs.readFileSync(standalonePath, 'utf8')).toContain(
    'Original workspace meta body.',
  )
  expect(fs.readFileSync(standalonePath, 'utf8')).not.toContain('Scoped skill.')
  expect(
    fs.readlinkSync('/workspace/.agents/skills/workspace-meta/references'),
  ).toBe('../../../skills/workspace-meta/references')
  expect(
    fs.readFileSync(
      '/workspace/.agents/skills/workspace-meta/references/guide.md',
      'utf8',
    ),
  ).toBe('Reference file.\n')

  const proxyPath =
    '/workspace/.agents/skills/frontend-customer-facing/SKILL.md'
  expect(fs.existsSync(proxyPath)).toBe(true)
  expect(fs.lstatSync(proxyPath).isSymbolicLink()).toBe(false)
  expect(fs.readFileSync(proxyPath, 'utf8')).toMatch(
    /name: "frontend-customer-facing"/,
  )
  expect(fs.readFileSync(proxyPath, 'utf8')).toMatch(
    /Applicable when working in `frontend`\./,
  )
  expect(fs.readFileSync(proxyPath, 'utf8')).toMatch(/Scoped skill\./)
  expect(fs.readFileSync(proxyPath, 'utf8')).toMatch(
    /Read `frontend\/\.agents\/skills\/customer-facing\/SKILL\.md`/,
  )
})

test('proxy frontmatter quotes descriptions that contain YAML-sensitive characters', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { '*': 'enabled' },
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
    options: { description: 'Uses labels: alpha # beta' },
  })

  executeActions(generateSkills(options))

  expect(
    fs.readFileSync(
      '/workspace/.agents/skills/frontend-customer-facing/SKILL.md',
      'utf8',
    ),
  ).toMatch(
    /description: "Applicable when working in `frontend`\. Uses labels: alpha # beta"/,
  )
})

test('generated schema includes concrete skill and wildcard autocomplete', () => {
  const { options, repoRoot } = createSkillWorkspace()
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  const result = generateSkills(options)
  executeActions(result)

  const schema = result.schema as UserSkillsSchema
  expectUserPreferenceSchemaProperty(schema.skillsProperty.properties['*'])
  expectUserPreferenceSchemaProperty(
    schema.skillsProperty.properties['frontend:*'],
  )
  expectUserPreferenceSchemaProperty(
    schema.skillsProperty.properties['frontend-customer-facing'],
  )
  expectUserPreferenceSchemaProperty(
    schema.skillsProperty.properties['frontend:customer-facing'],
  )
  expect(
    schema.skillsProperty.properties['frontend-customer-facing'].description,
  ).toMatch(
    /Public skill name\. Source: frontend:\.agents\/skills\/customer-facing\./,
  )
  expect(
    schema.skillsProperty.properties['frontend:customer-facing'].description,
  ).toMatch(/Source: frontend:\.agents\/skills\/customer-facing\./)
  expect(
    schema.skillsProperty.properties['frontend:.agents/skills/customer-facing'],
  ).toBeUndefined()
})

test('generated schema suggests cross-repo skill wildcard only when useful', () => {
  const { options, repoRoot } = createSkillWorkspace({
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'frontend', github: 'example-org/frontend' },
      { name: 'web-packages', github: 'example-org/web-packages' },
    ],
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  fs.mkdirSync(path.posix.join(repoRoot, 'web-packages'), { recursive: true })
  writeSkill({
    name: 'shared',
    relativePath: 'frontend/.agents/skills/shared',
    root: repoRoot,
  })
  writeSkill({
    name: 'shared',
    relativePath: 'web-packages/.agents/skills/shared',
    root: repoRoot,
  })
  writeSkill({
    name: 'only-frontend',
    relativePath: 'frontend/.agents/skills/only-frontend',
    root: repoRoot,
  })

  const result = generateSkills(options)
  executeActions(result)

  const schema = result.schema as UserSkillsSchema
  expectUserPreferenceSchemaProperty(
    schema.skillsProperty.properties['*:shared'],
  )
  expect(schema.skillsProperty.properties['*:only-frontend']).toBeUndefined()
})

test('generated schema includes skillset keys from skill frontmatter', () => {
  const { options, repoRoot } = createSkillWorkspace()
  writeSkill({
    name: 'acme-coding',
    relativePath: 'skills/acme-coding',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })
  writeSkill({
    name: 'acme-figma',
    relativePath: 'skills/acme-figma',
    root: repoRoot,
    options: { skillsets: ['product-web', 'design'] },
  })
  writeSkill({
    name: 'acme-pr',
    relativePath: 'skills/acme-pr',
    root: repoRoot,
  })

  const result = generateSkills(options)
  executeActions(result)

  const schema = result.schema as UserSkillsSchema
  expectUserPreferenceSchemaProperty(
    schema.skillsProperty.properties['skillset:product-web'],
  )
  expectUserPreferenceSchemaProperty(
    schema.skillsProperty.properties['skillset:design'],
  )
  expect(schema.skillsProperty.properties['skillset:nonexistent']).toBeUndefined()
})

test('disabled skills stay in the lock but are not materialized', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { '*:*': 'disabled' },
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  const result = generateSkills(options)
  executeActions(result)

  expect(result.lock).toMatchObject([
    {
      name: 'frontend-customer-facing',
      source: 'frontend:.agents/skills/customer-facing',
      enabled: false,
      materialization: 'proxied',
    },
  ])
  expect(
    fs.existsSync(
      '/workspace/.acme-workspace/proxied-skills/_frontend-customer-facing/SKILL.md',
    ),
  ).toBe(false)
})

test('renamed source skills replace stale generated proxy surfaces', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { '*': 'enabled' },
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'old-name',
    relativePath: 'frontend/.agents/skills/old-name',
    root: repoRoot,
  })
  const firstResult = generateSkills(options)
  executeActions(firstResult)

  fs.rmSync(path.posix.join(repoRoot, 'frontend/.agents/skills/old-name'), {
    recursive: true,
    force: true,
  })
  writeSkill({
    name: 'new-name',
    relativePath: 'frontend/.agents/skills/new-name',
    root: repoRoot,
  })

  const result = generateSkills({ ...options, previousLockSkills: firstResult.lock })
  executeActions(result)

  expect(result.lock).toMatchObject([
    {
      name: 'frontend-new-name',
      source: 'frontend:.agents/skills/new-name',
      enabled: true,
      materialization: 'proxied',
    },
  ])
  expect(
    fs.existsSync('/workspace/.agents/skills/frontend-new-name/SKILL.md'),
  ).toBe(true)
  expect(
    fs.existsSync('/workspace/.agents/skills/frontend-old-name/SKILL.md'),
  ).toBe(false)
})

test('deleted source skills are removed from lock and generated runtime links', () => {
  const { options, repoRoot } = createSkillWorkspace()
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'temporary',
    relativePath: 'frontend/.agents/skills/temporary',
    root: repoRoot,
  })
  const firstResult = generateSkills(options)
  executeActions(firstResult)

  fs.rmSync(path.posix.join(repoRoot, 'frontend/.agents/skills/temporary'), {
    recursive: true,
    force: true,
  })

  const result = generateSkills({ ...options, previousLockSkills: firstResult.lock })
  executeActions(result)

  expect(result.lock).toEqual([])
  expect(
    fs.existsSync('/workspace/.agents/skills/frontend-temporary/SKILL.md'),
  ).toBe(false)
})

test('user-owned concrete preferences are preserved after a source skill is removed', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      'frontend:temporary': 'enabled',
    },
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'temporary',
    relativePath: 'frontend/.agents/skills/temporary',
    root: repoRoot,
  })
  const firstResult = generateSkills(options)
  executeActions(firstResult)

  fs.rmSync(path.posix.join(repoRoot, 'frontend/.agents/skills/temporary'), {
    recursive: true,
    force: true,
  })

  const result = generateSkills({ ...options, previousLockSkills: firstResult.lock })
  executeActions(result)

  expect(result.lock).toEqual([])
  expect(options.skills).toMatchObject({
    'frontend:temporary': 'enabled',
  })
})
