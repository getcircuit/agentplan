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
import { doctorConfig } from '../doctor.ts'
import { doctorSkills } from './doctor-skills.ts'
import { listSkills } from './list-skills.ts'
import {
  createSkillWorkspace,
  executePlans,
  skillBaseConfigPath,
  writeJson,
  writeSkill,
  writeText,
} from '#test/utils/skill-fixtures.ts'
import { parseOwnedArtifacts } from '../artifacts/ledger.ts'
import { isRecord } from '../validation.ts'
import { doctorOwnedArtifactsOnDisk } from '../artifacts/doctor.ts'
import { loadInheritedConfig } from '../declared-config.ts'
import { generateSkillsWorkspace } from '../generate-workspace.ts'

type GenerateSkillOptions = SkillGeneratorOptions

/** Runs what `agentplan skills doctor` runs: doctor's config check, then the skills doctor. */
function captureValidation({ configPath }: { configPath: string }) {
  const diagnostics = [
    ...doctorConfig(configPath).diagnostics,
    ...doctorSkills({ configPath }).diagnostics,
  ]
  const status = diagnostics.some((d) => d.severity === 'error') ? 1 : 0
  const messages = diagnostics.map((d) => d.summary)

  return { status, messages, diagnostics }
}

function writeUserConfig(
  options: Pick<GenerateSkillOptions, 'rootDir' | 'skills' | 'sources'>,
): string {
  const configPath = path.posix.join(options.rootDir, 'agentplan.jsonc')

  writeJson({
    data: {
      $schema: './agentplan.schema.json',
      extends: skillBaseConfigPath,
      ...(options.sources ? { sources: { skills: options.sources } } : {}),
      harnesses: {},
      skills: options.skills,
    },
    filePath: configPath,
  })

  return configPath
}

/**
 * Writes the generated sibling files the way the real apply step does: the
 * unified ownership ledger on the lock (the only persisted skill state) and the
 * schema. There is no `lock.skills` snapshot; doctor recomputes the inventory
 * from config + sources instead of reading one.
 */
function writeGeneratedArtifacts(result: {
  schema: { skillsProperty: Record<string, unknown> } | null
  runtime: { ledger: unknown[] }
}): void {
  writeJson({
    data: {
      schemaVersion: 2,
      instructions: { sources: [] },
      artifacts: result.runtime.ledger,
    },
    filePath: '/workspace/agentplan.lock.json',
  })

  if (!result.schema) {
    return
  }

  writeJson({
    data: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        skills: result.schema.skillsProperty,
      },
    },
    filePath: '/workspace/agentplan.schema.json',
  })
}

function generateWorkspace(options: GenerateSkillOptions): string {
  const configPath = writeUserConfig(options)
  const result = generateSkills(options)

  executePlans(result)
  writeGeneratedArtifacts(result)

  return configPath
}

test('validator warns about invalid source skill frontmatter', () => {
  const { options, repoRoot } = createSkillWorkspace()

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'vercel-react-best-practices',
    relativePath: 'frontend/.agents/skills/vercel-react-best-practices',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  writeSkill({
    name: 'Bad Skill Name',
    options: { body: '' },
    relativePath: 'frontend/.agents/skills/vercel-react-best-practices',
    root: repoRoot,
  })

  const { diagnostics } = doctorSkills({ configPath })

  // Bad frontmatter is reported as warnings: the SKILL.md on disk has drifted
  // since generation. Doctor rediscovers sources and rereads each SKILL.md, so
  // it catches this without any lock snapshot. Each finding carries its own
  // code so tests assert structure, not prose.
  expect(
    diagnostics.find(
      (d) =>
        d.code === 'skills-frontmatter-invalid-name' &&
        d.source ===
          'frontend/.agents/skills/vercel-react-best-practices/SKILL.md',
    ),
  ).toBeDefined()
  expect(
    diagnostics.find(
      (d) =>
        d.code === 'skills-frontmatter-missing-body' &&
        d.source ===
          'frontend/.agents/skills/vercel-react-best-practices/SKILL.md',
    ),
  ).toBeDefined()
})

test('verify warns about a reserved AGENTS.md in a skill package but stays exit 0', () => {
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'vercel-react-best-practices',
    relativePath: 'frontend/.agents/skills/vercel-react-best-practices',
    root: repoRoot,
  })
  writeText({
    filePath: path.posix.join(
      repoRoot,
      'frontend/.agents/skills/vercel-react-best-practices/AGENTS.md',
    ),
    text: '# The whole monolith that Cursor force-loads as a rule\n',
  })
  const configPath = generateWorkspace(options)

  const { diagnostics } = doctorSkills({ configPath })

  const reserved = diagnostics.filter(
    (d) => d.code === 'skills-reserved-instruction-file',
  )

  expect(reserved).toHaveLength(1)
  expect(reserved[0]).toMatchObject({
    severity: 'warning',
    source: 'frontend/.agents/skills/vercel-react-best-practices/AGENTS.md',
  })
  // The leak is a warning, never an error, so verify still exits 0.
  expect(diagnostics.some((d) => d.severity === 'error')).toBe(false)
})

test('doctor reports an invalid base preference value once, as generate rejects it', () => {
  const { options } = createSkillWorkspace({
    userSkills: {},
    policy: { skills: { '*': 'invalid' } },
  })

  const configPath = writeUserConfig(options)

  const result = captureValidation({ configPath })
  const errors = result.diagnostics.filter((d) => d.severity === 'error')

  expect(errors).toHaveLength(1)
  expect(errors[0]).toMatchObject({ code: 'config-shape-skills' })
  expect(errors[0].summary).toMatch(/Invalid skill preference value for \*/)
})

