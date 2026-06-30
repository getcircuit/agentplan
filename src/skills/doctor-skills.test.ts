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
import type { SkillGeneratorOptions } from './generate-skills.ts'
import { doctorSkills } from './doctor-skills.ts'
import {
  createSkillWorkspace,
  executePlans,
  writeJson,
  writeSkill,
  writeText,
} from '#test/utils/skill-fixtures.ts'
import { parseOwnedArtifacts } from '../artifacts/ledger.ts'
import { isRecord } from '../validation.ts'
import { doctorOwnedArtifactsOnDisk } from '../artifacts/doctor.ts'

type SkillLockEntry = {
  enabled: boolean
  materialization?: string
  matchedBy?: string
  name: string
  source: string
  sourcePath?: string
}

type SkillLock = {
  skills: SkillLockEntry[]
}

type GenerateSkillOptions = SkillGeneratorOptions

function captureValidation({ configPath }: { configPath: string }) {
  const result = doctorSkills({ configPath })
  const status = result.diagnostics.some((d) => d.severity === 'error') ? 1 : 0
  const messages = result.diagnostics.map((d) => d.summary)

  return { status, messages }
}

function writeUserConfig(
  options: Pick<
    GenerateSkillOptions,
    'extends' | 'rootDir' | 'skills' | 'sources'
  >,
): string {
  const configPath = path.posix.join(options.rootDir, 'agentplan.jsonc')

  writeJson({
    data: {
      $schema: './agentplan.schema.json',
      ...(options.extends ? { extends: options.extends } : {}),
      ...(options.sources ? { sources: { skills: options.sources } } : {}),
      targets: {},
      skills: options.skills,
    },
    filePath: configPath,
  })

  return configPath
}

