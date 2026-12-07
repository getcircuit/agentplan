import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'

import { applySkillOutputs } from './apply.ts'
import { cleanWorkspace } from './clean.ts'
import {
  generateSkillsWorkspace,
  generateWorkspace,
} from './generate-workspace.ts'
import { computeResolvedSkillsWorkspace } from './skills/resolved-skills.ts'
import * as sourceGuard from './guard-materializable-sources.ts'
import * as customAgents from './custom-agents/generate.ts'
import * as harnessFiles from './harness-files-outputs.ts'
import * as settings from './settings/settings-outputs.ts'
import { generateSkills } from './skills/generate-skills.ts'
import { isRecord } from './validation.ts'
import { emptyLayer } from './declared-config.ts'

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-skill-safety-'))

  tempDirs.push(root)
  fs.mkdirSync(path.join(root, 'skills/demo'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'skills/demo/SKILL.md'),
    '---\nname: demo\ndescription: A test skill.\n---\nSkill body.\n',
  )
  const configPath = path.join(root, 'agentplan.jsonc')
  const config = {
    sources: { instructions: [], skills: { global: ['skills'] } },
    skills: { '*': 'enabled' },
    harnesses: {
      'claude-code': 'disabled',
      codex: 'disabled',
      cursor: 'disabled',
      junie: 'disabled',
      gemini: 'disabled',
      copilot: 'disabled',
      opencode: 'disabled',
      pi: 'disabled',
    },
  }

  fs.writeFileSync(configPath, JSON.stringify(config))

  return {
    root,
    configPath,
    config,
    runtimePath: path.join(root, '.agents/skills/demo'),
    lockPath: path.join(root, 'agentplan.lock.json'),
    schemaPath: path.join(root, 'agentplan.schema.json'),
  }
}

function readObject(filePath: string): Record<string, unknown> {
  const value: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))

  if (!isRecord(value)) throw new Error(`Expected an object at ${filePath}`)
  return value
}

/** Captures user-visible bytes and symlink destinations for preservation checks. */
function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {}

  function visit(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name)
      const relative = path.relative(root, absolute)

      if (entry.isDirectory()) {
        visit(absolute)
      } else if (entry.isSymbolicLink()) {
        result[relative] = `link:${fs.readlinkSync(absolute)}`
      } else {
        result[relative] = fs.readFileSync(absolute, 'utf8')
      }
    }
  }

  visit(root)

  return result
}

test.each(['disable', 'clean'])(
  'fresh skills generation records ownership for later %s',
  (action) => {
    const fixture = workspace()

    expect(generateSkillsWorkspace(fixture).ok).toBe(true)
    expect(fs.existsSync(fixture.runtimePath)).toBe(true)
    expect(readObject(fixture.lockPath)).toMatchObject({ schemaVersion: 2 })
    expect(readObject(fixture.schemaPath)).toHaveProperty('properties.skills')
    expect(fs.existsSync(path.join(fixture.root, 'AGENTS.md'))).toBe(false)

    if (action === 'disable') {
      fs.writeFileSync(
        fixture.configPath,
        JSON.stringify({
          ...fixture.config,
          skills: { '*': 'disabled' },
        }),
      )
      expect(generateSkillsWorkspace(fixture).ok).toBe(true)
    } else {
      cleanWorkspace(fixture)
    }

    expect(fs.existsSync(fixture.runtimePath)).toBe(false)
    expect(fs.existsSync(path.join(fixture.root, 'skills/demo/SKILL.md'))).toBe(
      true,
    )
  },
)