test('skills doctor accepts a sources.customAgents key (owned by another surface)', () => {
  // The skills doctor reads the shared top-level `sources` object, which may
  // carry `customAgents`. It must accept the key rather than flag it unknown;
  // its shape is validated by the custom-agents doctor.
  const configPath = '/workspace/agentplan.jsonc'

  writeJson({
    data: {
      $schema: './agentplan.schema.json',
      sources: {
        skills: { global: ['.agents/skills'] },
        customAgents: ['.agents/agents'],
      },
      skills: { '*': 'enabled' },
    },
    filePath: configPath,
  })

  const result = captureValidation({ configPath })

  expect(result.messages.join('\n')).not.toContain('unknown key: customAgents')
})

test('skills doctor leaves targeted instruction validation to its owning surface', () => {
  const configPath = '/workspace/agentplan.jsonc'

  writeJson({
    data: {
      sources: {
        instructions: [
          { include: 'CLAUDE.overlay.md', harnesses: ['claude-code'] },
        ],
        skills: { global: [], scoped: [] },
      },
      skills: { '*': 'enabled' },
    },
    filePath: configPath,
  })

  const result = captureValidation({ configPath })

  expect(result.messages.join('\n')).not.toContain(
    'sources.instructions[0] must be a source path string',
  )
})

test('validator fails invalid user preference values', () => {
  const { options } = createSkillWorkspace({
    userSkills: { '*': 'yes', 'bad pattern': 'enabled' },
  })

  const configPath = writeUserConfig(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(
    result.diagnostics
      .filter((d) => d.severity === 'error')
      .map((d) => [d.code, d.summary]),
  ).toEqual([
    [
      'skills-policy-preference-key',
      'skills.bad pattern must be a skill name, a skill path from the project root, a path glob, skillset:name, or *',
    ],
    [
      'skills-config-unresolved',
      expect.stringMatching(/Invalid skill preference value for \*/),
    ],
  ])
})

test('a key with a namespace fails doctor once and names its replacement', () => {
  const { options } = createSkillWorkspace({
    userSkills: { '*': 'enabled', 'frontend:*': 'disabled' },
  })

  const configPath = writeUserConfig(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(
    result.diagnostics
      .filter((d) => d.severity === 'error')
      .map((d) => [d.code, d.summary]),
  ).toEqual([
    [
      'skill-preference-unknown-prefix',
      'Skill key "frontend:*" has the unknown prefix "frontend:"; a skill key is a name, a path from the project root, or skillset:<name>. agentplan 2.0 removed skill namespaces; use "frontend/**". To upgrade the whole project, run agentplan docs migrating-to-2.0 and follow its steps. Commit first: the first generate overwrites hand edits to generated files',
    ],
  ])
})

test('doctor warns when one path appears with and without a leading ./', () => {
  const { options } = createSkillWorkspace({
    userSkills: {
      '*': 'enabled',
      './skills/team-ask': 'disabled',
      'skills/team-ask': 'enabled',
      './frontend/**': 'disabled',
    },
  })

  const configPath = writeUserConfig(options)

  const result = captureValidation({ configPath })
  const pathFindings = result.diagnostics.filter(
    (d) => d.code === 'skill-preference-duplicate-path',
  )

  expect(pathFindings.map((d) => [d.severity, d.summary])).toEqual([
    [
      'warning',
      'skills keys "./skills/team-ask" and "skills/team-ask" name the same path',
    ],
  ])
  expect(result.diagnostics.map((d) => d.code)).not.toContain(
    'skills-policy-preference-key',
  )
})

test('a deleted runtime package surfaces as a missing owned artifact', () => {
  // Disk-state enforcement (missing) is doctorOwnedArtifactsOnDisk's job against
  // the unified ledger; the skills doctor no longer judges runtime disk state.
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
  })
  const configPath = generateWorkspace(options)

  fs.rmSync('/workspace/.agents/skills/frontend-customer-facing', {
    recursive: true,
    force: true,
  })

  // doctorSkills does not judge runtime disk state; no missing-dir error.
  const result = captureValidation({ configPath })

  expect(result.messages.join('\n')).not.toMatch(
    /\.agents\/skills\/frontend-customer-facing is missing managed runtime skill/,
  )

  // The artifact ledger carries the proof; doctorOwnedArtifactsOnDisk catches it.
  const lock: unknown = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  const issues = doctorOwnedArtifactsOnDisk(
    parseOwnedArtifacts(isRecord(lock) ? lock.artifacts : []),
    '/workspace',
  )

  const missingIssue = issues.find(
    (issue) =>
      issue.state === 'missing' &&
      issue.entry.id === 'skill:frontend-customer-facing',
  )

  expect(missingIssue).toBeDefined()
})

test('a post-generate SKILL.md overwrite surfaces as a drifted owned artifact', () => {
  // Disk-state enforcement (drifted) is doctorOwnedArtifactsOnDisk's job.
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
  })
  const configPath = generateWorkspace(options)

  fs.writeFileSync(
    '/workspace/.agents/skills/frontend-customer-facing/SKILL.md',
    [
      '---',
      'name: "frontend-customer-facing"',
      'description: "user-owned scoped package"',
      '---',
      '',
      'User-owned instructions. Scoped skill. Read `somewhere/SKILL.md` if needed.',
    ].join('\n'),
  )

  // doctorSkills no longer checks wrapper content; no old-style warning emitted.
  const result = captureValidation({ configPath })

  expect(result.messages.join('\n')).not.toMatch(
    /is not managed by agentplan; preserving existing runtime skill/,
  )

  // The overwritten file's hash no longer matches the ledger proof -> drifted.
  const lock: unknown = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  const issues = doctorOwnedArtifactsOnDisk(
    parseOwnedArtifacts(isRecord(lock) ? lock.artifacts : []),
    '/workspace',
  )

  const driftedIssue = issues.find(
    (issue) =>
      issue.state === 'drifted' &&
      issue.entry.id === 'skill:frontend-customer-facing',
  )

  expect(driftedIssue).toBeDefined()
})

