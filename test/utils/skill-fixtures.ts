import path from 'node:path'
import fs from 'node:fs'

import type { SkillGeneratorOptions } from '../../src/skills/generate-skills.ts'
import { materializeArtifacts } from '../../src/artifacts/materialize.ts'
import { materializeManagedPackages } from '../../src/skills/runtime-artifacts.ts'
import type { SkillRuntimePlan } from '../../src/skills/runtime-artifacts.ts'
import { loadInheritedConfig } from '../../src/declared-config.ts'

/** The base config every skill workspace fixture extends, relative to its root. */
const skillBaseConfigPath = './agentplan.default.json'

type GenerateResult = {
  runtime: SkillRuntimePlan
}

function writeJson({
  data,
  filePath,
}: {
  data: unknown
  filePath: string
}): void {
  fs.mkdirSync(path.posix.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`)
}

function writeText({
  filePath,
  text,
}: {
  filePath: string
  text: string
}): void {
  fs.mkdirSync(path.posix.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, text)
}

function writeSkill({
  name,
  options = {},
  relativePath,
  root,
}: {
  name: string
  options?: { body?: string; description?: string; skillsets?: string[] }
  relativePath: string
  root: string
}): void {
  const skillFile = path.posix.join(root, relativePath, 'SKILL.md')

  fs.mkdirSync(path.posix.dirname(skillFile), { recursive: true })
  fs.writeFileSync(
    skillFile,
    [
      '---',
      `name: ${name}`,
      `description: ${options.description || `${name} test skill.`}`,
      ...(options.skillsets?.length
        ? [`skillsets: [${options.skillsets.join(', ')}]`]
        : []),
      '---',
      '',
      options.body === undefined ? 'Test skill body.' : options.body,
      '',
    ].join('\n'),
  )
}

type CreateSkillWorkspaceOptions = {
  /**
   * Base-level policy written to the extends file. Provides default sources
   * and skill preferences that the generator merges before user overrides.
   * `sources` is written as the base's `sources.skills`.
   */
  policy?: {
    sources?: unknown
    skills?: Record<string, unknown>
    [key: string]: unknown
  }
  repos?: Array<{ github: string; name: string }>
  requiredRepos?: string[]
  /** User-level skill preference overrides, merged on top of policy.skills. */
  userSkills?: Record<string, unknown>
  /** Extra user-level sources (added on top of base sources). */
  userSources?: {
    global?: string[]
    scoped?: string[]
  }
}

type SkillPreferenceValue = 'disabled' | 'enabled' | `file:${string}`

/**
 * Sets up an in-memory workspace with a base config file and returns
 * typed `GeneratorOptions` ready to pass to `generateSkills()`.
 *
 * The base config (written to disk for `extends` resolution) provides default
 * sources and skill preferences. User-level overrides come through
 * `userSkills` and `userSources`, mirroring the real agentplan architecture
 * where the user config extends a shared base.
 */
function createSkillWorkspace(options: CreateSkillWorkspaceOptions = {}) {
  const repoRoot = '/workspace'
  const defaultPolicy = {
    sources: {
      global: ['skills'],
      scoped: ['*/.agents/skills'],
    },
    skills: {},
  }

  const configPolicy = options.policy || defaultPolicy
  const repos = options.repos || [
    { name: 'workspace', github: 'example-org/workspace' },
    { name: 'frontend', github: 'example-org/frontend' },
  ]

  writeJson({
    data: {
      repos,
      required_workspace_repos: options.requiredRepos || [],
      recommended_new_workspace_repos: [],
    },
    filePath: path.posix.join(repoRoot, '.workspace/repos.json'),
  })

  // Write the base config that the generator reads via `extends`.
  // This provides default sources and skill preferences.
  const { sources: skillSources, ...basePolicy } = configPolicy

  writeJson({
    data:
      skillSources === undefined
        ? basePolicy
        : { ...basePolicy, sources: { skills: skillSources } },
    filePath: path.posix.join(repoRoot, skillBaseConfigPath),
  })

  // Build GeneratorOptions: user-level fields plus the base layer the command
  // would load from `extends`.
  const generatorOptions: SkillGeneratorOptions = {
    rootDir: repoRoot,
    sources: options.userSources,
    skills: {
      ...(options.userSkills as Record<string, SkillPreferenceValue>),
    },
    inherited: loadInheritedConfig(repoRoot, skillBaseConfigPath),
  }

  return { options: generatorOptions, repoRoot }
}

function executePlans(result: GenerateResult, rootDir = '/workspace'): void {
  // Mirror applySkillRuntime exactly: packages, then the engine ops.
  materializeManagedPackages({
    rootDir,
    writes: result.runtime.packageWrites,
    removals: result.runtime.packageRemovals,
  })
  materializeArtifacts({ operations: result.runtime.operations, rootDir })
}

export {
  createSkillWorkspace,
  executePlans,
  skillBaseConfigPath,
  writeJson,
  writeSkill,
  writeText,
}
