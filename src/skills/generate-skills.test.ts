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

import {
  computeResolvedSkills,
  computeResolvedSkillsAndSchema,
  generateSkills,
} from './generate-skills.ts'
import type { SkillGeneratorOptions } from './generate-skills.ts'
import {
  createSkillWorkspace,
  executePlans,
  writeJson,
  writeSkill,
  writeText,
} from '#test/utils/skill-fixtures.ts'

type SkillLockEntry = {
  enabled: boolean
  materialization?: string
  name: string
  sourcePath: string
}

/**
 * Runs generate for its runtime/diagnostics and pairs it with the resolved
 * skill inventory recomputed from the SAME options. The persisted lock no
 * longer carries a skills snapshot, so tests read the inventory `list`/`doctor`
 * read: `computeResolvedSkills`. Exposed as `lock` so existing assertions keep
 * reading the resolved entries.
 */
function generateWithInventory(options: SkillGeneratorOptions) {
  return { ...generateSkills(options), lock: computeResolvedSkills(options) }
}

test('repo-scoped skills are proxied by convention', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { '*': 'enabled' },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'vercel-react-best-practices',
    relativePath: 'frontend/.agents/skills/vercel-react-best-practices',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  executePlans(result)

  expect(
    fs.existsSync(
      '/workspace/.agents/skills/frontend-vercel-react-best-practices/SKILL.md',
    ),
  ).toBe(true)

  expect(
    result.lock.find(
      (entry: SkillLockEntry) =>
        entry.name === 'frontend-vercel-react-best-practices',
    ),
  ).toMatchObject({
    name: 'frontend-vercel-react-best-practices',
    sourcePath: 'frontend/.agents/skills/vercel-react-best-practices',
    enabled: true,
    materialization: 'proxied',
  })
})

test('warns when a skill package ships a reserved AGENTS.md', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { '*': 'enabled' },
  })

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

  const result = generateWithInventory(options)

  const reserved = result.diagnostics.filter(
    (diagnostic) => diagnostic.code === 'skill-reserved-instruction-file',
  )

  expect(reserved).toHaveLength(1)
  expect(reserved[0]).toMatchObject({
    severity: 'warning',
    source: 'frontend/.agents/skills/vercel-react-best-practices/AGENTS.md',
  })

  // The skill itself still generates and stays enabled; the file is the only issue.
  expect(
    result.lock.find(
      (entry: SkillLockEntry) =>
        entry.name === 'frontend-vercel-react-best-practices',
    )?.enabled,
  ).toBe(true)
})

test('folder skills sources install as standalone skills before agent wrappers', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['shared/skills'] },
      skills: { '*': 'enabled' },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'shared/.agents'), {
    recursive: true,
  })
  writeSkill({
    name: 'project-coding',
    relativePath: 'shared/skills/project-coding',
    root: repoRoot,
  })
  fs.symlinkSync(
    '../skills',
    path.posix.join(repoRoot, 'shared/.agents/skills'),
  )

  const result = generateWithInventory(options)

  executePlans(result)
  executePlans(result)

  expect(result.lock).toEqual([
    expect.objectContaining({
      name: 'project-coding',
      sourcePath: 'shared/skills/project-coding',
      materialization: 'copied',
    }),
  ])
  expect(
    fs.existsSync('/workspace/.agents/skills/project-coding/SKILL.md'),
  ).toBe(true)
  expect(
    fs.existsSync('/workspace/.agents/skills/shared-project-coding/SKILL.md'),
  ).toBe(false)
})

test('user preferences can disable specific discovered skills', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: {
      '*': 'enabled',
      'frontend/.agents/skills/internal-only': 'disabled',
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'internal-only',
    relativePath: 'frontend/.agents/skills/internal-only',
    root: repoRoot,
  })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  executePlans(result)

  expect(
    result.lock.find(
      (entry: SkillLockEntry) => entry.name === 'frontend-internal-only',
    )?.enabled,
  ).toBe(false)
  expect(
    result.lock.find(
      (entry: SkillLockEntry) => entry.name === 'frontend-customer-facing',
    )?.enabled,
  ).toBe(true)
})