function writeGeneratedArtifacts(result: {
  lock: unknown[]
  schema: { skillsProperty: Record<string, unknown> } | null
  runtime: { ledger: unknown[] }
}): void {
  writeJson({
    data: {
      schemaVersion: 1,
      // The unified ownership ledger travels with the lock exactly as the
      // real apply step writes it.
      artifacts: result.runtime.ledger,
      skills: result.lock,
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

  // Bad frontmatter is reported as warnings: the lock was valid at write
  // time, the on-disk SKILL.md has drifted. Each finding carries its own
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

test('validator warns about stale lock entries for unknown sources', () => {
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'acme-workspace-meta',
    relativePath: 'skills/acme-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  ) as SkillLock

  lock.skills.push({
    name: 'frontend-removed',
    source: 'frontend:.agents/skills/removed',
    enabled: true,
  })
  lock.skills.sort((left, right) => left.name.localeCompare(right.name))
  writeJson({ data: lock, filePath: '/workspace/agentplan.lock.json' })

  const { diagnostics } = doctorSkills({ configPath })

  // Lock entries pointing at undiscovered sources are drift warnings, not
  // hard errors: the lock can still be regenerated.
  expect(
    diagnostics.find(
      (d) =>
        d.code === 'skills-lock-source-unknown' &&
        d.summary.includes('frontend:.agents/skills/removed'),
    ),
  ).toBeDefined()
})

test('a drifted generated schema warns but does not fail verification', () => {
  // A stale/partial agentplan.schema.json (missing preference autocomplete)
  // is regenerable state. Pre-unification these checks were aliased to the
  // warnings accumulator (exit 0); the unified pipeline must keep them as
  // warnings so `agentplan doctor` does not start blocking CI on schema drift.
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'acme-workspace-meta',
    relativePath: 'skills/acme-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  // Strip the per-skill autocomplete properties from the generated schema so
  // the lock no longer matches it.
  const schemaPath = '/workspace/agentplan.schema.json'
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

  schema.properties.skills.properties = {}
  writeJson({ data: schema, filePath: schemaPath })

  const { diagnostics } = doctorSkills({ configPath })

  const schemaFindings = diagnostics.filter((d) =>
    d.code.startsWith('skills-schema-missing'),
  )

  expect(schemaFindings.length).toBeGreaterThan(0)
  // The regression guard: every schema-drift finding is a warning, never an
  // error, so verify still exits 0.
  expect(schemaFindings.every((d) => d.severity === 'warning')).toBe(true)
  expect(diagnostics.some((d) => d.severity === 'error')).toBe(false)
})

test('validator treats unknown top-level lock keys as a stale lock, not an error', () => {
  // A lock written by a newer agentplan version (e.g. after a branch switch)
  // carries sections this version does not know. The lock is regenerable
  // state, so verify must point at the remedy instead of hard-failing.
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'acme-workspace-meta',
    relativePath: 'skills/acme-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  ) as Record<string, unknown>

  // On main this scenario uses an mcp section; here mcp is a known lock key,
  // so a synthetic future section stands in for the next schema addition.
  lock.futureSection = { anything: true }
  writeJson({ data: lock, filePath: '/workspace/agentplan.lock.json' })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.lock\.json has unknown key: futureSection; it was likely written by a different agentplan version, rerun agentplan generate/,
  )
})

test('validator treats a foreign lock schemaVersion as stale without cascading errors', () => {
  const { options, repoRoot } = createSkillWorkspace()

  writeSkill({
    name: 'acme-workspace-meta',
    relativePath: 'skills/acme-workspace-meta',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  // A future schema version may reshape any part of the lock; validating the
  // foreign shape against current rules would produce misleading errors.
  writeJson({
    data: { schemaVersion: 2, skills: { reshaped: true } },
    filePath: '/workspace/agentplan.lock.json',
  })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.lock\.json schemaVersion is not 1; it was likely written by a different agentplan version, rerun agentplan generate/,
  )
  expect(result.messages.join('\n')).not.toContain('skills must be an array')
})

test('validator fails malformed workspace skill manifest', () => {
  const { options } = createSkillWorkspace({
    userSkills: {},
    policy: {
      sources: { global: [123] },
      skills: { '*': 'invalid' },
      unexpected: true,
    },
  })

  const configPath = writeUserConfig(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /.*agentplan\.base\.json has unknown key: unexpected/,
  )
  expect(result.messages.join('\n')).toMatch(
    /sources\.global\[0\] must be a source path string/,
  )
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

test('validator fails invalid user preferences and lock shape', () => {
  const { options } = createSkillWorkspace({
    userSkills: { '*:*': 'yes', 'bad pattern': 'enabled' },
  })

  const configPath = writeUserConfig(options)

  writeJson({
    data: {
      schemaVersion: 1,
      skills: [
        {
          name: 'not-valid-name-',
          source: 'frontend:.agents/skills/customer-facing',
          enabled: 'yes',
          extra: true,
        },
      ],
    },
    filePath: '/workspace/agentplan.lock.json',
  })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.jsonc skills\.\*:\* must be "enabled", "disabled", or "file:<path>"/,
  )
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.jsonc skills\.bad pattern must be a skill name, namespace:skill-name key, namespace:path source key, skillset:name, or wildcard/,
  )
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.lock\.json skills\[0\] has unknown key: extra/,
  )
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.lock\.json skills\[0\]\.enabled must be boolean/,
  )
})

test('a deleted runtime package surfaces as a missing owned artifact', () => {
  // Disk-state enforcement (missing) is now doctorOwnedArtifactsOnDisk's job.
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

  // doctorSkills no longer judges runtime disk state; no missing-dir error.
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

test('validator catches lock materialization drift from source exposure', () => {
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

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  ) as SkillLock

  lock.skills[0].materialization = 'linked'
  writeJson({ data: lock, filePath: '/workspace/agentplan.lock.json' })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.lock\.json skills\[0\]\.materialization must be proxied for frontend:\.agents\/skills\/customer-facing/,
  )
})

test('a user-squatted runtime dir causes a no-ownership-record warning', () => {
  // The generator declines ownership when a user dir is already present; the
  // new warning lives in doctorSkills (no ledger entry for enabled skill).
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { '*': 'enabled' },
  })

  writeSkill({
    name: 'external',
    relativePath: 'skills/external',
    root: repoRoot,
  })
  fs.mkdirSync('/workspace/.agents/skills/external', { recursive: true })
  fs.writeFileSync(
    '/workspace/.agents/skills/external/SKILL.md',
    [
      '---',
      'name: "external"',
      'description: "user-installed external skill"',
      '---',
      '',
      'Use the external installation.',
    ].join('\n'),
  )
  const configPath = generateWorkspace(options)

  // No legacy "preserving existing runtime skill" warning; generator declined ownership.
  const result = captureValidation({ configPath })

  expect(result.messages.join('\n')).not.toMatch(
    /is not managed by agentplan; preserving existing runtime skill/,
  )

  // No ledger entry for the squatted path -> no-ownership-record warning emitted.
  expect(result.status).toBe(0)
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.lock\.json has no ownership record for skill external; rerun agentplan generate/,
  )

  // User content on disk is untouched.
  const content = fs.readFileSync(
    '/workspace/.agents/skills/external/SKILL.md',
    'utf8',
  )

  expect(content).toContain('user-installed external skill')
})