test('a stale-source-path rewrite surfaces as a drifted owned artifact', () => {
  // Wrapper content enforcement is doctorOwnedArtifactsOnDisk's job.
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
  })
  const configPath = generateWorkspace(options)

  fs.writeFileSync(
    '/workspace/.agents/skills/frontend-customer-facing/SKILL.md',
    [
      '---',
      'name: "frontend-customer-facing"',
      'description: "Applicable when working in `frontend`. customer-facing test skill."',
      '---',
      '',
      'Scoped skill. Read `frontend/.agents/skills/removed/SKILL.md` and continue from there.',
    ].join('\n'),
  )

  // doctorSkills no longer checks wrapper source path content; no such error.
  const result = captureValidation({ configPath })

  expect(result.messages.join('\n')).not.toMatch(
    /SKILL\.md must point to frontend\/\.agents\/skills\/customer-facing\/SKILL\.md/,
  )

  // The rewritten file's hash no longer matches the ledger proof -> drifted.
  const lock: unknown = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  const issues = doctorOwnedArtifactsOnDisk(
    parseOwnedArtifacts(isRecord(lock) ? lock.artifacts : []),
    '/workspace',
  )

  const driftedIssue = issues.find(
    (issue) =>
      issue.state === 'drifted' &&
      issue.entry.id === 'skill:frontend-customer-facing',
  )

  expect(driftedIssue).toBeDefined()
})

test('doctor stays clean and recomputes generated skillset decisions', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: {
        global: ['skills'],
        scoped: ['*/source-skills', '*/.agents/skills'],
      },
      skills: {
        '*': 'disabled',
        'skillset:product-web': 'enabled',
        'frontend/**': 'disabled',
      },
    },
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'frontend', github: 'example-org/frontend' },
      { name: 'libraries', github: 'example-org/libraries' },
    ],
    userSkills: {
      'libraries/**': 'disabled',
      'libraries/source-skills/workspace-helper': 'enabled',
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  fs.mkdirSync(path.posix.join(repoRoot, 'libraries'), { recursive: true })
  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })
  writeSkill({
    name: 'checkout-review',
    relativePath: 'frontend/.agents/skills/checkout-review',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })
  writeSkill({
    name: 'workspace-helper',
    relativePath: 'libraries/source-skills/workspace-helper',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })
  writeSkill({
    name: 'package-audit',
    relativePath: 'libraries/.agents/skills/package-audit',
    root: repoRoot,
  })

  const configPath = generateWorkspace(options)

  // The recomputed inventory (what list/doctor read) resolves the skillset and
  // per-repo preferences exactly.
  expect(
    computeResolvedSkills(options).map((skill) => [
      skill.name,
      skill.sourcePath,
      skill.enabled,
    ]),
  ).toEqual([
    [
      'frontend-checkout-review',
      'frontend/.agents/skills/checkout-review',
      true,
    ],
    [
      'libraries-package-audit',
      'libraries/.agents/skills/package-audit',
      false,
    ],
    [
      'libraries-workspace-helper',
      'libraries/source-skills/workspace-helper',
      true,
    ],
    ['project-coding', 'skills/project-coding', true],
  ])

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages).toEqual([])
})

test('validator accepts bare public skill name overrides in user config', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      '*': 'disabled',
      'project-knowledge': 'enabled',
    },
  })

  writeSkill({
    name: 'project-knowledge',
    relativePath: 'skills/project-knowledge',
    root: repoRoot,
  })
  writeSkill({
    name: 'project-coding',
    relativePath: 'skills/project-coding',
    root: repoRoot,
  })

  const configPath = generateWorkspace(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages).toEqual([])
})

test('validator accepts file: preference values without errors', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'my-knowledge': 'file:./shared/dist/my-knowledge',
    },
  })

  writeSkill({
    name: 'my-knowledge',
    relativePath: 'skills/my-knowledge',
    root: repoRoot,
  })
  writeSkill({
    name: 'my-knowledge',
    relativePath: 'shared/dist/my-knowledge',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages.join('\n')).not.toMatch(/my-shared/)
})

test('validator passes when user * wildcard overrides base disabled patterns', () => {
  const { options, repoRoot } = createSkillWorkspace({
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'frontend', github: 'example-org/frontend' },
    ],
  })

  // Base disables pr skills
  writeJson({
    data: {
      sources: { skills: { global: ['skills'], scoped: ['*/.agents/skills'] } },
      skills: { '*': 'enabled', '*/.agents/skills/pr': 'disabled' },
    },
    filePath: path.posix.join(repoRoot, './agentplan.default.json'),
  })

  options.skills = { '*': 'enabled' }

  writeSkill({
    name: 'team-skill',
    relativePath: 'skills/team-skill',
    root: repoRoot,
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend/.agents/skills/pr'), {
    recursive: true,
  })
  writeSkill({
    name: 'pr',
    relativePath: 'frontend/.agents/skills/pr',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)

  // The recomputed inventory shows pr enabled (base override was discarded).
  const prEntry = computeResolvedSkills(options).find(
    (e) => e.name === 'frontend-pr',
  )

  expect(prEntry).toBeDefined()
  expect(prEntry!.enabled).toBe(true)
})

