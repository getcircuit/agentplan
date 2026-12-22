import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'

import { applyGenerateOutputs } from './apply.ts'
import { configEditLockRefusal } from './config-pipeline.ts'
import { generate } from './generate.ts'
import { generateWorkspace } from './generate-workspace.ts'
import { resolveState } from './resolve-state.ts'
import { HARNESS_IDS } from './agents/index.ts'
import type { HarnessId } from './agents/contract.ts'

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
  expect(state.config.skillsets).toEqual([])
  expect(state.config.mcp).toEqual([])
  expect(state.config.sources).toEqual({ skills: [], instructions: [] })
  expect(state.config.preferences).toEqual([])
  // A present-but-empty config recomputes an empty inventory (not null, which is
  // reserved for a missing config). With no sources and no generated lock there
  // is nothing to be out of sync against, so it degrades to a clean empty plan.
  expect(state.plan.skills).toMatchObject({
    total: 0,
    enabled: 0,
    disabled: 0,
    skills: [],
    problems: [],
    status: 'synced',
  })
  expect(state.disk.mcp).toBeNull()
  expect(state.issues).toEqual([])
  // The implicit built-in root always leads the sources, even with no config: it
  // is tool-owned and read regardless of declaration. With nothing on disk it
  // resolves to no dirs but still shows so the UI knows where agents may be read.
  expect(state.customAgents).toEqual({
    sources: [
      {
        path: '.agentplan/agents',
        provenance: 'inherited',
        implicit: true,
        exposure: 'global',
        isGlob: false,
        matched: [],
      },
    ],
    agents: [],
  })
})

test('surfaces custom-agent sources and resolved agents with per-harness status', () => {
  const configPath = tempConfig(
    '{\n  "harnesses": { "claude-code": "enabled", "gemini": "disabled" },\n  "sources": {\n    "customAgents": ["agents"]\n  }\n}\n',
  )

  const root = path.dirname(configPath)

  fs.mkdirSync(path.join(root, 'agents'))
  // One canonical agent definition under the declared root.
  fs.writeFileSync(
    path.join(root, 'agents', 'reviewer.md'),
    '---\nname: reviewer\ndescription: Reviews diffs.\n---\nYou review code.\n',
  )

  const { customAgents } = resolveState({ configPath })

  // The implicit built-in root leads, then the declared source root. `matched`
  // reports the agent FILES each source resolves to (what generation reads), not
  // the containing directory, so a file/file-glob source is not shown as empty.
  expect(customAgents.sources).toEqual([
    {
      path: '.agentplan/agents',
      provenance: 'inherited',
      implicit: true,
      exposure: 'global',
      isGlob: false,
      matched: [],
    },
    {
      path: 'agents',
      provenance: 'user',
      exposure: 'global',
      isGlob: false,
      matched: ['agents/reviewer.md'],
    },
  ])

  // The agent resolves with its identity, description, and source path.
  expect(customAgents.agents).toHaveLength(1)
  const agent = customAgents.agents[0]

  expect(agent.name).toBe('reviewer')
  expect(agent.description).toBe('Reviews diffs.')
  expect(agent.sourcePath).toBe('agents/reviewer.md')

  // Claude Code is explicitly enabled, so its harness row is `written` with a
  // materialized file path; the row carries the human harness label.
  const claude = agent.harnesses.find((row) => row.surfaceId === 'claude-code')

  expect(claude).toBeDefined()
  expect(claude?.status).toBe('written')
  expect(claude?.label).toBe('Claude Code')
  expect(claude?.artifactPath).toBe('.claude/agents/reviewer.md')

  // A disabled harness reports `disabled`, never a written file.
  const disabled = agent.harnesses.find((row) => row.surfaceId === 'gemini')

  expect(disabled?.status).toBe('disabled')
  expect(disabled?.artifactPath).toBeNull()
})