test('skills-only updates preserve unrelated ownership records and metadata', () => {
  const fixture = workspace()

  expect(generateWorkspace(fixture).ok).toBe(true)
  const initial = readObject(fixture.lockPath)
  const artifacts = Array.isArray(initial.artifacts) ? initial.artifacts : []
  const unrelated = {
    id: 'future:example',
    kind: 'future-kind',
    proof: { keep: true },
  }

  const lock = {
    ...initial,
    metadata: { keep: true },
    artifacts: [...artifacts, unrelated],
  }

  fs.writeFileSync(fixture.lockPath, JSON.stringify(lock))
  const instructions = fs.readFileSync(
    path.join(fixture.root, 'AGENTS.md'),
    'utf8',
  )

  fs.writeFileSync(
    fixture.configPath,
    JSON.stringify({
      ...fixture.config,
      skills: { '*': 'disabled' },
    }),
  )

  expect(generateSkillsWorkspace(fixture).ok).toBe(true)
  expect(readObject(fixture.lockPath)).toEqual({
    ...lock,
    artifacts: lock.artifacts.filter(
      (entry) =>
        !isRecord(entry) ||
        typeof entry.id !== 'string' ||
        !entry.id.startsWith('skill:'),
    ),
  })
  expect(fs.readFileSync(path.join(fixture.root, 'AGENTS.md'), 'utf8')).toBe(
    instructions,
  )
})

test('an unreadable lock prevents every skills write', () => {
  const fixture = workspace()

  fs.writeFileSync(fixture.lockPath, '{')
  const before = snapshot(fixture.root)

  expect(generateSkillsWorkspace(fixture).ok).toBe(false)
  expect(snapshot(fixture.root)).toEqual(before)
})

test.each([
  ['{}', 'Restore it from version control. Deleting it instead'],
  [
    '{"schemaVersion":99,"instructions":{"sources":[]},"artifacts":[{"id":"harness-file:notes","path":"notes.md","kind":"harness-file","contentHash":"abc"}]}',
    "schemaVersion 99 from a newer agentplan (this version writes 2). Upgrade agentplan with 'agentplan update'",
  ],
])(
  'a lock that is unreadable or from a newer version stops skills generate and keeps every record: %s',
  (lockBytes, guidance) => {
    const fixture = workspace()

    fs.writeFileSync(fixture.lockPath, lockBytes)
    const before = snapshot(fixture.root)

    const result = generateSkillsWorkspace(fixture)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain(guidance)
    expect(snapshot(fixture.root)).toEqual(before)
  },
)

test('a lock from agentplan 1.x stops skills generate, names the version and keeps every record', () => {
  const fixture = workspace()

  fs.writeFileSync(
    fixture.lockPath,
    '{"schemaVersion":1,"instructions":{"sources":[]},"harnesses":{},"artifacts":[{"id":"native-file:notes","path":"notes.md","kind":"native-file","contentHash":"abc"}]}',
  )
  const before = snapshot(fixture.root)

  const result = generateSkillsWorkspace(fixture)

  expect(result.ok).toBe(false)
  if (!result.ok) {
    expect(result.error).toContain('schemaVersion 1 from an older agentplan')
    expect(result.error).toContain('Run agentplan generate')
  }
  expect(snapshot(fixture.root)).toEqual(before)
})

test.each(['{', '{"properties":[]}'])(
  'an invalid schema prevents every skills write: %s',
  (schemaBytes) => {
    const fixture = workspace()

    fs.writeFileSync(fixture.schemaPath, schemaBytes)
    const before = snapshot(fixture.root)

    expect(generateSkillsWorkspace(fixture).ok).toBe(false)
    expect(snapshot(fixture.root)).toEqual(before)
  },
)

test('dry-run apply ignores invalid generated files and writes nothing', () => {
  const fixture = workspace()
  const outputs = generateSkills({
    rootDir: fixture.root,
    sources: { global: ['skills'] },
    skills: { '*': 'enabled' },
    inherited: emptyLayer(),
  })

  fs.writeFileSync(fixture.lockPath, '{')
  fs.writeFileSync(fixture.schemaPath, '{')
  const before = snapshot(fixture.root)

  applySkillOutputs(fixture.configPath, { ...outputs, dryRun: true })
  expect(snapshot(fixture.root)).toEqual(before)
  expect(generateSkillsWorkspace({ ...fixture, dryRun: true }).ok).toBe(true)
  expect(snapshot(fixture.root)).toEqual(before)
})

test('read-only skill views and dry runs never bootstrap generated files', () => {
  const fixture = workspace()
  const before = snapshot(fixture.root)

  expect(computeResolvedSkillsWorkspace(fixture).kind).toBe('computed')
  expect(generateSkillsWorkspace({ ...fixture, dryRun: true }).ok).toBe(true)
  expect(snapshot(fixture.root)).toEqual(before)
})