test('validator rejects file: preference on selector keys', () => {
  // Build a valid workspace first, then tamper with the config to add invalid
  // file: preferences that the generator would reject but the verifier should
  // also catch.
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {},
  })

  writeSkill({
    name: 'pr',
    relativePath: 'skills/pr',
    root: repoRoot,
  })
  generateWorkspace(options)

  // Tamper: add a selector-based file: preference directly into the config.
  const configPath = path.posix.join(options.rootDir, 'agentplan.jsonc')
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))

  config.skills = {
    ...config.skills,
    'skills/pr': 'file:./shared/dist/pr',
  }
  writeJson({ data: config, filePath: configPath })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /can only be used with a plain skill name/,
  )
})

test('validator rejects file: preference with empty path', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {},
  })

  writeSkill({
    name: 'my-skill',
    relativePath: 'skills/my-skill',
    root: repoRoot,
  })
  generateWorkspace(options)

  const configPath = path.posix.join(options.rootDir, 'agentplan.jsonc')
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))

  config.skills = { ...config.skills, 'my-skill': 'file:' }
  writeJson({ data: config, filePath: configPath })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(/must include a non-empty path/)
})

test('generation and doctor accept JSONC syntax in an extended skill policy', () => {
  // Regression: validateUserSkills must not require top-level `skills` when
  // an `extends` base already supplies it. This mirrors generate's behaviour,
  // which resolves skills through resolvePolicy and does not require the user
  // file to repeat them.
  const repoRoot = '/workspace'

  // An extends source is an agentplan config too, so comments and trailing
  // commas must parse through the same JSONC boundary as the root config.
  writeText({
    text: `{
      // Shared skill policy
      "sources": { "skills": { "global": ["skills"], "scoped": ["*/.agents/skills"], }, },
      "skills": { "*": "disabled", },
    }`,
    filePath: path.posix.join(repoRoot, 'agentplan.default.jsonc'),
  })

  // User config only extends the base; no `skills` key of its own.
  const configPath = path.posix.join(repoRoot, 'agentplan.jsonc')

  writeJson({
    data: {
      $schema: './agentplan.schema.json',
      extends: './agentplan.default.jsonc',
    },
    filePath: configPath,
  })

  // generate must also pass (policy resolved from extends)
  const generateResult = generateSkills({
    rootDir: repoRoot,
    skills: {},
    inherited: loadInheritedConfig(repoRoot, './agentplan.default.jsonc'),
  })

  executePlans(generateResult)
  writeGeneratedArtifacts(generateResult)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
})

test('generation rejects malformed extended skill policies and doctor reports the error', () => {
  const repoRoot = '/workspace'
  const basePath = path.posix.join(repoRoot, 'agentplan.default.jsonc')
  const configPath = path.posix.join(repoRoot, 'agentplan.jsonc')

  writeText({ text: '{ "skills": { "*": } }', filePath: basePath })
  writeJson({
    data: { extends: './agentplan.default.jsonc' },
    filePath: configPath,
  })

  const generated = generateSkillsWorkspace({ configPath })

  expect(generated.ok).toBe(false)
  expect(generated.ok ? '' : generated.error).toMatch(
    /extends base failed to parse/,
  )

  const before = vol.toJSON()
  const result = captureValidation({ configPath })

  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([
    expect.objectContaining({ code: 'config-base-malformed-json' }),
  ])
  expect(vol.toJSON()).toEqual(before)
})

test('doctor accepts a file: pin in an extends base policy', () => {
  // Regression: generate honors a `file:` preference declared in an `extends`
  // base, but doctor's base-policy validator only allowed "enabled"/"disabled"
  // and flagged the base pin as an invalid value. The base and user validators
  // must accept the same set.
  const repoRoot = '/workspace'

  writeJson({
    data: {
      sources: { skills: { global: ['skills'] } },
      skills: { pinned: 'file:shared/skills/pinned' },
    },
    filePath: path.posix.join(repoRoot, 'agentplan.default.json'),
  })

  const configPath = path.posix.join(repoRoot, 'agentplan.jsonc')

  writeJson({
    data: {
      $schema: './agentplan.schema.json',
      extends: './agentplan.default.json',
    },
    filePath: configPath,
  })

  const result = doctorSkills({ configPath })

  // The base file: pin must not be rejected as an invalid preference value.
  expect(result.diagnostics.map((d) => d.summary).join('\n')).not.toMatch(
    /Invalid skill preference value/,
  )
})

test('doctor still rejects a malformed skills value even when extends is present', () => {
  // A non-object `skills` value (e.g. a string) must remain an error
  // regardless of whether the config uses `extends`.
  const repoRoot = '/workspace'

  writeJson({
    data: {
      sources: { skills: { global: ['skills'] } },
      skills: { '*': 'disabled' },
    },
    filePath: path.posix.join(repoRoot, 'agentplan.default.json'),
  })

  const configPath = path.posix.join(repoRoot, 'agentplan.jsonc')

  writeJson({
    data: {
      $schema: './agentplan.schema.json',
      extends: './agentplan.default.json',
      skills: 'not-an-object',
    },
    filePath: configPath,
  })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /agentplan config "skills" must be an object/,
  )
})

test('validator rejects file:// URL preference', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {},
  })

  writeSkill({
    name: 'my-skill',
    relativePath: 'skills/my-skill',
    root: repoRoot,
  })
  generateWorkspace(options)

  const configPath = path.posix.join(options.rootDir, 'agentplan.jsonc')
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))

  config.skills = { ...config.skills, 'my-skill': 'file:///absolute/path' }
  writeJson({ data: config, filePath: configPath })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /`file:\/\/` URLs are not supported/,
  )
})