test('resolves the artifact path for an agent whose name contains a colon', () => {
  // A colon is a valid filename character on Linux, so an agent name may contain
  // one. The ledger id is custom-agent:<surfaceId>:<agentName>; naive splitting
  // on every colon would truncate the name and drop its artifact path.
  const configPath = tempConfig(
    '{\n  "harnesses": { "claude-code": "enabled" },\n  "sources": {\n    "customAgents": ["agents"]\n  }\n}\n',
  )

  const root = path.dirname(configPath)

  fs.mkdirSync(path.join(root, 'agents'))
  // The filename stem must equal the frontmatter name, so the file itself
  // carries the colon. The ledger id then holds a colon inside the agent name.
  fs.writeFileSync(
    path.join(root, 'agents', 'scope:build.md'),
    '---\nname: "scope:build"\ndescription: Builds a scope.\n---\nYou build scopes.\n',
  )

  const { customAgents } = resolveState({ configPath })

  const agent = customAgents.agents.find((row) => row.name === 'scope:build')

  expect(agent).toBeDefined()
  const claude = agent?.harnesses.find((row) => row.surfaceId === 'claude-code')

  expect(claude?.status).toBe('written')
  expect(claude?.artifactPath).toBe('.claude/agents/scope:build.md')
})

test('declaring the implicit custom-agent root does not double its source row', () => {
  // A config that redeclares the built-in `.agentplan/agents` root as a global
  // source must not yield two rows: the implicit row is shown once, deduped.
  const configPath = tempConfig(
    '{\n  "sources": {\n    "customAgents": [".agentplan/agents"]\n  }\n}\n',
  )

  const { customAgents } = resolveState({ configPath })

  const implicitRows = customAgents.sources.filter(
    (source) => source.path === '.agentplan/agents',
  )

  expect(implicitRows).toHaveLength(1)
  expect(implicitRows[0]?.implicit).toBe(true)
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
      ruleKey: 'my-skills/**',
    },
    {
      path: 'repo/.agents/skills',
      provenance: 'user',
      exposure: 'scoped',
      isGlob: false,
      matched: [],
      ruleKey: 'repo/.agents/skills/**',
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
      ruleKey: '*/.agents/skills/**',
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
      ruleKey: '*/.agents/skills/**',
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

test('lists targeted instruction audience and keeps same-path sources distinct', () => {
  const configPath = tempConfig(`{
    "sources": {
      "instructions": [
        "shared.md",
        { "include": "shared.md", "harnesses": ["claude-code"] }
      ]
    },
    "harnesses": { "claude-code": "enabled" }
  }`)
  const root = path.dirname(configPath)
  fs.writeFileSync(path.join(root, 'shared.md'), '# Shared')

  applyGenerateOutputs({
    configPath,
    result: generate({ configPath, detectedHarnesses: new Set<HarnessId>() }),
    skillOutputs: null,
  })

  const instructions = resolveState({ configPath }).config.sources.instructions

  expect(instructions).toHaveLength(2)
  expect(instructions[0]).toMatchObject({
    path: 'shared.md',
    provenance: 'user',
  })
  expect(instructions[0]?.harnesses).toBeUndefined()
  expect(instructions[1]).toMatchObject({
    path: 'shared.md',
    harnesses: ['claude-code'],
    provenance: 'user',
    match: {
      files: [],
      matched: ['shared.md'],
      covered: true,
      resolution: 'covered',
    },
  })
  expect(instructions[1]?.key).toBeDefined()
})

test('treats a literal source that disappears during state resolution as absent', () => {
  const configPath = tempConfig(`{
    "sources": { "instructions": ["AGENTS.role.md"] }
  }`)
  const literalPath = path.join(path.dirname(configPath), 'AGENTS.role.md')
  fs.writeFileSync(literalPath, '# Role')

  const statSync = fs.statSync
  let literalStats = 0
  const spy = vi.spyOn(fs, 'statSync').mockImplementation((...args) => {
    if (String(args[0]) === literalPath && ++literalStats === 1) {
      throw new Error('source disappeared')
    }
    return statSync(...args)
  })

  try {
    const instruction = resolveState({ configPath }).config.sources
      .instructions[0]

    expect(literalStats).toBe(1)
    expect(instruction?.match).toMatchObject({
      matched: [],
      resolution: 'not-found',
    })
  } finally {
    spy.mockRestore()
  }
})

test('reports a file skipped by an exclusion as excluded', () => {
  const configPath = tempConfig(`{
    "sources": {
      "instructions": [
        "shared.md",
        { "include": ["startup.md", "other.md"], "harnesses": ["claude-code"] },
        { "exclude": ["start*.md"], "harnesses": ["claude-code"] }
      ]
    },
    "harnesses": { "claude-code": "enabled" }
  }`)
  const root = path.dirname(configPath)
  fs.writeFileSync(path.join(root, 'shared.md'), '# Shared')
  fs.writeFileSync(path.join(root, 'startup.md'), '# Startup')

  applyGenerateOutputs({
    configPath,
    result: generate({ configPath, detectedHarnesses: new Set<HarnessId>() }),
    skillOutputs: null,
  })

  const sources = resolveState({ configPath }).config.sources.instructions

  expect(
    sources.find((source) => source.path === 'startup.md')?.match,
  ).toMatchObject({
    files: [],
    matched: ['startup.md'],
    excluded: ['startup.md'],
    resolution: 'excluded',
  })
})

test('shows what a glob contributes before the first generation', () => {
  const configPath = tempConfig('{"sources":{"instructions":["AGENTS.*.md"]}}')
  fs.writeFileSync(
    path.join(path.dirname(configPath), 'AGENTS.role.md'),
    '# role',
  )

  const [glob] = resolveState({ configPath }).config.sources.instructions

  expect(glob?.match).toEqual({
    files: ['AGENTS.role.md'],
    isGlob: true,
    covered: false,
    matched: ['AGENTS.role.md'],
    resolution: 'files',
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
    '{\n  "extends": "base.json",\n  "skills": {\n    "frontend/**": "disabled"\n  }\n}\n',
  )

  const { preferences } = resolveState({ configPath }).config

  expect(preferences).toEqual([
    { key: '*', state: 'enabled', provenance: 'inherited', kind: 'default' },
    {
      key: 'frontend/**',
      state: 'disabled',
      provenance: 'user',
      kind: 'path-glob',
    },
  ])
})

test('projects each skill reason with the rule kind and label classified in core', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  // Real on-disk scoped sources: the skills plan is recomputed from them, and
  // each entry's `matchedBy` carries the winning preference key that
  // resolve-state classifies (no UI re-parsing).
  for (const skillName of ['coding', 'pr', 'test-unit']) {
    const skillDir = path.join(dir, 'frontend/.agents/skills', skillName)

    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: ${skillName}\ndescription: ${skillName} skill.\n---\n\nBody.\n`,
    )
  }

  fs.writeFileSync(
    configPath,
    `${JSON.stringify({
      sources: { skills: { scoped: ['frontend/.agents/skills'] } },
      // `frontend/**` is a path glob; `frontend-pr` is a more-specific name
      // rule, so `pr` resolves disabled and `matchedBy: frontend-pr`.
      skills: {
        'frontend/**': 'enabled',
        'frontend-pr': 'disabled',
        'frontend-test-*': 'disabled',
      },
    })}\n`,
  )

  const { skills } = resolveState({ configPath }).config
  const byName = new Map(skills.map((skill) => [skill.name, skill]))

  // A path glob, a name and a name glob, classified and labeled once in core so the
  // UI only renders them.
  expect(byName.get('frontend-coding')?.reason).toMatchObject({
    kind: 'path-glob',
    label: 'frontend/**',
  })
  expect(byName.get('frontend-pr')?.reason).toMatchObject({
    kind: 'name',
    label: 'frontend-pr',
  })
  expect(byName.get('frontend-test-unit')?.reason).toMatchObject({
    kind: 'name-glob',
    label: 'frontend-test-*',
  })
})

test('tags each skill with its source root', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))

  // A declared scoped root claims the skill discovered under it. A second skill
  // is pinned by `file:` to a package outside every declared root: `file:` pins
  // inject an implicit source that never appears in the declared `sources.skills`
  // list, so that skill stays unclaimed (sourceRoot null).
  const repoSkillDir = path.join(dir, 'repo', '.agents', 'skills', 'pr')

  fs.mkdirSync(repoSkillDir, { recursive: true })
  fs.writeFileSync(
    path.join(repoSkillDir, 'SKILL.md'),
    '---\nname: pr\ndescription: PR skill.\n---\n\nBody.\n',
  )

  const looseSkillDir = path.join(dir, 'elsewhere', 'loose')

  fs.mkdirSync(looseSkillDir, { recursive: true })
  fs.writeFileSync(
    path.join(looseSkillDir, 'SKILL.md'),
    '---\nname: loose\ndescription: Loose skill.\n---\n\nBody.\n',
  )

  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    `${JSON.stringify({
      sources: { skills: { scoped: ['repo/.agents/skills'] } },
      skills: { '*': 'enabled', loose: 'file:elsewhere/loose' },
    })}\n`,
  )

  const { skills } = resolveState({ configPath }).config
  const byName = new Map(skills.map((skill) => [skill.name, skill]))

  // The skill under the declared root is tagged with that root's path; the one
  // pinned outside every declared root is null.
  expect(byName.get('repo-pr')?.sourceRoot).toBe('repo/.agents/skills')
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
      ruleKey: 'base-skills/**',
    },
    {
      path: 'my-skills',
      provenance: 'user',
      exposure: 'global',
      isGlob: false,
      matched: [],
      ruleKey: 'my-skills/**',
    },
  ])
  expect(mcp).toEqual([
    {
      name: 'docs',
      type: 'remote',
      enabled: true,
      provenance: 'inherited',
      materializedHarnesses: [],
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

/** Writes a config extending `base.json` and returns the resolved group ambients. */
function ambientsWithBase(
  base: Record<string, unknown>,
  user: Record<string, unknown>,
): Record<string, 'enabled' | 'disabled'> {
  const configPath = tempConfig(
    JSON.stringify({ extends: './base.json', ...user }),
  )

  fs.writeFileSync(
    path.join(path.dirname(configPath), 'base.json'),
    JSON.stringify(base),
  )

  return resolveState({ configPath }).config.groupAmbients
}

test('a source root group falls back to the global default', () => {
  expect(
    ambientsWithBase(
      { skills: { '*': 'enabled', pr: 'disabled' } },
      { sources: { skills: { global: ['skills', '../shared/skills'] } } },
    ),
  ).toEqual({ '../shared/skills/**': 'enabled', 'skills/**': 'enabled' })
})

test('a source root group is disabled when no global default is set', () => {
  expect(
    ambientsWithBase({}, { sources: { skills: { global: ['skills'] } } }),
  ).toEqual({ 'skills/**': 'disabled' })
})

test("a group the base disables falls back to the base's rule, so the dashboard can re-enable it", () => {
  for (const baseKey of ['base/**', './base/**']) {
    for (const userSkills of [
      {},
      { 'base/**': 'disabled' },
      { './base/**': 'enabled' },
    ]) {
      expect(
        ambientsWithBase(
          {
            sources: { skills: { global: ['base'] } },
            skills: { '*': 'enabled', [baseKey]: 'disabled' },
          },
          { skills: userSkills },
        ),
      ).toEqual({ 'base/**': 'disabled' })
    }
  }
})

test('a user * hides the base group rule from the group ambient, as generate does', () => {
  expect(
    ambientsWithBase(
      {
        sources: { skills: { global: ['base'] } },
        skills: { 'base/**': 'disabled' },
      },
      { skills: { '*': 'enabled' } },
    ),
  ).toEqual({ 'base/**': 'enabled' })
})

test('a source root outside the project root gets a ../ group key', () => {
  const configPath = tempConfig(
    JSON.stringify({ sources: { skills: { global: ['../shared/skills'] } } }),
  )

  expect(
    resolveState({ configPath }).config.sources.skills.map(
      (source) => source.ruleKey,
    ),
  ).toEqual(['../shared/skills/**'])
})

test('projects the skills-plan staleness as a demoted regenerate issue on /state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  // A lock whose mtime is in the past, then a config written after it, so the
  // skills plan reports the external-staleness ("changed after") problem.
  fs.writeFileSync(
    path.join(dir, 'agentplan.lock.json'),
    `${JSON.stringify({ schemaVersion: 2, instructions: { sources: [] }, artifacts: [] })}\n`,
  )
  const past = new Date(Date.now() - 60_000)

  fs.utimesSync(path.join(dir, 'agentplan.lock.json'), past, past)
  fs.writeFileSync(configPath, '{ "skills": {} }\n')

  const state = resolveState({ configPath })

  // The engine demotes the raw CLI staleness problem into a one-click warning;
  // the UI never sees the "changed after" string or re-derives the severity.
  const demoted = state.issues.find(
    (issue) =>
      issue.message ===
      'Config was edited outside the dashboard. Regenerate to resync.',
  )

  expect(demoted).toEqual({
    id: 'skill-problem-0',
    section: 'skills',
    severity: 'warning',
    entity: 'Skills plan',
    message: 'Config was edited outside the dashboard. Regenerate to resync.',
    anchorKey: null,
    action: 'regenerate',
  })
  // No raw "changed after" CLI sentence reaches the projected list.
  expect(
    state.issues.some((issue) => issue.message.includes('changed after')),
  ).toBe(false)
})

test('a skill reads as materialized only when its runtime entry is on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  for (const name of ['kept', 'dropped', 'later']) {
    fs.mkdirSync(path.join(dir, 'skills-src', name), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'skills-src', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name}.\n---\n\nBody.\n`,
    )
  }
  fs.writeFileSync(
    configPath,
    `${JSON.stringify({
      sources: { instructions: [], skills: { global: ['skills-src'] } },
      skills: { kept: 'enabled', dropped: 'disabled' },
    })}\n`,
  )
  expect(generateWorkspace({ configPath }).ok).toBe(true)

  // Enabled after the last generate: the plan wants it, but nothing is on disk yet.
  fs.writeFileSync(
    configPath,
    `${JSON.stringify({
      sources: { instructions: [], skills: { global: ['skills-src'] } },
      skills: { kept: 'enabled', dropped: 'disabled', later: 'enabled' },
    })}\n`,
  )

  const byName = new Map(
    resolveState({ configPath }).config.skills.map((skill) => [
      skill.name,
      skill.materialization,
    ]),
  )

  expect(byName.get('kept')).toBe('copied')
  expect(byName.get('dropped')).toBeUndefined()
  expect(byName.get('later')).toBeUndefined()
})

test('a 1.x lock shows its refusal as an issue instead of a regenerate shortcut', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')
  const lockPath = path.join(dir, 'agentplan.lock.json')

  // A 1.x lock older than the config would otherwise read as external staleness.
  fs.writeFileSync(
    lockPath,
    `${JSON.stringify({ schemaVersion: 1, instructions: { sources: [] }, artifacts: [] })}\n`,
  )
  const past = new Date(Date.now() - 60_000)

  fs.utimesSync(lockPath, past, past)
  fs.writeFileSync(configPath, '{ "skills": {} }\n')

  const { issues } = resolveState({ configPath })

  expect(issues.some((issue) => issue.action === 'regenerate')).toBe(false)
  expect(issues).toContainEqual({
    id: 'lock-refusal',
    section: 'instructions',
    severity: 'error',
    entity: 'agentplan.lock.json',
    message: configEditLockRefusal(configPath),
    anchorKey: null,
  })
})

