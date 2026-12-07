// The UI path must enforce the SAME custom-agent safety model the CLI does: a
// custom-agent error aborts generate and applies NOTHING. generateWorkspace is
// the side-effecting core the dashboard "Generate" button calls.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'

import {
  collectChanges,
  generateSkillsWorkspace,
  generateWorkspace,
} from './generate-workspace.ts'
import { computeResolvedSkillsWorkspace } from './skills/resolved-skills.ts'
import { buildGenerateReport } from './cli/format/generate-report.ts'
import type { ApplyResult } from './apply.ts'

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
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
  // explicit `harnesses` gate drives which harnesses are enabled below.
  fs.mkdirSync(path.join(dir, '.fake-home'), { recursive: true })

  return dir
}

function writeConfig(
  workspaceRoot: string,
  harnesses: Record<string, 'enabled' | 'disabled'>,
): string {
  const configPath = path.join(workspaceRoot, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: {
        instructions: [],
        customAgents: ['.agents/agents'],
      },
      harnesses,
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
  const configPath = writeConfig(root, { 'claude-code': 'enabled' })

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
  const configPath = writeConfig(root, { 'claude-code': 'enabled' })

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(true)
  expect(fs.existsSync(path.join(root, '.claude/agents/scout.md'))).toBe(true)
})

test('the lock never claims a custom-agent file the run did not write', () => {
  const root = tempWorkspace()
  const configPath = writeConfig(root, { 'claude-code': 'enabled' })
  const lockPath = path.join(root, 'agentplan.lock.json')
  const agentPath = path.join(root, '.claude/agents/scout.md')

  writeAgent(root, 'scout', 'name: scout\ndescription: recon')
  expect(generateWorkspace({ configPath }).ok).toBe(true)

  const claimOf = () =>
    (
      readJsonFile(lockPath) as {
        artifacts: Array<{ id: string; contentHash?: string }>
      }
    ).artifacts.find((entry) => entry.id === 'custom-agent:claude-code:scout')
  const writtenClaim = claimOf()

  expect(writtenClaim).toBeDefined()

  // An edited owned file keeps the claim it had, so it stays reported as drifted.
  fs.writeFileSync(agentPath, 'edited by hand\n')
  expect(generateWorkspace({ configPath }).ok).toBe(true)
  expect(claimOf()).toEqual(writtenClaim)

  // A file the lock does not claim stays unclaimed, even when it equals the output.
  fs.rmSync(agentPath)
  expect(generateWorkspace({ configPath }).ok).toBe(true)
  const output = fs.readFileSync(agentPath, 'utf8')
  const lock = readJsonFile(lockPath) as { artifacts: Array<{ id: string }> }

  fs.writeFileSync(
    lockPath,
    JSON.stringify({
      ...lock,
      artifacts: lock.artifacts.filter(
        (entry) => entry.id !== 'custom-agent:claude-code:scout',
      ),
    }),
  )
  expect(generateWorkspace({ configPath }).ok).toBe(true)
  expect(fs.readFileSync(agentPath, 'utf8')).toBe(output)
  expect(claimOf()).toBeUndefined()
})

test('the skills fast path reports a skills error instead of throwing', () => {
  // generateSkillsWorkspace runs the skills-only generator, which rejects a file
  // preference on a selector key with a UserFacingError. The fast path must
  // return { ok: false }; an unhandled throw makes config-edit 500 after
  // writing.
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

test('the UI generate path skips a readonly Codex agent with a warning', () => {
  // Codex custom-agent sandbox_mode is only a default and parent live
  // permissions can override it. The workspace path must preserve the portable
  // restriction by withholding the Codex file and explaining why.
  const root = tempWorkspace()
  const configPath = writeConfig(root, {
    opencode: 'disabled',
    'claude-code': 'disabled',
    codex: 'enabled',
    cursor: 'disabled',
    junie: 'disabled',
    gemini: 'disabled',
    copilot: 'disabled',
    pi: 'disabled',
  })

  writeAgent(root, 'scout', 'name: scout\ndescription: recon\nreadonly: true')

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.notices.some((notice) => notice.includes('readonly'))).toBe(
    true,
  )
  const codexAgentPath = path.join(root, '.codex/agents/scout.toml')

  expect(fs.existsSync(codexAgentPath)).toBe(false)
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
      harnesses: { 'claude-code': 'enabled' },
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

test('a dry run lists the skill package a real generate then writes', () => {
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: { instructions: [], skills: { global: ['skills'] } },
      harnesses: { 'claude-code': 'enabled' },
      skills: { '*': 'enabled' },
    }),
  )
  writeSkill(root, 'skills/sample-skill', 'sample-skill')
  const packageDir = path.join(root, '.agents/skills/sample-skill')

  const planned = generateWorkspace({ configPath, dryRun: true })

  expect(planned.ok).toBe(true)
  if (!planned.ok) return
  const skillRows = buildGenerateReport(
    configPath,
    planned.report,
  ).skillArtifacts

  expect(skillRows).toContainEqual({
    state: 'written',
    artifactPath: '.agents/skills/sample-skill',
  })
  expect(fs.existsSync(packageDir)).toBe(false)

  expect(generateWorkspace({ configPath }).ok).toBe(true)
  expect(fs.existsSync(path.join(packageDir, 'SKILL.md'))).toBe(true)
})