test('a copied skill whose source is deleted without regenerate is stale in list and doctor', () => {
  // The regression: after collapsing skills onto the unified ledger, list/doctor
  // recompute the inventory from config + on-disk sources. A LINKED skill
  // materialized as a bare managed symlink, then made undesired by deleting its
  // source WITHOUT a regenerate, yields nothing on recompute. The dangling
  // symlink carries no marker and recompute rebuilds no source-target set to
  // match it against, so only the `skill:` ledger entry proves it stale.
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'], scoped: [] },
      skills: { '*': 'enabled' },
    },
  })

  writeSkill({
    name: 'workspace-meta',
    relativePath: 'skills/workspace-meta',
    root: repoRoot,
  })

  const configPath = generateWorkspace(options)
  const runtimeLink = '/workspace/.agents/skills/workspace-meta'

  // The copied runtime package remains after its source is removed.
  expect(fs.lstatSync(runtimeLink).isDirectory()).toBe(true)

  // Make it undesired WITHOUT regenerating: delete the source dir only. The
  // dangling symlink and the `skill:workspace-meta` ledger entry survive.
  fs.rmSync('/workspace/skills/workspace-meta', {
    force: true,
    recursive: true,
  })

  const listResult = listSkills({ configPath })

  expect(listResult).not.toBeNull()
  expect(listResult!.status).toBe('out-of-sync')
  expect(
    listResult!.problems.some(
      (problem) =>
        problem.message ===
        'orphaned managed runtime skill: .agents/skills/workspace-meta',
    ),
  ).toBe(true)
  // Exactly one stale-runtime problem for this path: no double-report between
  // the ledger check and the readdir sweep.
  expect(
    listResult!.problems.filter((problem) =>
      problem.message.startsWith(
        'orphaned managed runtime skill: .agents/skills/workspace-meta',
      ),
    ),
  ).toHaveLength(1)

  const doctorResult = doctorSkills({ configPath })

  expect(
    doctorResult.diagnostics.filter(
      (d) =>
        d.code === 'skills-runtime-orphaned' &&
        d.summary ===
          'orphaned managed runtime skill: .agents/skills/workspace-meta',
    ),
  ).toHaveLength(1)
})

test('a proxied skill whose source is deleted without regenerate is stale once, not double-reported', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: [], scoped: ['*/.agents/skills'] },
      skills: { '*': 'enabled' },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  const configPath = generateWorkspace(options)
  const proxyDir = '/workspace/.agents/skills/frontend-customer-facing'

  // A proxy dir with a generated SKILL.md file, exactly the proxied shape.
  expect(fs.existsSync(path.posix.join(proxyDir, 'SKILL.md'))).toBe(true)

  fs.rmSync('/workspace/frontend/.agents/skills/customer-facing', {
    force: true,
    recursive: true,
  })

  const listResult = listSkills({ configPath })

  expect(listResult).not.toBeNull()
  expect(listResult!.status).toBe('out-of-sync')
  // The readdir sweep would also flag this proxy (generatedProxyShapeMatchesAny
  // no longer matches, but the ledger check does). Assert exactly one problem
  // for the path so the dedupe holds.
  expect(
    listResult!.problems.filter((problem) =>
      problem.message.startsWith(
        'orphaned managed runtime skill: .agents/skills/frontend-customer-facing',
      ),
    ),
  ).toHaveLength(1)

  const doctorResult = doctorSkills({ configPath })

  expect(
    doctorResult.diagnostics.filter(
      (d) =>
        d.code === 'skills-runtime-orphaned' &&
        d.summary ===
          'orphaned managed runtime skill: .agents/skills/frontend-customer-facing',
    ),
  ).toHaveLength(1)
})

test('a disabled-but-materialized skill is reported once in both list and doctor', () => {
  // Generate a skill, then DISABLE it in the config without regenerating: its
  // managed runtime entry and `skill:` ledger artifact survive. list's
  // per-skill loop reports the specific `disabled skill still has managed
  // runtime entry`; its ledger-drift block must NOT also report the same path
  // as `orphaned managed runtime skill`. Both surfaces settle on exactly one
  // problem for the path so their counts agree.
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'], scoped: [] },
      skills: { '*': 'enabled' },
    },
  })

  writeSkill({
    name: 'workspace-meta',
    relativePath: 'skills/workspace-meta',
    root: repoRoot,
  })

  const configPath = generateWorkspace(options)
  const runtimeLink = '/workspace/.agents/skills/workspace-meta'

  expect(fs.existsSync(runtimeLink)).toBe(true)

  // Disable it in place. Recompute now sees it disabled (still in the inventory),
  // so it is excluded from the enabled expected-names set.
  writeUserConfig({ ...options, skills: { 'workspace-meta': 'disabled' } })

  const listResult = listSkills({ configPath })

  expect(listResult).not.toBeNull()
  expect(listResult!.status).toBe('out-of-sync')

  const runtimeProblems = listResult!.problems.filter((problem) =>
    problem.message.includes('.agents/skills/workspace-meta'),
  )

  expect(runtimeProblems).toHaveLength(1)
  expect(runtimeProblems[0]!.message).toBe(
    'disabled skill still has managed runtime entry: .agents/skills/workspace-meta',
  )

  const doctorResult = doctorSkills({ configPath })

  // Doctor's drift check reports the same path exactly once; the counts agree.
  expect(
    doctorResult.diagnostics.filter((d) =>
      d.summary.includes('.agents/skills/workspace-meta'),
    ),
  ).toHaveLength(1)
})