test('a name glob can disable skills across folders', () => {
  const { options, repoRoot } = createSkillWorkspace({
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'frontend', github: 'example-org/frontend' },
      { name: 'libraries', github: 'example-org/libraries' },
    ],
    userSkills: {
      '*': 'enabled',
      '*-internal-*': 'disabled',
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  fs.mkdirSync(path.posix.join(repoRoot, 'libraries'), { recursive: true })
  writeSkill({
    name: 'internal-only',
    relativePath: 'frontend/.agents/skills/internal-only',
    root: repoRoot,
  })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })
  writeSkill({
    name: 'internal-only',
    relativePath: 'libraries/.agents/skills/internal-only',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  executePlans(result)

  expect(
    result.lock
      .filter((e: SkillLockEntry) => e.enabled)
      .map((e: SkillLockEntry) => e.name),
  ).toEqual(['frontend-customer-facing'])
})

test('missing optional sources do not block generated skill state', () => {
  const { options } = createSkillWorkspace({
    policy: {
      sources: { scoped: ['missing-repo/.agents/skills'] },
      skills: { '*': 'enabled' },
    },
  })

  const result = generateWithInventory(options)

  executePlans(result)

  expect(result.diagnostics.filter((d) => d.severity === 'warning')).toEqual([])
  expect(result.lock).toEqual([])
  // With no skills, the plan still ensures the runtime root directory.
  expect(result.runtime.operations.ensureDirs).toEqual(['.agents/skills'])
  expect(result.runtime.operations.writes).toEqual([])
  expect(result.runtime.operations.linkWrites).toEqual([])
  expect(result.runtime.ledger).toEqual([])
  expect(fs.existsSync('/workspace/.agents/skills')).toBe(true)
})

test('runtime root is recreated when it was deleted before regeneration', () => {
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

  const firstResult = generateWithInventory(options)

  executePlans(firstResult)

  fs.rmSync('/workspace/.agents/skills', { force: true, recursive: true })

  const secondResult = generateWithInventory({
    ...options,
    previousArtifacts: firstResult.runtime.ledger,
  })

  executePlans(secondResult)

  expect(fs.existsSync('/workspace/.agents/skills')).toBe(true)
  expect(
    fs.existsSync(
      '/workspace/.agents/skills/frontend-customer-facing/SKILL.md',
    ),
  ).toBe(true)
})

test('discovers global skills from both matching dotted siblings without notices', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['*/skills'] },
      skills: { '*': 'enabled' },
    },
  })

  writeSkill({
    name: 'app-skill',
    relativePath: 'app/skills/app-skill',
    root: repoRoot,
  })
  writeSkill({
    name: 'docs-skill',
    relativePath: 'app.docs/skills/docs-skill',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  expect(result.lock.map((entry) => entry.name).sort()).toEqual([
    'app-skill',
    'docs-skill',
  ])
  expect(result.diagnostics).toEqual([])
})

test('reports an invalid scoped skill name from a matching dotted directory', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { scoped: ['*/skills'] },
      skills: { '*': 'enabled' },
    },
  })

  writeSkill({
    name: 'app-skill',
    relativePath: 'app/skills/app-skill',
    root: repoRoot,
  })
  writeSkill({
    name: 'invalid.name',
    relativePath: 'app.docs/skills/invalid-skill',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  expect(result.lock.map((entry) => entry.name)).toEqual(['app-app-skill'])
  expect(result.diagnostics).toEqual([
    expect.objectContaining({
      severity: 'warning',
      source: 'app.docs/skills/invalid-skill',
    }),
  ])
  expect(result.diagnostics[0].summary).toContain('invalid')
})

test('empty sources produce no source skills', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: [], scoped: [] },
      skills: { '*': 'enabled' },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), {
    recursive: true,
  })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  executePlans(result)

  expect(result.diagnostics.filter((d) => d.severity === 'warning')).toEqual([])
  expect(result.lock.map((e: SkillLockEntry) => e.name)).toEqual([])
})

test('a duplicate public name keeps the first source and shadows the later one without a warning', () => {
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
    name: 'frontend-routing',
    relativePath: 'skills/frontend-routing',
    root: repoRoot,
  })
  writeSkill({
    name: 'routing',
    relativePath: 'frontend/.agents/skills/routing',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)
  executePlans(result)

  expect(result.diagnostics).toEqual([])
  expect(result.lock).toEqual([
    expect.objectContaining({
      name: 'frontend-routing',
      sourcePath: 'skills/frontend-routing',
    }),
  ])
  expect(computeResolvedSkillsAndSchema(options).shadowed).toEqual([
    {
      name: 'frontend-routing',
      sourcePath: 'frontend/.agents/skills/routing',
      status: 'shadowed',
      shadowedBy: 'skills/frontend-routing',
    },
  ])
  expect(result.runtime.ledger.map((record) => record.id)).toEqual([
    'skill:frontend-routing',
  ])
})