test('a post-generate SKILL.md overwrite surfaces as a diverged owned artifact', () => {
  // Disk-state enforcement (diverged) is now doctorOwnedArtifactsOnDisk's job.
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

  // The overwritten file's hash no longer matches the ledger proof -> diverged.
  const lock: unknown = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  const issues = doctorOwnedArtifactsOnDisk(
    parseOwnedArtifacts(isRecord(lock) ? lock.artifacts : []),
    '/workspace',
  )

  const divergedIssue = issues.find(
    (issue) =>
      issue.state === 'diverged' &&
      issue.entry.id === 'skill:frontend-customer-facing',
  )

  expect(divergedIssue).toBeDefined()
})

test('a stale-source-path rewrite surfaces as a diverged owned artifact', () => {
  // Wrapper content enforcement is now doctorOwnedArtifactsOnDisk's job.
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

  // The rewritten file's hash no longer matches the ledger proof -> diverged.
  const lock: unknown = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  const issues = doctorOwnedArtifactsOnDisk(
    parseOwnedArtifacts(isRecord(lock) ? lock.artifacts : []),
    '/workspace',
  )

  const divergedIssue = issues.find(
    (issue) =>
      issue.state === 'diverged' &&
      issue.entry.id === 'skill:frontend-customer-facing',
  )

  expect(divergedIssue).toBeDefined()
})

test('validator catches managed package drift from non-skill files', () => {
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

  fs.mkdirSync('/workspace/.agents/skills/frontend-customer-facing/assets', {
    recursive: true,
  })
  fs.writeFileSync(
    '/workspace/.agents/skills/frontend-customer-facing/assets/icon.svg',
    '<svg />\n',
  )

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /\.agents\/skills\/frontend-customer-facing\/assets is not expected in a generated proxy skill package/,
  )
})

test('validator catches managed package drift from reference files', () => {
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

  fs.mkdirSync(
    '/workspace/.agents/skills/frontend-customer-facing/references',
    {
      recursive: true,
    },
  )
  fs.writeFileSync(
    '/workspace/.agents/skills/frontend-customer-facing/references/context.md',
    'changed reference\n',
  )

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /\.agents\/skills\/frontend-customer-facing\/references is not expected in a generated proxy skill package/,
  )
})

test('validator catches managed package drift from script files', () => {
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

  fs.mkdirSync('/workspace/.agents/skills/frontend-customer-facing/scripts', {
    recursive: true,
  })
  fs.writeFileSync(
    '/workspace/.agents/skills/frontend-customer-facing/scripts/check.sh',
    '#!/bin/sh\nexit 0\n',
  )

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /\.agents\/skills\/frontend-customer-facing\/scripts is not expected in a generated proxy skill package/,
  )
})

