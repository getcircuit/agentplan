// The UI path must enforce the SAME custom-agent safety model the CLI does: a
// custom-agent error aborts generate and applies NOTHING. generateWorkspace is
// the side-effecting core the dashboard "Generate" button calls.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

import {
  collectChanges,
  computeResolvedSkillsWorkspace,
  generateSkillsWorkspace,
  generateWorkspace,
} from './generate-workspace.ts'
import type { ApplyResult } from './apply.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function readJsonFile(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    expect.fail(`Expected valid JSON at ${filePath}`)
  }
}

function tempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-gen-'))

  tempDirs.push(dir)
  // A fake home so detection never sees the developer's real machine; the
  // explicit `targets` gate drives which harnesses are enabled below.
  fs.mkdirSync(path.join(dir, '.fake-home'), { recursive: true })

  return dir
}

function writeConfig(
  workspaceRoot: string,
  targets: Record<string, 'enabled' | 'disabled'>,
): string {
  const configPath = path.join(workspaceRoot, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: {
        instructions: [],
        customAgents: ['.agents/agents'],
      },
      targets,
      skills: {},
    }),
  )

  return configPath
}

function writeAgent(
  workspaceRoot: string,
  name: string,
  frontmatter: string,
): void {
  const full = path.join(workspaceRoot, '.agents/agents', `${name}.md`)

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, `---\n${frontmatter}\n---\nBody for ${name}.\n`)
}

function writeSkill(workspaceRoot: string, relativeDir: string, name: string) {
  const skillFile = path.join(workspaceRoot, relativeDir, 'SKILL.md')

  fs.mkdirSync(path.dirname(skillFile), { recursive: true })
  fs.writeFileSync(
    skillFile,
    `---\nname: ${name}\ndescription: ${name} test skill.\n---\nBody.\n`,
  )
}

test('a missing config flows through the single snapshot and creates the default config', () => {
  // .37: generateWorkspace reads the user config once and threads it. A MISSING
  // agentplan.jsonc must flow as the {exists:false} snapshot into generate and
  // still trigger default-config creation, not error or skip it.
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  expect(fs.existsSync(configPath)).toBe(false)

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(true)
  // The default config was written by the configCreated path.
  expect(fs.existsSync(configPath)).toBe(true)
  expect(fs.readFileSync(configPath, 'utf8')).toContain('"instructions"')
})

test('the UI generate path surfaces a custom-agent error and applies nothing', () => {
  const root = tempWorkspace()
  const configPath = writeConfig(root, { claudeCode: 'enabled' })

  writeAgent(root, 'scout', 'name: scout\ndescription: recon\nbogusField: x')

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error).toContain('custom-agent generation failed')
  // No artifact and no lock landed: the error aborted before apply.
  expect(fs.existsSync(path.join(root, '.claude/agents/scout.md'))).toBe(false)
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
})

test('the UI generate path applies a clean custom agent', () => {
  const root = tempWorkspace()
  const configPath = writeConfig(root, { claudeCode: 'enabled' })

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(true)
  expect(fs.existsSync(path.join(root, '.claude/agents/scout.md'))).toBe(true)
})

test('the skills fast path reports a skills error instead of throwing', () => {
  // generateSkillsWorkspace runs the skills-only generator, which throws its own
  // UserFacingError (distinct class from the config one). A file preference on a
  // selector key is rejected there. The fast path must catch BOTH error classes
  // and return { ok: false }; if it only catches the config class, this skills
  // error escapes as an unhandled throw and config-edit 500s after writing.
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({ skills: { 'a:b': 'file:somewhere' } }),
  )

  const result = generateSkillsWorkspace({ configPath })

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error).toContain('a:b')
})

test('the UI generate path surfaces a capability-skip warning as a notice', () => {
  // codex cannot express the `readonly` restriction, so a readonly agent is
  // dropped for codex with a `custom-agent-capability-dropped` WARNING (no
  // error, nothing materializes). The CLI prints this; the UI generate path must
  // carry it out as a notice so the dashboard is not blind to a silently dropped
  // agent. Before the fix, buildCustomAgentsOutputs only surfaced ERROR-severity
  // diagnostics, so this warning was invisible in the UI.
  const root = tempWorkspace()
  const configPath = writeConfig(root, { codex: 'enabled' })

  writeAgent(root, 'scout', 'name: scout\ndescription: recon\nreadonly: true')

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  // The notice reaches the success result, so the regenerate warnings channel can
  // relay it to the dashboard.
  expect(result.notices.some((notice) => notice.includes('scout'))).toBe(true)
  expect(result.notices.some((notice) => notice.includes('readonly'))).toBe(
    true,
  )
  // The skip means nothing was written for codex: the behavior is unchanged, only
  // the surfacing differs.
  expect(fs.existsSync(path.join(root, '.codex/agents/scout.toml'))).toBe(false)
})

