import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

import { groupAmbients, resolveState } from './resolve-state.ts'

function tempConfig(contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')
  fs.writeFileSync(configPath, contents)
  return configPath
}

test('degrades to empty sections when nothing is generated', () => {
  const configPath = tempConfig('{}')

  const state = resolveState({ configPath })

  expect(state.config.path).toBe(path.resolve(configPath))
  expect(state.config.skills).toEqual([])
  expect(state.config.targets).toEqual([])
  expect(state.config.skillsets).toEqual([])
  expect(state.config.mcp).toEqual([])
  expect(state.config.sources).toEqual({ skills: [], instructions: [] })
  expect(state.config.preferences).toEqual([])
  expect(state.plan.skills).toBeNull()
  expect(state.disk.mcp).toBeNull()
  expect(state.environment.agents).toEqual([])
})

test('surfaces user skill sources with exposure, provenance, and existence', () => {
  const configPath = tempConfig(
    '{\n  "sources": {\n    "skills": {\n      "global": ["my-skills"],\n      "scoped": ["repo/.agents/skills"]\n    }\n  }\n}\n',
  )
  // One root exists on disk, the other does not, so the UI can flag the typo.
  fs.mkdirSync(path.join(path.dirname(configPath), 'my-skills'))

  const { sources } = resolveState({ configPath }).config

  expect(sources.skills).toEqual([
    {
      path: 'my-skills',
      provenance: 'user',
      exposure: 'global',
      isGlob: false,
      matched: ['my-skills'],
    },
    {
      path: 'repo/.agents/skills',
      provenance: 'user',
      exposure: 'scoped',
      isGlob: false,
      matched: [],
    },
  ])
})

test('a glob skill root is found when any directory matches it', () => {
  const configPath = tempConfig(
    '{\n  "sources": {\n    "skills": {\n      "scoped": ["*/.agents/skills"]\n    }\n  }\n}\n',
  )
  const root = path.dirname(configPath)
  // Two repos under the workspace carry `.agents/skills`; the glob resolves, so
  // the root must read as found rather than judged against the literal star path.
  fs.mkdirSync(path.join(root, 'frontend', '.agents', 'skills'), {
    recursive: true,
  })
  fs.mkdirSync(path.join(root, 'domain', '.agents', 'skills'), {
    recursive: true,
  })

  const { sources } = resolveState({ configPath }).config

  // The root resolves to every matching directory, sorted, so the UI can show
  // coverage and drill into them.
  expect(sources.skills).toEqual([
    {
      path: '*/.agents/skills',
      provenance: 'user',
      exposure: 'scoped',
      isGlob: true,
      matched: ['domain/.agents/skills', 'frontend/.agents/skills'],
    },
  ])
})

test('a glob skill root matches nothing when no directory matches it', () => {
  const configPath = tempConfig(
    '{\n  "sources": {\n    "skills": {\n      "scoped": ["*/.agents/skills"]\n    }\n  }\n}\n',
  )
  // No repo carries `.agents/skills`, so the glob genuinely matches nothing.
  const { sources } = resolveState({ configPath }).config

  expect(sources.skills).toEqual([
    {
      path: '*/.agents/skills',
      provenance: 'user',
      exposure: 'scoped',
      isGlob: true,
      matched: [],
    },
  ])
})

test('lists declared instruction patterns even when they match nothing', () => {
  const configPath = tempConfig(
    '{\n  "sources": {\n    "instructions": ["*.potato", "fasfdas"]\n  }\n}\n',
  )

  const { sources } = resolveState({ configPath }).config

  // Both are user-declared and resolve to no files; neither is silently dropped.
  // *.potato matches nothing on disk, so it is not "covered" (genuinely dead).
  expect(sources.instructions).toEqual([
    {
      path: '*.potato',
      provenance: 'user',
      match: {
        files: [],
        isGlob: true,
        covered: false,
        matched: [],
        resolution: 'matches-nothing',
        contents: {},
      },
    },
    {
      path: 'fasfdas',
      provenance: 'user',
      match: {
        files: [],
        isGlob: false,
        covered: false,
        matched: [],
        resolution: 'not-found',
        contents: {},
      },
    },
  ])
})

