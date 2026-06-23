import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

import { resolveState } from './resolve-state.ts'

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
    { path: 'my-skills', provenance: 'user', exposure: 'global', exists: true },
    {
      path: 'repo/.agents/skills',
      provenance: 'user',
      exposure: 'scoped',
      exists: false,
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
      match: { files: [], isGlob: true, covered: false, matched: [] },
    },
    {
      path: 'fasfdas',
      provenance: 'user',
      match: { files: [], isGlob: false, covered: false, matched: [] },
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
    { key: '*', state: 'enabled', provenance: 'inherited' },
    { key: 'frontend:*', state: 'disabled', provenance: 'user' },
  ])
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
      exists: false,
    },
    {
      path: 'my-skills',
      provenance: 'user',
      exposure: 'global',
      exists: false,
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