test('a desired healthy skill produces no stale-runtime problem in list or doctor', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'], scoped: [] },
      skills: { '*': 'enabled' },
    },
  })

  writeSkill({
    name: 'workspace-meta',
    relativePath: 'skills/workspace-meta',
    root: repoRoot,
  })

  const configPath = generateWorkspace(options)

  const listResult = listSkills({ configPath })

  expect(listResult).not.toBeNull()
  expect(
    listResult!.problems.some((problem) =>
      problem.message.startsWith('orphaned managed runtime skill:'),
    ),
  ).toBe(false)

  const doctorResult = doctorSkills({ configPath })

  expect(
    doctorResult.diagnostics.some((d) => d.code === 'skills-runtime-orphaned'),
  ).toBe(false)
  expect(doctorResult.diagnostics.some((d) => d.severity === 'error')).toBe(
    false,
  )
})

test('a marker-owned runtime skill missing its ledger entry is out of sync in list and doctor', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'], scoped: [] },
      skills: { '*': 'enabled' },
    },
  })

  writeSkill({
    name: 'workspace-meta',
    relativePath: 'skills/workspace-meta',
    root: repoRoot,
  })

  const configPath = generateWorkspace(options)
  const lockPath = path.posix.join(repoRoot, 'agentplan.lock.json')
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

  // This mirrors a pre-ledger runtime package: its marker proves the copied
  // package is intact, but the lock has no matching ownership entry.
  writeJson({ data: { ...lock, artifacts: [] }, filePath: lockPath })

  const listResult = listSkills({ configPath })

  expect(listResult).not.toBeNull()
  expect(listResult!.status).toBe('out-of-sync')
  expect(
    listResult!.problems.some(
      (problem) =>
        problem.message ===
        'managed runtime skill is missing its ledger entry: .agents/skills/workspace-meta',
    ),
  ).toBe(true)

  const doctorResult = doctorSkills({ configPath })

  expect(
    doctorResult.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'skills-runtime-missing-ledger' &&
        diagnostic.summary ===
          'managed runtime skill is missing its ledger entry: .agents/skills/workspace-meta',
    ),
  ).toBe(true)
})

test('doctor does not crash on a shape-invalid config; the drift check is skipped and shape errors still surface', () => {
  const configPath = '/workspace/agentplan.jsonc'

  // `sources` must be an object; a string is a SHAPE error. The recompute the
  // drift check runs makes buildSurfaceInputs throw a UserFacingError. The
  // invalid-config outcome guards it: drift is skipped without a resolvable
  // inventory, and doctor does not crash.
  writeText({
    filePath: configPath,
    text: '{ "sources": "not-an-object" }\n',
  })

  let result: ReturnType<typeof captureValidation> | undefined

  expect(() => {
    result = captureValidation({ configPath })
  }).not.toThrow()

  // Doctor's config check emits the shape diagnostic once, so the user is told
  // what is wrong even though the drift check bailed.
  expect(
    result!.diagnostics
      .filter((d) => d.severity === 'error')
      .map((d) => d.code),
  ).toEqual(['config-shape-sources'])
  // The skipped drift check emits no stale-runtime finding of its own.
  expect(
    result!.diagnostics.some((d) => d.code === 'skills-runtime-orphaned'),
  ).toBe(false)
})

test('doctor surfaces an unresolvable file: pin instead of silently skipping', () => {
  const configPath = '/workspace/agentplan.jsonc'

  // A valid-SHAPE config whose `file:` pin points at nothing. The value passes
  // the shape/preference checks (a `file:<path>` string is a valid value), so
  // only resolution catches it: it throws a UserFacingError deep in
  // validatePathPreferences. computeResolvedSkillsWorkspace catches that and
  // returns invalid-config with reason 'skills-config'. Doctor must emit it, or
  // it stays silent while generate errors on the same config.
  writeText({
    filePath: configPath,
    text: '{ "skills": { "ghost": "file:does/not/exist" } }\n',
  })

  let doctorResult: ReturnType<typeof doctorSkills> | undefined

  expect(() => {
    doctorResult = doctorSkills({ configPath })
  }).not.toThrow()

  // The bad pin is now reported, with the failing path in the message.
  const unresolved = doctorResult!.diagnostics.find(
    (d) => d.code === 'skills-config-unresolved',
  )
  expect(unresolved).toBeDefined()
  expect(unresolved!.summary).toContain('does/not/exist')

  // The recompute-backed drift check still bailed, so it emits no finding of its
  // own — the config error is the only diagnostic about this state.
  expect(
    doctorResult!.diagnostics.some((d) => d.code === 'skills-runtime-orphaned'),
  ).toBe(false)
})

test('a foreign file inside a generated proxy package is flagged as unexpected', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: [], scoped: ['*/.agents/skills'] },
      skills: { '*': 'enabled' },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  // A proxied skill's runtime dir holds only the generated SKILL.md; anything
  // else drifted in and must be flagged so the next generate keeps owning it.
  const proxyDir = '/workspace/.agents/skills/frontend-customer-facing'

  expect(fs.existsSync(path.posix.join(proxyDir, 'SKILL.md'))).toBe(true)
  fs.mkdirSync(path.posix.join(proxyDir, 'references'), { recursive: true })
  fs.writeFileSync(
    path.posix.join(proxyDir, 'references/context.md'),
    'drifted reference\n',
  )

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /\.agents\/skills\/frontend-customer-facing\/references is not expected in a generated proxy skill package/,
  )
  expect(
    doctorSkills({ configPath }).diagnostics.some(
      (d) => d.code === 'skills-runtime-proxy-unexpected-entry',
    ),
  ).toBe(true)
})