test('the lock never claims a skill artifact the run did not materialize', () => {
  // The lock records the skills runtime ledger, so the skills runtime must be
  // materialized BEFORE the lock is written. This asserts the invariant the
  // ordering protects: every `skill:` entry in the written lock points at an
  // artifact that exists on disk. If the lock were written before the skills
  // apply, a skill ledger entry could reference a runtime path that was never
  // created.
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: { instructions: [], skills: { global: ['skills'] } },
      targets: { claudeCode: 'enabled' },
      skills: { '*': 'enabled' },
    }),
  )
  writeSkill(root, 'skills/sample-skill', 'sample-skill')

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(true)
  const lock = readJsonFile(path.join(root, 'agentplan.lock.json'))
  const hasArtifacts =
    typeof lock === 'object' && lock !== null && 'artifacts' in lock

  expect(hasArtifacts).toBe(true)
  if (!hasArtifacts) return

  const { artifacts } = lock

  expect(Array.isArray(artifacts)).toBe(true)
  if (!Array.isArray(artifacts)) return

  const skillEntries = artifacts.filter(
    (entry): entry is { id: string; path: string } =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as { id?: unknown }).id === 'string' &&
      (entry as { id: string }).id.startsWith('skill:') &&
      typeof (entry as { path?: unknown }).path === 'string',
  )

  // The sample skill produced at least one ledger entry, and each one resolves
  // to an artifact on disk (lstatSync sees symlinks; existsSync would follow a
  // dangling link and report false).
  expect(skillEntries.length).toBeGreaterThan(0)
  for (const entry of skillEntries) {
    const onDisk = path.join(root, entry.path)

    expect(fs.lstatSync(onDisk).isSymbolicLink() || fs.existsSync(onDisk)).toBe(
      true,
    )
  }
})

test('generateSkillsWorkspace returns ok:false for a malformed config instead of throwing', () => {
  // sources.customAgents as a string triggers the shape validator inside
  // buildSurfaceInputs, which throws UserFacingError. The skills-only fast path
  // must catch that and return { ok: false }, not propagate the throw.
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: { customAgents: '.agents/agents' },
    }),
  )

  const result = generateSkillsWorkspace({ configPath })

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.error).toMatch(/sources\.customAgents.*must be an array/i)
})

test('if the skills runtime apply throws, the lock is not written', () => {
  // Fault-injection test that proves the ordering invariant in apply.ts: the
  // skills runtime MUST apply before the lock is written. If the ordering were
  // reversed (lock written first), the lock would claim skill artifacts that
  // the failed skills apply never created.
  //
  // Injection mechanism: place a regular FILE at <root>/.agents so that
  // materializeArtifacts' ensureDirs pass calls mkdirSync('.agents/skills',
  // { recursive: true }) through a non-directory, throwing ENOTDIR. The skills
  // runtime is the sole consumer of .agents/skills; nothing earlier in
  // applyGenerateOutputs touches .agents.
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: { instructions: [], skills: { global: ['skills'] } },
      targets: { claudeCode: 'enabled' },
      skills: { '*': 'enabled' },
    }),
  )
  writeSkill(root, 'skills/sample-skill', 'sample-skill')

  // Block the skills runtime root so mkdirSync('.agents/skills') throws ENOTDIR.
  fs.writeFileSync(path.join(root, '.agents'), 'blocker')

  // generateWorkspace does not catch arbitrary fs errors; the ENOTDIR propagates
  // as a throw from applyGenerateOutputs through generateWorkspace.
  expect(() => generateWorkspace({ configPath })).toThrow()

  // Core assertion: the lock must NOT exist. If the ordering were wrong (lock
  // written before the skills runtime apply), this would find the lock and fail.
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
})