test('a dry run lists the skill package a real generate then removes', () => {
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')
  const writeSkillsConfig = (preference: 'enabled' | 'disabled') =>
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        sources: { instructions: [], skills: { global: ['skills'] } },
        harnesses: { 'claude-code': 'enabled' },
        skills: { '*': preference },
      }),
    )

  writeSkill(root, 'skills/sample-skill', 'sample-skill')
  writeSkillsConfig('enabled')
  expect(generateWorkspace({ configPath }).ok).toBe(true)
  const packageDir = path.join(root, '.agents/skills/sample-skill')

  writeSkillsConfig('disabled')
  const planned = generateWorkspace({ configPath, dryRun: true })

  expect(planned.ok).toBe(true)
  if (!planned.ok) return
  expect(
    buildGenerateReport(configPath, planned.report).skillArtifacts,
  ).toContainEqual({
    state: 'removed',
    artifactPath: '.agents/skills/sample-skill',
  })
  expect(fs.existsSync(packageDir)).toBe(true)

  expect(generateWorkspace({ configPath }).ok).toBe(true)
  expect(fs.existsSync(packageDir)).toBe(false)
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

test.each([null, false, 0, '', 42])(
  'generate rejects a skills value of %j instead of reading it as no preferences',
  (skills) => {
    const root = tempWorkspace()
    const configPath = path.join(root, 'agentplan.jsonc')

    fs.writeFileSync(
      configPath,
      JSON.stringify({ harnesses: { 'claude-code': 'enabled' }, skills }),
    )

    const result = generateWorkspace({ configPath })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain(
      'agentplan config "skills" must be an object',
    )
    expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
  },
)

test('generate rejects an extends base whose skills value is null', () => {
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    path.join(root, 'base.json'),
    JSON.stringify({ skills: null }),
  )
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      extends: './base.json',
      harnesses: { 'claude-code': 'enabled' },
      skills: {},
    }),
  )

  const result = generateWorkspace({ configPath })

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: 'config-shape-skills',
      source: './base.json',
    }),
  )
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
})

test('if the skills runtime apply throws, the lock is not written', () => {
  // Fault-injection test that proves the ordering invariant in apply.ts: the
  // skills runtime MUST apply before the lock is written. If the ordering were
  // reversed (lock written first), the lock would claim skill artifacts that
  // the failed skills apply never created.
  //
  // Injection mechanism: a disk error from mkdir of `.agents/skills`, the
  // skills runtime root. Nothing earlier in applyGenerateOutputs creates it.
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: { instructions: [], skills: { global: ['skills'] } },
      harnesses: { 'claude-code': 'enabled' },
      skills: { '*': 'enabled' },
    }),
  )
  writeSkill(root, 'skills/sample-skill', 'sample-skill')

  const skillsRoot = path.join(root, '.agents', 'skills')
  const realMkdirSync = fs.mkdirSync
  vi.spyOn(fs, 'mkdirSync').mockImplementation((dirPath, options) => {
    if (path.resolve(String(dirPath)) === skillsRoot) {
      throw Object.assign(new Error('ENOSPC: no space left on device'), {
        code: 'ENOSPC',
      })
    }
    return realMkdirSync(dirPath, options)
  })

  // generateWorkspace does not catch arbitrary fs errors; the injected error
  // propagates from applyGenerateOutputs through generateWorkspace.
  expect(() => generateWorkspace({ configPath })).toThrow(/ENOSPC/)

  // Core assertion: the lock must NOT exist. If the ordering were wrong (lock
  // written before the skills runtime apply), this would find the lock and fail.
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
})

test('a regular file where the skills runtime folder belongs is kept and generate finishes', () => {
  const root = tempWorkspace()
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: { instructions: [], skills: { global: ['skills'] } },
      harnesses: { 'claude-code': 'enabled' },
      skills: { '*': 'enabled' },
    }),
  )
  writeSkill(root, 'skills/sample-skill', 'sample-skill')
  fs.writeFileSync(path.join(root, '.agents'), 'blocker')

  expect(() => generateWorkspace({ configPath })).not.toThrow()
  expect(fs.readFileSync(path.join(root, '.agents'), 'utf8')).toBe('blocker')
})

test('generate leaves an existing .gitignore byte-for-byte untouched', () => {
  const root = tempWorkspace()
  const configPath = writeConfig(root, { 'claude-code': 'enabled' })
  writeAgent(root, 'scout', 'name: scout\ndescription: recon')
  const gitignorePath = path.join(root, '.gitignore')
  const legacyBlock =
    '# BEGIN agentplan (managed - do not edit)\n/AGENTS.md\n# END agentplan\n'
  fs.writeFileSync(gitignorePath, legacyBlock)

  expect(generateWorkspace({ configPath }).ok).toBe(true)
  expect(fs.readFileSync(gitignorePath, 'utf8')).toBe(legacyBlock)
  expect(fs.existsSync(path.join(root, 'AGENTS.md'))).toBe(true)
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
      harnesses: { 'claude-code': 'enabled' },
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
    harnessFileOutcomes: [],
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
    settingsArrayMergeDeclined: [],
    diagnostics: [],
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