test('a clean generated proxy package emits no unexpected-entry finding', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: [], scoped: ['*/.agents/skills'] },
      skills: { '*': 'enabled' },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  // The package as generated (SKILL.md only) is not drift.
  expect(
    fs.existsSync(
      '/workspace/.agents/skills/frontend-customer-facing/SKILL.md',
    ),
  ).toBe(true)

  const { diagnostics } = doctorSkills({ configPath })

  expect(
    diagnostics.some((d) => d.code === 'skills-runtime-proxy-unexpected-entry'),
  ).toBe(false)
})

test('sibling files beside a linked skill source are not flagged as package drift', () => {
  // A linked (global) skill's runtime dir points at its source, which
  // legitimately keeps references/scripts/assets beside SKILL.md. Only proxied
  // packages are checked, so these siblings must never be flagged.
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'], scoped: [] },
      skills: { '*': 'enabled' },
    },
  })

  writeSkill({
    name: 'workspace-meta',
    relativePath: 'skills/workspace-meta',
    root: repoRoot,
  })
  writeText({
    filePath: path.posix.join(
      repoRoot,
      'skills/workspace-meta/references/context.md',
    ),
    text: 'a real reference file beside the source SKILL.md\n',
  })
  const configPath = generateWorkspace(options)

  const { diagnostics } = doctorSkills({ configPath })

  expect(
    diagnostics.some((d) => d.code === 'skills-runtime-proxy-unexpected-entry'),
  ).toBe(false)
  expect(diagnostics.some((d) => d.severity === 'error')).toBe(false)
})

test('a drifted generated schema warns about missing autocomplete but stays exit 0', () => {
  // A stale/partial agentplan.schema.json (stripped preference autocomplete) is
  // regenerable state, so every finding is a warning and doctor still exits 0.
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'project-workspace-meta',
    relativePath: 'skills/project-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  // Strip the per-skill autocomplete properties so the on-disk schema no longer
  // matches the recomputed expectation.
  const schemaPath = '/workspace/agentplan.schema.json'
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

  schema.properties.skills.properties = {}
  writeJson({ data: schema, filePath: schemaPath })

  const { diagnostics } = doctorSkills({ configPath })
  const schemaFindings = diagnostics.filter((d) =>
    d.code.startsWith('skills-schema-missing'),
  )

  expect(schemaFindings.length).toBeGreaterThan(0)
  expect(schemaFindings.every((d) => d.severity === 'warning')).toBe(true)
  expect(diagnostics.some((d) => d.severity === 'error')).toBe(false)

  // Emptying every expected key exercises both classification branches: the
  // wildcard keys (`*`, `namespace:*`) and the concrete per-skill keys.
  const codes = new Set(schemaFindings.map((d) => d.code))

  expect(codes.has('skills-schema-missing-wildcard-autocomplete')).toBe(true)
  expect(
    codes.has('skills-schema-missing-preference-autocomplete') ||
      codes.has('skills-schema-missing-skill-autocomplete'),
  ).toBe(true)
})

test('a generated schema missing properties.skills warns with the skills-property code', () => {
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'project-workspace-meta',
    relativePath: 'skills/project-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const schemaPath = '/workspace/agentplan.schema.json'
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

  delete schema.properties.skills
  writeJson({ data: schema, filePath: schemaPath })

  const { diagnostics } = doctorSkills({ configPath })

  expect(
    diagnostics.some(
      (d) =>
        d.code === 'skills-schema-missing-skills-property' &&
        d.severity === 'warning',
    ),
  ).toBe(true)
  expect(diagnostics.some((d) => d.severity === 'error')).toBe(false)
})

test('a generated schema with dropped constraints and a non-object properties map warns', () => {
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'project-workspace-meta',
    relativePath: 'skills/project-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const schemaPath = '/workspace/agentplan.schema.json'
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

  // Drop the key-pattern constraint and corrupt the properties map shape.
  delete schema.properties.skills.propertyNames
  schema.properties.skills.properties = 'not-an-object'
  writeJson({ data: schema, filePath: schemaPath })

  const { diagnostics } = doctorSkills({ configPath })

  expect(
    diagnostics.some((d) => d.code === 'skills-schema-missing-constraints'),
  ).toBe(true)
  expect(
    diagnostics.some((d) => d.code === 'skills-schema-properties-shape'),
  ).toBe(true)
  // Both are regenerable drift, so still exit 0.
  expect(diagnostics.some((d) => d.severity === 'error')).toBe(false)
})

test('a correct generated schema produces no schema-autocomplete findings', () => {
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'project-workspace-meta',
    relativePath: 'skills/project-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const { diagnostics } = doctorSkills({ configPath })

  expect(
    diagnostics.some((d) => d.code.startsWith('skills-schema-missing')),
  ).toBe(false)
})

test('a correct generated schema produces no stale-autocomplete findings', () => {
  // The reverse-check must not fire on a freshly generated schema: every on-disk
  // key is one the recompute expects, so there is nothing stale to flag.
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'project-workspace-meta',
    relativePath: 'skills/project-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const { diagnostics } = doctorSkills({ configPath })

  expect(diagnostics.some((d) => d.code.startsWith('skills-schema'))).toBe(
    false,
  )
})