test('surfaces per-entry MCP drift on disk.mcp: an edited managed entry flags its server, intact siblings stay clear', () => {
  // Full production loop, no injected strategy: generate + apply write real
  // owned-entry files and per-entry lock proofs, then a user edit to ONE managed
  // entry's value must flag exactly that server. This is the same judgement
  // doctor makes (extract entry, canonical-hash, compare to the lock proof).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        harnesses: { opencode: 'enabled' },
        mcp: {
          docs: { command: 'node', args: ['docs.js'] },
          linear: { url: 'https://linear.example' },
        },
      },
      null,
      2,
    )}\n`,
  )

  const result = generate({
    configPath,
    detectedHarnesses: new Set<HarnessId>(['opencode']),
  })
  if (result.dryRun) throw new Error('expected a non-dry-run result')
  applyGenerateOutputs({ configPath, result, skillOutputs: null })

  // Pristine: the narrow disk shape is present (not null), empty, and carries
  // no raw engine internals on the wire.
  const pristine = resolveState({ configPath })

  expect(pristine.disk.mcp).toEqual({ driftedServers: [] })
  const wire = JSON.stringify(pristine)

  for (const internal of [
    'outputFamily',
    'preferenceSource',
    'omittedHarnesses',
    'desiredHarnesses',
    'staleManagedArtifacts',
    'divergedManagedArtifacts',
  ]) {
    expect(wire).not.toContain(internal)
  }
  expect(pristine.disk).not.toHaveProperty('harnesses')

  // The user edits the `docs` managed entry's value inside opencode.json: its
  // canonical hash no longer matches the lock proof, so `docs` is drifted while
  // the untouched `linear` entry stays clear.
  const opencodePath = path.join(dir, 'opencode.json')
  const doc = JSON.parse(fs.readFileSync(opencodePath, 'utf8')) as {
    mcp: { servers: Record<string, { command?: string[] }> }
  }

  doc.mcp.servers.docs.command = ['node', 'edited-by-hand.js']
  fs.writeFileSync(opencodePath, `${JSON.stringify(doc, null, 2)}\n`)

  expect(resolveState({ configPath }).disk.mcp).toEqual({
    driftedServers: ['docs'],
  })
})

test('a hand-edited settings key is not reported as MCP drift', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.mkdirSync(path.join(dir, 'base'))
  fs.writeFileSync(
    path.join(dir, 'base/opencode.keys.json'),
    `${JSON.stringify({ theme: 'dark' })}\n`,
  )
  fs.writeFileSync(
    configPath,
    `${JSON.stringify({
      sources: {
        instructions: [],
        settings: [
          {
            from: 'base/opencode.keys.json',
            to: 'opencode.json',
            keys: ['theme'],
          },
        ],
      },
      harnesses: { opencode: 'enabled' },
      mcp: { docs: { command: 'node', args: ['docs.js'] } },
    })}\n`,
  )

  expect(generateWorkspace({ configPath }).ok).toBe(true)

  const opencodePath = path.join(dir, 'opencode.json')
  const doc = JSON.parse(fs.readFileSync(opencodePath, 'utf8')) as Record<
    string,
    unknown
  >

  expect(doc.theme).toBe('dark')
  doc.theme = 'light'
  fs.writeFileSync(opencodePath, `${JSON.stringify(doc, null, 2)}\n`)

  expect(resolveState({ configPath }).disk.mcp).toEqual({
    driftedServers: [],
  })
})

test.each([
  ['no lock', null],
  [
    'a 1.x lock',
    { schemaVersion: 1, instructions: { sources: [] }, artifacts: [] },
  ],
])('lists every registered harness with %s', (_label, lock) => {
  const configPath = tempConfig('{}')

  if (lock) {
    fs.writeFileSync(
      path.join(path.dirname(configPath), 'agentplan.lock.json'),
      JSON.stringify(lock),
    )
  }
  const state = resolveState({ configPath })

  expect(state.config.harnesses.map((row) => row.harnessId)).toEqual(
    HARNESS_IDS,
  )
  expect(state.environment.harnesses.map((row) => row.id)).toEqual(HARNESS_IDS)
})

test('each harness carries the engine-resolved effectiveEnabled gate verdict', () => {
  // codex reads AGENTS.md natively (no bridge), and every harness appears in the
  // list even with an empty lock; explicitly enabling it exercises the gate.
  const configPath = tempConfig('{ "harnesses": { "codex": "enabled" } }')

  fs.writeFileSync(
    path.join(path.dirname(configPath), 'agentplan.lock.json'),
    `${JSON.stringify({ schemaVersion: 2, instructions: { sources: [] }, artifacts: [] })}\n`,
  )

  const codex = resolveState({ configPath }).config.harnesses.find(
    (harness) => harness.harnessId === 'codex',
  )

  // Explicitly enabled, so the gate resolves to enabled regardless of detection,
  // and the projected field says so (the UI reads this, never re-derives it).
  expect(codex?.state).toBe('enabled')
  expect(codex?.effectiveEnabled).toBe(true)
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

test('a user * drops the base skill preferences from the dashboard, as generate does', () => {
  const configPath = tempConfig(
    JSON.stringify({ extends: './base.json', skills: { '*': 'enabled' } }),
  )

  fs.writeFileSync(
    path.join(path.dirname(configPath), 'base.json'),
    JSON.stringify({ skills: { 'web/**': 'disabled' } }),
  )

  expect(resolveState({ configPath }).config.preferences).toEqual([
    { key: '*', state: 'enabled', provenance: 'user', kind: 'default' },
  ])
})

test('without a user * the dashboard shows base skill preferences as inherited', () => {
  const configPath = tempConfig(
    JSON.stringify({ extends: './base.json', skills: { pr: 'enabled' } }),
  )

  fs.writeFileSync(
    path.join(path.dirname(configPath), 'base.json'),
    JSON.stringify({ skills: { 'web/**': 'disabled' } }),
  )

  expect(resolveState({ configPath }).config.preferences).toEqual([
    { key: 'pr', state: 'enabled', provenance: 'user', kind: 'name' },
    {
      key: 'web/**',
      state: 'disabled',
      provenance: 'inherited',
      kind: 'path-glob',
    },
  ])
})