test.each([generateWorkspace, generateSkillsWorkspace])(
  'all generation paths reject runtime directories as sources',
  (generate) => {
    const fixture = workspace()

    fs.writeFileSync(
      fixture.configPath,
      JSON.stringify({
        ...fixture.config,
        sources: { skills: { global: ['.claude/skills'] } },
      }),
    )
    const before = snapshot(fixture.root)
    const result = generate(fixture)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(
      result.diagnostics.some(
        (diagnostic) => diagnostic.code === 'source-output-overlap',
      ),
    ).toBe(true)
    expect(snapshot(fixture.root)).toEqual(before)
  },
)

test.each([generateWorkspace, generateSkillsWorkspace])(
  'unavailable inherited config preserves all existing output',
  (generate) => {
    const fixture = workspace()
    const basePath = path.join(fixture.root, 'base.jsonc')

    fs.writeFileSync(
      basePath,
      JSON.stringify({ sources: fixture.config.sources }),
    )
    fs.writeFileSync(
      fixture.configPath,
      JSON.stringify({ ...fixture.config, sources: {}, extends: 'base.jsonc' }),
    )
    expect(generate(fixture).ok).toBe(true)
    expect(fs.existsSync(fixture.runtimePath)).toBe(true)

    for (const invalidBase of [null, '{', '[]']) {
      if (invalidBase === null) fs.unlinkSync(basePath)
      else fs.writeFileSync(basePath, invalidBase)
      const before = snapshot(fixture.root)

      expect(generate(fixture).ok).toBe(false)
      expect(snapshot(fixture.root)).toEqual(before)
    }
  },
)

test('a base disappearing after shared validation cannot authorize skill removal', () => {
  const fixture = workspace()
  const basePath = path.join(fixture.root, 'base.jsonc')

  fs.writeFileSync(
    basePath,
    JSON.stringify({ sources: fixture.config.sources }),
  )
  fs.writeFileSync(
    fixture.configPath,
    JSON.stringify({ ...fixture.config, sources: {}, extends: 'base.jsonc' }),
  )
  expect(generateSkillsWorkspace(fixture).ok).toBe(true)
  const before = snapshot(fixture.root)
  const guard = sourceGuard.guardMaterializableSources

  vi.spyOn(sourceGuard, 'guardMaterializableSources').mockImplementation(
    (...args) => {
      const diagnostics = guard(...args)

      fs.unlinkSync(basePath)

      return diagnostics
    },
  )

  // Skills plan from the base read before the guard, so the deletion
  // changes nothing and every runtime skill stays.
  expect(generateSkillsWorkspace(fixture).ok).toBe(true)
  delete before['base.jsonc']
  expect(snapshot(fixture.root)).toEqual(before)
})

test('invalid skill ownership prevents an update without discarding unrelated claims', () => {
  const fixture = workspace()

  expect(generateSkillsWorkspace(fixture).ok).toBe(true)
  fs.writeFileSync(
    fixture.lockPath,
    JSON.stringify({
      ...readObject(fixture.lockPath),
      artifacts: [{ id: 'skill:demo', kind: 'file' }],
    }),
  )
  const before = snapshot(fixture.root)

  expect(generateSkillsWorkspace(fixture).ok).toBe(false)
  expect(snapshot(fixture.root)).toEqual(before)
})

