import path from 'node:path'
import fs from 'node:fs'

function writeJson({ data, filePath }: { data: unknown; filePath: string }): void {
  fs.mkdirSync(path.posix.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`)
}

function writeSkill({
  name,
  options = {},
  relativePath,
  root,
}: {
  name: string
  options?: { body?: string; description?: string }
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
      '---',
      '',
      options.body === undefined ? 'Test skill body.' : options.body,
      '',
    ].join('\n'),
  )
}

type CreateSkillWorkspaceOptions = {
  policy?: unknown
  repos?: Array<{ github: string; name: string }>
  requiredRepos?: string[]
  userSkills?: Record<string, unknown>
}

function createSkillWorkspace(options: CreateSkillWorkspaceOptions = {}) {
  const repoRoot = '/workspace'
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
    filePath: path.posix.join(repoRoot, '.acme-workspace/workspace.json'),
  })

  writeJson({
    data: options.policy || {
      schemaVersion: 1,
      include: [],
      exclude: [],
      defaults: { '*': true },
      overrides: {},
    },
    filePath: path.posix.join(repoRoot, '.acme-workspace/workspace-skills.json'),
  })

  writeJson({ data: {
    $schema: '.acme-workspace/schemas/skills.schema.json',
    skills: { '*': true },
  }, filePath: path.posix.join(repoRoot, 'skills.example.json') })

  writeJson({ data: {
    $schema: '.acme-workspace/schemas/skills.schema.json',
    skills: options.userSkills || { '*': true },
  }, filePath: path.posix.join(repoRoot, 'skills.json') })

  writeJson({
    data: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
    },
    filePath: path.posix.join(repoRoot, '.acme-workspace/features/skill-discovery/workspace-skills.schema.json'),
  })

  return { repoRoot }
}

function captureConsoleError<T>(callback: () => T): { messages: string[]; result: T } {
  const originalError = console.error
  const messages: string[] = []
  console.error = (message) => {
    messages.push(String(message))
  }

  try {
    const result = callback()
    return { result, messages }
  } finally {
    console.error = originalError
  }
}

export {
  captureConsoleError,
  createSkillWorkspace,
  writeJson,
  writeSkill,
}