test('generate writes the managed .gitignore block covering its outputs', () => {
  // The end-to-end exposure case: a custom-agent file under an un-ignored tree
  // (.github/agents) must end up in the managed block so it is never silently
  // committed. claudeCode + a custom agent gives us CLAUDE.md and .claude/agents.
  const root = tempWorkspace()
  const configPath = writeConfig(root, { claudeCode: 'enabled' })

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(true)

  const block = fs.readFileSync(path.join(root, '.gitignore'), 'utf8')

  expect(block).toContain('# BEGIN agentplan')
  // The always-written trio and a root bridge are all ignored, ROOT-ANCHORED
  // with a leading slash so they match only at the repo root, never at depth.
  expect(block).toContain('/AGENTS.md')
  expect(block).toContain('/agentplan.lock.json')
  expect(block).toContain('/agentplan.schema.json')
  expect(block).toContain('/CLAUDE.md')
  // The custom-agent dir collapsed to a directory line, not a per-file leaf.
  expect(block).toContain('/.claude/agents/')
  expect(block).not.toContain('.claude/agents/scout.md')

  // A second generate keeps the block byte-stable (the writeIfChanged no-op).
  const first = fs.readFileSync(path.join(root, '.gitignore'), 'utf8')
  const second = generateWorkspace({ configPath })

  expect(second.ok).toBe(true)
  expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe(first)
})

test('the managed block uses rootDir-relative paths regardless of process.cwd()', () => {
  // Regression: the always-written trio (AGENTS.md, lock, schema) must be made
  // root-relative against rootDir, not against process.cwd(). If a bare
  // 'AGENTS.md' is fed to path.relative, Node resolves it against cwd, and a cwd
  // that sits elsewhere (e.g. a nested dir) produces a wrong prefixed line like
  // `../root/AGENTS.md`. Running with cwd pointed at a sibling dir proves the
  // path is measured from rootDir.
  const root = tempWorkspace()
  const configPath = writeConfig(root, { claudeCode: 'enabled' })

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')

  const elsewhere = tempWorkspace()
  const originalCwd = process.cwd()

  try {
    process.chdir(elsewhere)
    const result = generateWorkspace({ configPath })

    expect(result.ok).toBe(true)
  } finally {
    process.chdir(originalCwd)
  }

  const block = fs.readFileSync(path.join(root, '.gitignore'), 'utf8')

  // The line is the root-anchored root-relative name, with no cwd-derived prefix.
  expect(block).toContain('\n/AGENTS.md\n')
  expect(block).not.toMatch(/\.\.[/\\].*AGENTS\.md/)
  expect(block).toContain('\n/agentplan.lock.json\n')
})

test('generate surfaces a warning and leaves a malformed .gitignore untouched', () => {
  // The data-loss guard at the generate boundary: a .gitignore with a stray
  // duplicate BEGIN above the real block (the routine outcome of a merge that
  // added the block twice) must NOT be rewritten. Generate leaves every byte in
  // place, the at-risk user line survives, and a warning tells the user to fix
  // the markers by hand. The run still succeeds (a gitignore anomaly is a
  // warning, not a hard error that breaks generate).
  const root = tempWorkspace()
  const configPath = writeConfig(root, { claudeCode: 'enabled' })

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')

  const gitignorePath = path.join(root, '.gitignore')
  const userSecret = 'secrets.env'
  const malformed = [
    'node_modules/',
    '# BEGIN agentplan (managed - do not edit)', // stray, unpaired
    userSecret, // the line a buggy strip would eat
    '# BEGIN agentplan (managed - do not edit)', // real block start
    '/AGENTS.md',
    '# END agentplan',
    '*.log',
    '',
  ].join('\n')

  fs.writeFileSync(gitignorePath, malformed)

  const result = generateWorkspace({ configPath })

  // The run succeeds and the file is byte-for-byte untouched.
  expect(result.ok).toBe(true)
  expect(fs.readFileSync(gitignorePath, 'utf8')).toBe(malformed)
  expect(fs.readFileSync(gitignorePath, 'utf8')).toContain(userSecret)

  // The malformed-block warning reached the report's diagnostics channel.
  if (!result.ok) return
  const malformedWarning = result.report.diagnostics.find(
    (d) => d.code === 'gitignore-block-malformed',
  )

  expect(malformedWarning).toBeDefined()
  expect(malformedWarning?.severity).toBe('warning')
})