test('the CLI skills generator enforces the shared source guard and dry-run behavior', () => {
  const fixture = workspace()
  const cliPath = fileURLToPath(new URL('../cli.ts', import.meta.url))

  function run(dryRun = false) {
    return spawnSync(
      process.execPath,
      [
        cliPath,
        'skills',
        'generate',
        '--config',
        fixture.configPath,
        ...(dryRun ? ['--dry-run'] : []),
      ],
      {
        cwd: fixture.root,
        encoding: 'utf8',
      },
    )
  }

  const before = snapshot(fixture.root)
  const dryRun = run(true)

  expect(dryRun.status, dryRun.stderr).toBe(0)
  expect(dryRun.stdout).toContain('Dry run complete')
  expect(snapshot(fixture.root)).toEqual(before)
  const generated = run()

  expect(generated.status, generated.stderr).toBe(0)
  expect(fs.existsSync(fixture.lockPath)).toBe(true)

  fs.writeFileSync(
    fixture.configPath,
    JSON.stringify({
      ...fixture.config,
      sources: { skills: { global: ['.claude/skills'] } },
    }),
  )
  const unsafeBefore = snapshot(fixture.root)
  const unsafe = run()

  expect(unsafe.status).toBe(1)
  expect(unsafe.stderr).toContain('overlap')
  expect(snapshot(fixture.root)).toEqual(unsafeBefore)
})

test.each(['custom agents', 'harness files', 'settings'])(
  'every surface plans from the base read once, even if it disappears during the %s step',
  (surface) => {
    const fixture = workspace()
    const basePath = path.join(fixture.root, 'base.jsonc')

    fs.mkdirSync(path.join(fixture.root, 'agents'))
    fs.writeFileSync(
      path.join(fixture.root, 'agents/scout.md'),
      '---\nname: scout\ndescription: Test agent.\n---\nAgent body.\n',
    )
    fs.writeFileSync(path.join(fixture.root, 'statusline.sh'), 'echo status\n')
    fs.writeFileSync(
      path.join(fixture.root, 'settings.json'),
      '{"model":"test-model"}',
    )
    const baseBytes = JSON.stringify({
      sources: {
        ...fixture.config.sources,
        customAgents: ['agents'],
        harnessFiles: [{ from: 'statusline.sh', to: '.claude/statusline.sh' }],
        settings: [
          {
            from: 'settings.json',
            to: '.claude/settings.json',
            keys: ['model'],
          },
        ],
      },
    })

    fs.writeFileSync(basePath, baseBytes)
    fs.writeFileSync(
      fixture.configPath,
      JSON.stringify({
        ...fixture.config,
        sources: {},
        extends: 'base.jsonc',
        harnesses: { ...fixture.config.harnesses, 'claude-code': 'enabled' },
      }),
    )
    const generated = generateWorkspace(fixture)

    expect(generated.ok, generated.ok ? undefined : generated.error).toBe(true)
    for (const output of [
      '.claude/agents/scout.md',
      '.claude/statusline.sh',
      '.claude/settings.json',
    ]) {
      expect(fs.existsSync(path.join(fixture.root, output))).toBe(true)
    }

    const before = snapshot(fixture.root)

    function withoutBase<T>(read: () => T): T {
      fs.unlinkSync(basePath)
      try {
        return read()
      } finally {
        fs.writeFileSync(basePath, baseBytes)
      }
    }

    if (surface === 'custom agents') {
      const generate = customAgents.generateCustomAgents

      vi.spyOn(customAgents, 'generateCustomAgents').mockImplementation(
        (options) => withoutBase(() => generate(options)),
      )
    } else if (surface === 'harness files') {
      const build = harnessFiles.buildHarnessFilesOutputs

      vi.spyOn(harnessFiles, 'buildHarnessFilesOutputs').mockImplementation(
        (options) => withoutBase(() => build(options)),
      )
    } else {
      const build = settings.buildSettingsOutputs

      vi.spyOn(settings, 'buildSettingsOutputs').mockImplementation((options) =>
        withoutBase(() => build(options)),
      )
    }

    const result = generateWorkspace(fixture)

    expect(result.ok, result.ok ? undefined : result.error).toBe(true)
    expect(snapshot(fixture.root)).toEqual(before)
  },
)

test('a missing extends base stops generate before any write', () => {
  const fixture = workspace()

  fs.writeFileSync(
    fixture.configPath,
    JSON.stringify({ ...fixture.config, extends: 'missing.jsonc' }),
  )
  const before = snapshot(fixture.root)
  const result = generateWorkspace(fixture)

  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      severity: 'error',
      code: 'config-base-not-found',
    }),
  )
  expect(snapshot(fixture.root)).toEqual(before)
})