test('a glob that contributes nothing but matches a file on disk reads as covered', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  fs.writeFileSync(path.join(dir, 'AGENTS.role.md'), '# role')
  const configPath = path.join(dir, 'agentplan.jsonc')
  fs.writeFileSync(
    configPath,
    '{\n  "sources": {\n    "instructions": ["AGENTS.*.md"]\n  }\n}\n',
  )

  const glob = resolveState({ configPath }).config.sources.instructions.find(
    (source) => source.path === 'AGENTS.*.md',
  )

  // Matches AGENTS.role.md on disk, so it is redundant/covered, not dead. The
  // matched file is surfaced so the UI can show what the glob covers.
  expect(glob?.match).toEqual({
    files: [],
    isGlob: true,
    covered: true,
    matched: ['AGENTS.role.md'],
    resolution: 'covered',
    contents: { 'AGENTS.role.md': '# role' },
  })
})

test('the merged skill preferences surface with provenance', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  fs.writeFileSync(
    path.join(dir, 'base.json'),
    JSON.stringify({ skills: { '*': 'enabled' } }),
  )
  const configPath = path.join(dir, 'agentplan.jsonc')
  fs.writeFileSync(
    configPath,
    '{\n  "extends": "base.json",\n  "skills": {\n    "frontend:*": "disabled"\n  }\n}\n',
  )

  const { preferences } = resolveState({ configPath }).config

  expect(preferences).toEqual([
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
    {
      key: 'frontend:*',
      state: 'disabled',
      provenance: 'user',
      kind: 'group',
    },
  ])
})

test('projects each skill reason with the rule kind and label classified in core', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')
  fs.writeFileSync(configPath, '{ "skills": {} }\n')
  // A lock is the read source for the skills plan; its `matchedBy` carries the
  // winning rule, which resolve-state classifies (no UI re-parsing).
  fs.writeFileSync(
    path.join(dir, 'agentplan.lock.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      skills: [
        {
          name: 'frontend-coding',
          source: 'frontend:coding',
          enabled: true,
          materialization: 'proxied',
          matchedBy: 'manifest:frontend:*',
        },
        {
          name: 'frontend-pr',
          source: 'frontend:pr',
          enabled: false,
          materialization: 'proxied',
          matchedBy: 'manifest:*:.agents/skills/pr',
        },
      ],
    })}\n`,
  )

  const { skills } = resolveState({ configPath }).config
  const byName = new Map(skills.map((skill) => [skill.name, skill]))

  // A `<ns>:*` group default and a `*:<name>` cross-cutting rule, classified and
  // labeled once in core so the UI only renders them.
  expect(byName.get('frontend-coding')?.reason).toMatchObject({
    kind: 'group',
    label: 'frontend',
  })
  expect(byName.get('frontend-pr')?.reason).toMatchObject({
    kind: 'cross-cutting',
    label: 'pr',
  })
})

test('tags each skill with its source root and surfaces its namespace', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  // A declared root that resolves to a real dir on disk, so a skill under it is
  // claimed; a skill outside any declared root stays unclaimed.
  fs.mkdirSync(path.join(dir, 'repo', '.agents', 'skills', 'pr'), {
    recursive: true,
  })
  const configPath = path.join(dir, 'agentplan.jsonc')
  fs.writeFileSync(
    configPath,
    '{\n  "sources": {\n    "skills": {\n      "scoped": ["repo/.agents/skills"]\n    }\n  },\n  "skills": {}\n}\n',
  )
  fs.writeFileSync(
    path.join(dir, 'agentplan.lock.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      skills: [
        {
          name: 'repo-pr',
          namespace: 'repo',
          source: 'repo:pr',
          sourcePath: 'repo/.agents/skills/pr',
          enabled: true,
          materialization: 'proxied',
        },
        {
          name: 'loose',
          namespace: 'loose',
          source: 'loose:loose',
          sourcePath: 'elsewhere/loose',
          enabled: true,
          materialization: 'proxied',
        },
      ],
    })}\n`,
  )

  const { skills } = resolveState({ configPath }).config
  const byName = new Map(skills.map((skill) => [skill.name, skill]))

  // The skill under the declared root is tagged with that root's path; the one
  // outside every root is null. Namespace is carried straight through.
  expect(byName.get('repo-pr')?.sourceRoot).toBe('repo/.agents/skills')
  expect(byName.get('repo-pr')?.namespace).toBe('repo')
  expect(byName.get('loose')?.sourceRoot).toBeNull()
})