test('gitignore:false strips an existing managed block and writes none', () => {
  const root = tempWorkspace()
  const configPath = writeConfig(root, { claudeCode: 'enabled' })

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')

  // First run with the default (on) writes the block.
  expect(generateWorkspace({ configPath }).ok).toBe(true)
  const gitignorePath = path.join(root, '.gitignore')

  // Add a user line so we can prove it survives the strip.
  fs.writeFileSync(
    gitignorePath,
    `node_modules/\n\n${fs.readFileSync(gitignorePath, 'utf8')}`,
  )
  expect(fs.readFileSync(gitignorePath, 'utf8')).toContain('# BEGIN agentplan')

  // Flip the flag off and regenerate: the block is stripped, user line kept.
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: {
        instructions: [],
        customAgents: ['.agents/agents'],
      },
      targets: { claudeCode: 'enabled' },
      skills: {},
      gitignore: false,
    }),
  )

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(true)

  const after = fs.readFileSync(gitignorePath, 'utf8')

  expect(after).not.toContain('# BEGIN agentplan')
  expect(after).not.toContain('CLAUDE.md')
  expect(after).toContain('node_modules/')
})

test('the read recompute exposes skills and schema from a single consistent resolve', () => {
  // computeResolvedSkillsWorkspace backs both the inventory (skills) and the
  // schema fragment (skillsProperty) from ONE resolveSkills pass. Two separate
  // passes could disagree; this asserts they cannot, by proving every resolved
  // skill has a matching autocomplete key in the schema (the schema is derived
  // from the same resolved entry set the inventory is).
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: { instructions: [], skills: { global: ['skills'] } },
      targets: { claudeCode: 'enabled' },
      skills: { '*': 'enabled' },
    }),
  )
  writeSkill(root, 'skills/alpha-skill', 'alpha-skill')
  writeSkill(root, 'skills/beta-skill', 'beta-skill')

  const computed = computeResolvedSkillsWorkspace({ configPath })

  expect(computed.kind).toBe('computed')
  if (computed.kind !== 'computed') return

  // Both facts are present.
  expect(computed.skills.length).toBe(2)
  expect(computed.skillsProperty.properties).toBeDefined()

  const schemaKeys = new Set(
    Object.keys(computed.skillsProperty.properties as Record<string, unknown>),
  )

  // Every resolved skill's public name is an autocomplete key in the schema, so
  // the two outputs share one resolved entry set — a single resolve backs both.
  for (const skill of computed.skills) {
    expect(schemaKeys.has(skill.name)).toBe(true)
  }
})

test('the change summary reports a co-hosted file as written ONCE while both entries stay in detail', () => {
  // A co-hosted file carries TWO applied owned-entry outcomes for ONE physical
  // file (an MCP op and a settings op), each with its own per-entry detail. The
  // single grouped write must surface as ONE "written" summary row, not two,
  // while the per-entry detail on the outcomes stays intact for the report.
  const applied: ApplyResult = {
    mcpOutcomes: [],
    harnessOutcomes: [],
    skillOutcomes: [],
    customAgentOutcomes: [],
    nativeFileOutcomes: [],
    ownedEntryOutcomes: [
      {
        surfaceId: 'mcp',
        rootRelativePath: 'opencode.json',
        fileResult: 'applied',
        entries: [{ name: 'linear', result: 'applied', removed: false }],
      },
      {
        surfaceId: 'settings',
        rootRelativePath: 'opencode.json',
        fileResult: 'applied',
        entries: [{ name: 'model', result: 'applied', removed: false }],
      },
    ],
    agentsOutcome: null,
    gitignoreDiagnostic: null,
    settingsDeclinedDiagnostics: [],
    settingsArrayMergeDeclined: [],
    settingsArrayMergeDatetimeDeclined: [],
  }

  const changes = collectChanges(applied)

  // The file appears exactly once in the flat written summary.
  const writtenRows = changes.filter(
    (change) => change.path === 'opencode.json' && change.verb === 'written',
  )
  expect(writtenRows).toHaveLength(1)

  // The per-entry detail from BOTH surfaces is untouched by the summary dedupe.
  const detailEntries = applied.ownedEntryOutcomes.flatMap((outcome) =>
    outcome.entries.map((entry) => entry.name),
  )
  expect(detailEntries).toEqual(['linear', 'model'])
})