test('disabled duplicate yields to enabled duplicate from later source', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills', 'shared/dist'] },
      skills: { '*': 'enabled', 'skills/my-knowledge': 'disabled' },
    },
  })

  // Same public name from two global sources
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

  const result = generateWithInventory(options)

  executePlans(result)
  executePlans(result)

  expect(result.diagnostics.filter((d) => d.severity === 'warning')).toEqual([])
  const entry = result.lock.find(
    (e: SkillLockEntry) => e.name === 'my-knowledge',
  )

  expect(entry).toEqual(
    expect.objectContaining({
      name: 'my-knowledge',
      sourcePath: 'shared/dist/my-knowledge',
      enabled: true,
    }),
  )
  expect(computeResolvedSkillsAndSchema(options).shadowed).toEqual([
    {
      name: 'my-knowledge',
      sourcePath: 'skills/my-knowledge',
      status: 'shadowed',
      shadowedBy: 'shared/dist/my-knowledge',
    },
  ])
})

test('file preference selects specific source for a duplicate skill', () => {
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

  const result = generateWithInventory(options)

  executePlans(result)

  expect(result.diagnostics.filter((d) => d.severity === 'warning')).toEqual([])
  const entry = result.lock.find(
    (e: SkillLockEntry) => e.name === 'my-knowledge',
  )

  expect(entry).toEqual(
    expect.objectContaining({
      name: 'my-knowledge',
      sourcePath: 'shared/dist/my-knowledge',
      enabled: true,
    }),
  )
})

test('file preference with no exact match lists available paths', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'my-skill': 'file:./nonexistent/path',
    },
  })

  writeSkill({
    name: 'my-skill',
    relativePath: 'skills/my-skill',
    root: repoRoot,
  })

  expect(() => generateSkills(options)).toThrow(
    /No source found for `my-skill`/,
  )
  expect(() => generateSkills(options)).toThrow(
    /Available paths for `my-skill`:/,
  )
})

test('broad file preference fails with exact path instructions', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'my-knowledge': 'file:./shared',
    },
  })

  writeSkill({
    name: 'my-knowledge',
    relativePath: 'shared/dist/my-knowledge',
    root: repoRoot,
  })
  writeSkill({
    name: 'my-knowledge',
    relativePath: 'shared/src/my-knowledge',
    root: repoRoot,
  })

  expect(() => generateSkills(options)).toThrow(
    /Ambiguous file preference for `my-knowledge`/,
  )
  expect(() => generateSkills(options)).toThrow(
    /replace the value for `my-knowledge`/,
  )
})

test('file preference auto-discovers without a separate sources entry', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: [] },
      skills: {},
    },
    userSkills: {
      'my-knowledge': 'file:./shared/dist/my-knowledge',
    },
  })

  writeSkill({
    name: 'my-knowledge',
    relativePath: 'shared/dist/my-knowledge',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)

  expect(result.diagnostics.filter((d) => d.severity === 'warning')).toEqual([])
  expect(result.lock).toEqual([
    expect.objectContaining({
      name: 'my-knowledge',
      sourcePath: 'shared/dist/my-knowledge',
      enabled: true,
    }),
  ])
})

test('file preference rejects selector keys', () => {
  const { options } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'skills/my-skill': 'file:./shared/dist',
    },
  })

  writeSkill({
    name: 'my-skill',
    relativePath: 'skills/my-skill',
    root: '/workspace',
  })

  expect(() => generateSkills(options)).toThrow(
    /`file:<path>` can only be used with a plain skill name/,
  )
})

test('file preference rejects wildcard keys', () => {
  const { options } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'my-*': 'file:./shared/dist',
    },
  })

  writeSkill({
    name: 'my-skill',
    relativePath: 'skills/my-skill',
    root: '/workspace',
  })

  expect(() => generateSkills(options)).toThrow(
    /`file:<path>` can only be used with a plain skill name/,
  )
})