test('validator accepts generated skillset decisions from mocked sources and repos', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: {
        global: ['skills'],
        scoped: ['*/source-skills', '*/.agents/skills'],
      },
      skills: {
        '*': 'disabled',
        'skillset:product-web': 'enabled',
        'frontend:*': 'disabled',
      },
    },
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'frontend', github: 'example-org/frontend' },
      { name: 'web-packages', github: 'example-org/web-packages' },
    ],
    userSkills: {
      'web-packages:*': 'disabled',
      'web-packages:workspace-helper': 'enabled',
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  fs.mkdirSync(path.posix.join(repoRoot, 'web-packages'), { recursive: true })
  writeSkill({
    name: 'acme-coding',
    relativePath: 'skills/acme-coding',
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
    relativePath: 'web-packages/source-skills/workspace-helper',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })
  writeSkill({
    name: 'package-audit',
    relativePath: 'web-packages/.agents/skills/package-audit',
    root: repoRoot,
  })

  const configPath = generateWorkspace(options)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  ) as SkillLock

  expect(
    lock.skills.map((skill) => [skill.name, skill.source, skill.enabled]),
  ).toEqual([
    ['acme-coding', 'skills:acme-coding', true],
    [
      'frontend-checkout-review',
      'frontend:.agents/skills/checkout-review',
      true,
    ],
    [
      'web-packages-package-audit',
      'web-packages:.agents/skills/package-audit',
      false,
    ],
    [
      'web-packages-workspace-helper',
      'web-packages:source-skills/workspace-helper',
      true,
    ],
  ])

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages).toEqual([])
})

test('validator catches stale lock decision for generated skillset preference', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'disabled', 'skillset:product-web': 'enabled' },
    },
  })

  writeSkill({
    name: 'acme-coding',
    relativePath: 'skills/acme-coding',
    root: repoRoot,
    options: { skillsets: ['product-web'] },
  })

  const configPath = generateWorkspace(options)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  ) as SkillLock

  lock.skills[0].enabled = false
  writeJson({ data: lock, filePath: '/workspace/agentplan.lock.json' })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.lock\.json skills\[0\]\.enabled must be true/,
  )
})

test('validator catches stale lock decision for exact repo-scoped user preference', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { 'frontend:vercel-react-best-practices': 'disabled' },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'vercel-react-best-practices',
    relativePath: 'frontend/.agents/skills/vercel-react-best-practices',
    root: repoRoot,
  })

  const configPath = generateWorkspace(options)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  ) as SkillLock

  lock.skills[0].enabled = true
  lock.skills[0].matchedBy = 'manifest:*'
  writeJson({ data: lock, filePath: '/workspace/agentplan.lock.json' })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.lock\.json skills\[0\]\.enabled must be false/,
  )
  expect(result.messages.join('\n')).toMatch(
    /agentplan\.lock\.json skills\[0\]\.matchedBy must be manifest:frontend:vercel-react-best-practices/,
  )
})

test('validator accepts bare public skill name overrides in user config', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      '*': 'disabled',
      'acme-knowledge': 'enabled',
    },
  })

  writeSkill({
    name: 'acme-knowledge',
    relativePath: 'skills/acme-knowledge',
    root: repoRoot,
  })
  writeSkill({
    name: 'acme-coding',
    relativePath: 'skills/acme-coding',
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
      'my-knowledge': 'file:./knowledge/dist/my-knowledge',
    },
  })

  writeSkill({
    name: 'my-knowledge',
    relativePath: 'skills/my-knowledge',
    root: repoRoot,
  })
  writeSkill({
    name: 'my-knowledge',
    relativePath: 'knowledge/dist/my-knowledge',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages.join('\n')).not.toMatch(/my-knowledge/)
})