test('a stale on-disk autocomplete key warns but stays exit 0', () => {
  // A leftover per-skill autocomplete entry for a skill the recompute no longer
  // knows about is a "generate would change this" drift: generate wholesale
  // replaces properties.skills, so the extra key would vanish on regenerate.
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'project-workspace-meta',
    relativePath: 'skills/project-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const schemaPath = '/workspace/agentplan.schema.json'
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

  // Inject an autocomplete key for a skill that does not exist in the recompute.
  const staleKey = 'ghost-skill-that-no-longer-exists'

  expect(schema.properties.skills.properties[staleKey]).toBeUndefined()
  schema.properties.skills.properties[staleKey] = {
    oneOf: [{ enum: ['enabled', 'disabled'] }],
  }
  writeJson({ data: schema, filePath: schemaPath })

  const { diagnostics } = doctorSkills({ configPath })

  const staleFinding = diagnostics.find(
    (d) =>
      d.code === 'skills-schema-stale-autocomplete' && d.source === staleKey,
  )

  expect(staleFinding).toBeDefined()
  expect(staleFinding!.severity).toBe('warning')
  // Only the injected key is stale; the untouched expected keys stay quiet.
  expect(
    diagnostics.filter((d) => d.code === 'skills-schema-stale-autocomplete')
      .length,
  ).toBe(1)
  // Drift is regenerable, so doctor still exits 0.
  expect(diagnostics.some((d) => d.severity === 'error')).toBe(false)
})

test('a present-but-corrupted autocomplete key is caught (empty oneOf)', () => {
  // The old shape predicate (isPlainObject + Array.isArray(oneOf)) waved through
  // any object with a oneOf array, so an empty oneOf passed as valid. The
  // deep-equality check against the generator's own expected property rejects
  // it: the real key carries a two-branch oneOf, not an empty one.
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'project-workspace-meta',
    relativePath: 'skills/project-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const schemaPath = '/workspace/agentplan.schema.json'
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

  // Corrupt the always-present `*` wildcard key to a present-but-empty oneOf.
  expect(schema.properties.skills.properties['*']).toBeDefined()
  schema.properties.skills.properties['*'] = { oneOf: [] }
  writeJson({ data: schema, filePath: schemaPath })

  const { diagnostics } = doctorSkills({ configPath })

  const wildcardFinding = diagnostics.find(
    (d) =>
      d.code === 'skills-schema-missing-wildcard-autocomplete' &&
      d.source === '*',
  )

  expect(wildcardFinding).toBeDefined()
  expect(wildcardFinding!.severity).toBe('warning')
})

test('a present-but-corrupted autocomplete key is caught (wrong enum)', () => {
  // A oneOf whose enum branch lists the wrong values would also slip past the
  // old shape check (it still has a oneOf array). Deep-equality against the
  // generator output catches the wrong enum on a concrete per-skill key.
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'project-workspace-meta',
    relativePath: 'skills/project-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const schemaPath = '/workspace/agentplan.schema.json'
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

  // The public skill name is a concrete key with neither `*` nor `:`, so its
  // finding uses the skill-autocomplete code. Keep the oneOf shape but swap the
  // enum for wrong values.
  const skillKey = 'project-workspace-meta'
  const original = schema.properties.skills.properties[skillKey]

  expect(Array.isArray(original?.oneOf)).toBe(true)
  schema.properties.skills.properties[skillKey] = {
    ...original,
    oneOf: [{ enum: ['on', 'off'] }, ...original.oneOf.slice(1)],
  }
  writeJson({ data: schema, filePath: schemaPath })

  const { diagnostics } = doctorSkills({ configPath })

  const skillFinding = diagnostics.find(
    (d) =>
      d.code === 'skills-schema-missing-skill-autocomplete' &&
      d.source === skillKey,
  )

  expect(skillFinding).toBeDefined()
  expect(skillFinding!.severity).toBe('warning')
  // No error: a drifted schema is regenerable, so this stays exit 0.
  expect(diagnostics.some((d) => d.severity === 'error')).toBe(false)
})

test('a file:-pinned skill with correct autocomplete draws no preference-autocomplete warning', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'my-knowledge': 'file:./shared/dist/my-knowledge',
    },
  })

  writeSkill({
    name: 'my-knowledge',
    relativePath: 'skills/my-knowledge',
    root: repoRoot,
  })
  writeSkill({
    name: 'my-knowledge',
    relativePath: 'shared/dist/my-knowledge',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages.join('\n')).not.toMatch(
    /missing preference autocomplete/,
  )
})

test('an unknown top-level key gives one diagnostic across doctor and the skills doctor', () => {
  const configPath = '/workspace/agentplan.jsonc'

  writeJson({ data: { bogus: true, skills: {} }, filePath: configPath })

  const result = captureValidation({ configPath })

  expect(result.diagnostics.filter((d) => d.summary.includes('bogus'))).toEqual(
    [expect.objectContaining({ code: 'config-unknown-key' })],
  )
})

test.each([
  [{ sources: { bogus: [] } }, 'sources.bogus'],
  [{ sources: { global: ['skills'] } }, 'sources.global'],
  [{ sources: { skills: { flat: ['skills'] } } }, 'sources.skills.flat'],
])(
  'an unknown key inside sources is reported once by doctor (%j)',
  (config, label) => {
    const configPath = '/workspace/agentplan.jsonc'

    writeJson({ data: { ...config, skills: {} }, filePath: configPath })

    const result = captureValidation({ configPath })

    expect(result.diagnostics.filter((d) => d.summary.includes(label))).toEqual(
      [
        expect.objectContaining({
          code: 'config-unknown-key',
          summary: expect.stringContaining(
            `agentplan config has unknown key: ${label}`,
          ),
        }),
      ],
    )
  },
)