test('file preference rejects file:// urls and explains the supported forms', () => {
  const { options } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'my-skill': 'file://shared/dist/my-skill',
    },
  })

  writeSkill({
    name: 'my-skill',
    relativePath: 'skills/my-skill',
    root: '/workspace',
  })

  expect(() => generateSkills(options)).toThrow(
    /`file:\/\/` URLs are not supported here/,
  )
  expect(() => generateSkills(options)).toThrow(/`file:relative\/path`/)
})

test('a local: key is rejected and points at the name or path', () => {
  const { options } = createSkillWorkspace({
    policy: {
      sources: { global: ['.agents/skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: { 'local:*': 'disabled' },
  })

  expect(() => generateSkills(options)).toThrow(
    'Skill key "local:*" has the unknown prefix "local:"; a skill key is a name, a path from the project root, or skillset:<name>. agentplan 2.0 removed skill namespaces; use the skill\'s name or its path from the project root',
  )
})

test('object-valued skill preferences are rejected', () => {
  const { options } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'my-skill': { path: 'shared/dist/my-skill' },
    },
  })

  writeSkill({
    name: 'my-skill',
    relativePath: 'skills/my-skill',
    root: '/workspace',
  })

  expect(() => generateSkills(options)).toThrow(
    /expected "enabled", "disabled", or "file:<path>"/,
  )
})

test('selector matching a file-pinned skill warns but keeps the exact reference', () => {
  const { options } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'project-knowledge': 'file:./skills/project-knowledge',
      'skills/project-knowledge': 'enabled',
    },
  })

  writeSkill({
    name: 'project-knowledge',
    relativePath: 'skills/project-knowledge',
    root: '/workspace',
  })

  const result = generateWithInventory(options)

  executePlans(result)

  expect(
    result.diagnostics.find(
      (d) => d.code === 'skill-selector-overrides-file-pin',
    ),
  ).toBeDefined()

  expect(result.lock).toEqual([
    expect.objectContaining({
      name: 'project-knowledge',
      sourcePath: 'skills/project-knowledge',
      enabled: true,
    }),
  ])
})

test('an exact path key that disables a file-pinned skill wins, and the warning says so', () => {
  const { options } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
    userSkills: {
      'project-knowledge': 'file:./skills/project-knowledge',
      'skills/project-knowledge': 'disabled',
    },
  })

  writeSkill({
    name: 'project-knowledge',
    relativePath: 'skills/project-knowledge',
    root: '/workspace',
  })

  const result = generateWithInventory(options)
  const warning = result.diagnostics.find(
    (d) => d.code === 'skill-selector-overrides-file-pin',
  )

  expect(warning?.detail).toContain(
    '`skills/project-knowledge` is an exact path, which outranks the `project-knowledge` pin, so it disables the skill',
  )
  expect(result.lock).toEqual([
    expect.objectContaining({
      name: 'project-knowledge',
      enabled: false,
      matchedBy: 'skills/project-knowledge',
    }),
  ])
})

test('a duplicate enabled in both sources is shadowed by the first, not warned about', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills', 'shared/dist'] },
      skills: { '*': 'enabled' },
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

  const result = generateWithInventory(options)

  executePlans(result)

  expect(result.diagnostics).toEqual([])
  expect(computeResolvedSkillsAndSchema(options).shadowed).toEqual([
    {
      name: 'my-knowledge',
      sourcePath: 'shared/dist/my-knowledge',
      status: 'shadowed',
      shadowedBy: 'skills/my-knowledge',
    },
  ])
})

test('user sources discover skills alongside manifest sources', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'] },
      skills: { '*': 'enabled' },
    },
  })

  writeSkill({
    name: 'team-skill',
    relativePath: 'skills/team-skill',
    root: repoRoot,
  })

  // User-config source
  fs.mkdirSync('/home/agent/my-skills/task-skill', { recursive: true })
  fs.writeFileSync(
    '/home/agent/my-skills/task-skill/SKILL.md',
    [
      '---',
      'name: task-skill',
      'description: A personal skill.',
      '---',
      '',
      'Personal skill body.',
      '',
    ].join('\n'),
  )

  const result = generateWithInventory({
    ...options,
    sources: { global: ['/home/agent/my-skills'] },
  })

  executePlans(result)

  const names = result.lock.map((e: SkillLockEntry) => e.name).sort()

  expect(names).toContain('task-skill')
  expect(names).toContain('team-skill')
})