test('validator does not warn about missing discovered source when file: preference replaces it', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'my-knowledge': 'file:./knowledge/dist/my-knowledge',
    },
  })

  writeSkill({
    name: 'my-knowledge',
    relativePath: 'skills/my-knowledge',
    root: repoRoot,
  })
  writeSkill({
    name: 'my-knowledge',
    relativePath: 'knowledge/dist/my-knowledge',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  // Should not warn about the skills:my-knowledge source being missing from lock
  expect(result.messages.join('\n')).not.toMatch(/missing discovered source/)
  // Should not warn about the knowledge:dist/my-knowledge source being unknown
  expect(result.messages.join('\n')).not.toMatch(/contains unknown source/)
})

test('validator does not warn about missing schema autocomplete for file:-pinned skills', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'my-knowledge': 'file:./knowledge/dist/my-knowledge',
    },
  })

  writeSkill({
    name: 'my-knowledge',
    relativePath: 'skills/my-knowledge',
    root: repoRoot,
  })
  writeSkill({
    name: 'my-knowledge',
    relativePath: 'knowledge/dist/my-knowledge',
    root: repoRoot,
  })
  const configPath = generateWorkspace(options)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages.join('\n')).not.toMatch(
    /missing preference autocomplete/,
  )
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
      sources: { global: ['skills'], scoped: ['*/.agents/skills'] },
      skills: { '*': 'enabled', '*:.agents/skills/pr': 'disabled' },
    },
    filePath: path.posix.join(repoRoot, '.acme-workspace/agentplan.base.json'),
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

  // Verify the lock shows pr enabled (base override was discarded)
  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  ) as SkillLock

  const prEntry = lock.skills.find(
    (e: SkillLockEntry) => e.name === 'frontend-pr',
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
    'frontend:pr': 'file:./knowledge/dist/pr',
  }
  writeJson({ data: config, filePath: configPath })

  const result = captureValidation({ configPath })

  expect(result.status).toBe(1)
  expect(result.messages.join('\n')).toMatch(
    /file:<path> can only be used with a plain skill name/,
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
  expect(result.messages.join('\n')).toMatch(
    /file:<path> must include a non-empty path/,
  )
})

test('doctor passes when skills are inherited via extends and absent from user config', () => {
  // Regression: validateUserSkills must not require top-level `skills` when
  // an `extends` base already supplies it. This mirrors generate's behaviour,
  // which resolves skills through resolvePolicy and does not require the user
  // file to repeat them.
  const repoRoot = '/workspace'

  // Base config declares sources and a catch-all skill policy.
  writeJson({
    data: {
      sources: { global: ['skills'], scoped: ['*/.agents/skills'] },
      skills: { '*': 'disabled' },
    },
    filePath: path.posix.join(repoRoot, 'agentplan.default.json'),
  })

  // User config only extends the base; no `skills` key of its own.
  const configPath = path.posix.join(repoRoot, 'agentplan.jsonc')

  writeJson({
    data: {
      $schema: './agentplan.schema.json',
      extends: './agentplan.default.json',
    },
    filePath: configPath,
  })

  // generate must also pass (policy resolved from extends)
  const generateResult = generateSkills({
    rootDir: repoRoot,
    skills: {},
    extends: './agentplan.default.json',
  })

  executePlans(generateResult)
  writeGeneratedArtifacts(generateResult)

  const result = captureValidation({ configPath })

  expect(result.status).toBe(0)
  expect(result.messages.join('\n')).not.toContain(
    'skills-policy-preference-required',
  )
})

test('doctor still rejects a malformed skills value even when extends is present', () => {
  // A non-object `skills` value (e.g. a string) must remain an error
  // regardless of whether the config uses `extends`.
  const repoRoot = '/workspace'

  writeJson({
    data: {
      sources: { global: ['skills'] },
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
    /agentplan\.jsonc skills must be an object/,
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
  expect(result.messages.join('\n')).toMatch(/file:\/\/ URLs are not supported/)
})