test('surfaces inherited skill sources and MCP servers from extends', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  fs.writeFileSync(
    path.join(dir, 'base.json'),
    JSON.stringify({
      sources: { skills: { global: ['base-skills'] } },
      mcp: { docs: { url: 'https://docs.example.com' } },
    }),
  )
  const configPath = path.join(dir, 'agentplan.jsonc')
  fs.writeFileSync(
    configPath,
    '{\n  "extends": "base.json",\n  "sources": {\n    "skills": {\n      "global": ["my-skills"]\n    }\n  }\n}\n',
  )

  const { sources, mcp } = resolveState({ configPath }).config

  expect(sources.skills).toEqual([
    {
      path: 'base-skills',
      provenance: 'inherited',
      exposure: 'global',
      isGlob: false,
      matched: [],
    },
    {
      path: 'my-skills',
      provenance: 'user',
      exposure: 'global',
      isGlob: false,
      matched: [],
    },
  ])
  expect(mcp).toEqual([
    {
      name: 'docs',
      type: 'remote',
      enabled: true,
      provenance: 'inherited',
      materializedTargets: [],
      url: 'https://docs.example.com',
    },
  ])
})

test('surfaces an MCP server non-secret fields while hiding secret values', () => {
  const configPath = tempConfig(
    JSON.stringify({
      mcp: {
        knip: {
          command: 'npx',
          args: ['-y', 'knip-mcp'],
          env: { KNIP_TOKEN: 'super-secret' },
        },
      },
    }),
  )

  const server = resolveState({ configPath }).config.mcp.find(
    (entry) => entry.name === 'knip',
  )

  expect(server).toMatchObject({
    name: 'knip',
    command: 'npx',
    args: ['-y', 'knip-mcp'],
    envKeys: ['KNIP_TOKEN'],
  })
  // The secret value never appears anywhere in the serialized state.
  expect(JSON.stringify(resolveState({ configPath }))).not.toContain(
    'super-secret',
  )
})

test('group ambient lets a source rule win over the global default for its namespace', () => {
  // The cascade the old UI model missed: a `source:<root>` rule sits between the
  // global `*` default and a `<ns>:*` group. With `* enabled` but the owning
  // source disabled, the namespace group's ambient must be the source state.
  const preferences = [
    { key: '*', state: 'enabled' as const, kind: 'default' as const },
    {
      key: 'source:../shared/skills',
      state: 'disabled' as const,
      kind: 'source' as const,
    },
  ]
  // A skill in namespace `ns` discovered under that source root, so the root owns
  // the namespace.
  const skills = [{ namespace: 'ns', sourceRoot: '../shared/skills' }]
  const sources = { skills: [{ path: '../shared/skills' }] }

  const ambients = groupAmbients(preferences, skills, sources)

  // The namespace group falls back to the source rule (tier 1 beats tier 0), not
  // the enabling global default.
  expect(ambients['ns:*']).toBe('disabled')
  // The source-root group has only the global default below it, so it falls back
  // to `* enabled`.
  expect(ambients['source:../shared/skills']).toBe('enabled')
})

test('group ambient falls back to the global default for a namespace with no owning source rule', () => {
  const preferences = [
    { key: '*', state: 'enabled' as const, kind: 'default' as const },
  ]
  const skills = [{ namespace: 'ns', sourceRoot: '../shared/skills' }]
  const sources = { skills: [{ path: '../shared/skills' }] }

  const ambients = groupAmbients(preferences, skills, sources)

  // No `source:` rule, so the namespace group falls back to the global default.
  expect(ambients['ns:*']).toBe('enabled')
})

test('derives skillsets from config preference keys', () => {
  const configPath = tempConfig(
    '{\n  "skills": {\n    "skillset:product-web": "enabled",\n    "skillset:mobile": "disabled"\n  }\n}\n',
  )

  const { skillsets } = resolveState({ configPath }).config

  expect(skillsets).toEqual([
    { name: 'mobile', state: 'disabled' },
    { name: 'product-web', state: 'enabled' },
  ])
})