test('source glob resolves matching directories', () => {
  const { options, repoRoot } = createSkillWorkspace({
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'frontend', github: 'example-org/frontend' },
      { name: 'services', github: 'example-org/services' },
    ],
    policy: {
      sources: { global: ['*/skills'] },
      skills: { '*': 'enabled' },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend/skills/web-only'), {
    recursive: true,
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'services/skills/backend-only'), {
    recursive: true,
  })
  writeSkill({
    name: 'web-only',
    relativePath: 'frontend/skills/web-only',
    root: repoRoot,
  })
  writeSkill({
    name: 'backend-only',
    relativePath: 'services/skills/backend-only',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)

  const names = result.lock.map((e: SkillLockEntry) => e.name).sort()

  expect(names).toEqual(['backend-only', 'web-only'])
  // Global skills are linked into the runtime surface.
  expect(
    result.lock.every((e: SkillLockEntry) => e.materialization === 'copied'),
  ).toBe(true)
})

test('source roots discover nested skill packages recursively', () => {
  const { options, repoRoot } = createSkillWorkspace({
    policy: {
      sources: { global: ['skills'], scoped: ['*/.agents/skills'] },
      skills: { '*': 'enabled' },
    },
  })

  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  writeSkill({
    name: 'project-ai-instruction-writing',
    relativePath: 'skills/project/ai/instruction-writing',
    root: repoRoot,
  })
  writeSkill({
    name: 'vercel-react-best-practices',
    relativePath: 'frontend/.agents/skills/vercel/react-best-practices',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  executePlans(result)

  expect(result.lock).toEqual([
    expect.objectContaining({
      materialization: 'proxied',
      name: 'frontend-vercel-react-best-practices',
      sourcePath: 'frontend/.agents/skills/vercel/react-best-practices',
    }),
    expect.objectContaining({
      materialization: 'copied',
      name: 'project-ai-instruction-writing',
      sourcePath: 'skills/project/ai/instruction-writing',
    }),
  ])
})

test('user * wildcard overrides base skill preferences entirely', () => {
  const { options, repoRoot } = createSkillWorkspace({
    repos: [
      { name: 'workspace', github: 'example-org/workspace' },
      { name: 'frontend', github: 'example-org/frontend' },
    ],
  })

  // Base disables pr skills with a scoped wildcard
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

  const result = generateWithInventory(options)

  executePlans(result)
  expect(result.diagnostics.filter((d) => d.severity === 'warning')).toEqual([])

  const prEntry = result.lock.find(
    (e: SkillLockEntry) => e.name === 'frontend-pr',
  )

  expect(prEntry).toBeDefined()
  // The user's * enabled should win — pr skill should be enabled
  expect(prEntry!.enabled).toBe(true)
})

test('base skills apply when user does not declare * wildcard', () => {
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

  options.skills = { 'base/**': 'disabled' }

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

  const result = generateWithInventory(options)

  executePlans(result)

  const prEntry = result.lock.find(
    (e: SkillLockEntry) => e.name === 'frontend-pr',
  )

  expect(prEntry).toBeDefined()
  // The base's */.agents/skills/pr disabled should still apply
  expect(prEntry!.enabled).toBe(false)
})

test('runtime packages get ownership ledger entries with kind-specific proofs', () => {
  const { options, repoRoot } = createSkillWorkspace({
    userSkills: { '*': 'enabled' },
  })

  writeSkill({
    name: 'project-pr',
    relativePath: 'skills/project-pr',
    root: repoRoot,
  })
  fs.mkdirSync(path.posix.join(repoRoot, 'frontend'), { recursive: true })
  writeSkill({
    name: 'customer-facing',
    relativePath: 'frontend/.agents/skills/customer-facing',
    root: repoRoot,
  })

  const result = generateWithInventory(options)

  // A copied (global) package proves ownership by its complete package hash; a proxied
  // (scoped) package proves it by the generated SKILL.md content hash.
  expect(result.runtime.ledger).toEqual(
    expect.arrayContaining([
      {
        id: 'skill:project-pr',
        path: '.agents/skills/project-pr',
        kind: 'package',
        packageSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      {
        id: 'skill:frontend-customer-facing',
        path: '.agents/skills/frontend-customer-facing/SKILL.md',
        kind: 'file',
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ]),
  )
})
