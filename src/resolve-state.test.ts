import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'

import { applyGenerateOutputs } from './apply.ts'
import { generate } from './generate.ts'
import { groupAmbients, resolveState } from './resolve-state.ts'
import type { AgentId } from './agents/contract.ts'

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
  expect(state.environment.agents).toEqual([])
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
    '{\n  "targets": { "claudeCode": "enabled" },\n  "sources": {\n    "customAgents": ["agents"]\n  }\n}\n',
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
  const claude = agent.harnesses.find((row) => row.surfaceId === 'claudeCode')

  expect(claude).toBeDefined()
  expect(claude?.status).toBe('written')
  expect(claude?.label).toBe('Claude Code')
  expect(claude?.artifactPath).toBe('.claude/agents/reviewer.md')

  // An undetected, unenabled harness reports `disabled`, never a written file.
  const disabled = agent.harnesses.find((row) => row.status === 'disabled')

  expect(disabled?.artifactPath).toBeNull()
})

test('resolves the artifact path for an agent whose name contains a colon', () => {
  // A colon is a valid filename character on Linux, so an agent name may contain
  // one. The ledger id is custom-agent:<surfaceId>:<agentName>; naive splitting
  // on every colon would truncate the name and drop its artifact path.
  const configPath = tempConfig(
    '{\n  "targets": { "claudeCode": "enabled" },\n  "sources": {\n    "customAgents": ["agents"]\n  }\n}\n',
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
  const claude = agent?.harnesses.find((row) => row.surfaceId === 'claudeCode')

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

test('lists targeted instruction audience and keeps same-path sources distinct', () => {
  const configPath = tempConfig(`{
    "sources": {
      "instructions": [
        "shared.md",
        { "from": "shared.md", "targets": ["claudeCode"] }
      ]
    },
    "targets": { "claudeCode": "enabled" }
  }`)
  const root = path.dirname(configPath)
  fs.writeFileSync(path.join(root, 'shared.md'), '# Shared')

  applyGenerateOutputs({
    configPath,
    result: generate({ configPath, detectedTargets: new Set<AgentId>() }),
    skillOutputs: null,
  })

  const instructions = resolveState({ configPath }).config.sources.instructions

  expect(instructions).toHaveLength(2)
  expect(instructions[0]).toMatchObject({
    path: 'shared.md',
    provenance: 'user',
  })
  expect(instructions[0]?.targets).toBeUndefined()
  expect(instructions[1]).toMatchObject({
    path: 'shared.md',
    targets: ['claudeCode'],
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
        { "from": "startup.md", "targets": ["claudeCode"] },
        { "exclude": "startup.md", "targets": ["claudeCode"] }
      ]
    },
    "targets": { "claudeCode": "enabled" }
  }`)
  const root = path.dirname(configPath)
  fs.writeFileSync(path.join(root, 'shared.md'), '# Shared')
  fs.writeFileSync(path.join(root, 'startup.md'), '# Startup')

  applyGenerateOutputs({
    configPath,
    result: generate({ configPath, detectedTargets: new Set<AgentId>() }),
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

  // Real on-disk scoped sources: the skills plan is recomputed from them, and
  // each entry's `matchedBy` carries the winning preference key that
  // resolve-state classifies (no UI re-parsing).
  for (const skillName of ['coding', 'pr']) {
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
      // `frontend:*` is a group default; `*:pr` is a more-specific cross-cutting
      // rule, so `pr` resolves disabled and `matchedBy: manifest:*:pr`.
      skills: { 'frontend:*': 'enabled', '*:pr': 'disabled' },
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
  // pinned outside every declared root is null. Namespace is carried through.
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

test('projects the skills-plan staleness as a demoted regenerate issue on /state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-state-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  // A lock whose mtime is in the past, then a config written after it, so the
  // skills plan reports the external-staleness ("changed after") problem.
  fs.writeFileSync(
    path.join(dir, 'agentplan.lock.json'),
    `${JSON.stringify({ schemaVersion: 1, skills: [] })}\n`,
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
        targets: { opencode: 'enabled' },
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
    detectedTargets: new Set<AgentId>(['opencode']),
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
    'omittedTargets',
    'desiredTargets',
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
    mcp: Record<string, { command?: string[] }>
  }

  doc.mcp.docs.command = ['node', 'edited-by-hand.js']
  fs.writeFileSync(opencodePath, `${JSON.stringify(doc, null, 2)}\n`)

  expect(resolveState({ configPath }).disk.mcp).toEqual({
    driftedServers: ['docs'],
  })
})

test('each target carries the engine-resolved effectiveEnabled gate verdict', () => {
  // codex is a universal agent (no bridge), so it always appears in the target
  // list even with an empty lock; explicitly enabling it exercises the gate.
  const configPath = tempConfig('{ "targets": { "codex": "enabled" } }')

  fs.writeFileSync(
    path.join(path.dirname(configPath), 'agentplan.lock.json'),
    `${JSON.stringify({ schemaVersion: 1, skills: [] })}\n`,
  )

  const codex = resolveState({ configPath }).config.targets.find(
    (target) => target.agentId === 'codex',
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
