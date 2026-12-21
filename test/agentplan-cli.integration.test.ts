import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'

import { GENERATED_HEADER } from '../src/instructions.ts'
import { isCaseInsensitiveFilesystem } from '../src/paths.ts'

const workspaceRoot = fileURLToPath(new URL('..', import.meta.url))
const agentplanCliPath = path.join(workspaceRoot, 'cli.ts')
const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

function runAgentplanCli(args: string[], cwd = workspaceRoot) {
  return childProcess.spawnSync('node', [agentplanCliPath, ...args], {
    cwd,
    encoding: 'utf8',
  })
}

/**
 * Creates a minimal workspace with enough structure for agentplan commands
 * to succeed. Returns the temp root path.
 */
function makeMinimalWorkspace(options?: {
  agentplanConfig?: Record<string, unknown>
  baseConfig?: Record<string, unknown>
  sourceFiles?: Record<string, string>
}): string {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'project-cli-'))

  tempRoots.push(tempRoot)

  fs.mkdirSync(path.join(tempRoot, '.workspace'), { recursive: true })

  const baseConfig = options?.baseConfig || {
    sources: { skills: { global: [], scoped: [] } },
    skills: { '*': 'enabled' },
  }

  fs.writeFileSync(
    path.join(tempRoot, './agentplan.default.json'),
    JSON.stringify(baseConfig, null, 2),
  )

  const agentplanConfig = options?.agentplanConfig || {
    $schema: './agentplan.schema.json',
    extends: './agentplan.default.json',
    sources: { instructions: [], skills: { global: [], scoped: [] } },
    skills: {},
    harnesses: {},
  }

  fs.writeFileSync(
    path.join(tempRoot, 'agentplan.jsonc'),
    JSON.stringify(agentplanConfig, null, 2),
  )

  // Minimal source files for instruction generation
  fs.writeFileSync(path.join(tempRoot, 'AGENTS.base.md'), '# Base\n')
  fs.writeFileSync(path.join(tempRoot, 'AGENTS.user.md'), '# User\n')

  for (const [filePath, content] of Object.entries(
    options?.sourceFiles || {},
  )) {
    const fullPath = path.join(tempRoot, filePath)

    fs.mkdirSync(path.dirname(fullPath), { recursive: true })
    fs.writeFileSync(fullPath, content)
  }

  return tempRoot
}

describe('top-level commands', () => {
  test('help prints usage and exits successfully', () => {
    const result = runAgentplanCli(['help'])

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Usage: agentplan <command> [options]')
    expect(result.stdout).toContain('generate')
    expect(result.stdout).toContain('doctor')
    expect(result.stdout).toContain('list')
    expect(result.stdout).toContain('skills')
    expect(result.stdout).toContain('agentplan docs <topic>')
  })

  test('--help flag prints usage', () => {
    const result = runAgentplanCli(['--help'])

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Usage: agentplan <command> [options]')
  })

  test('lists guides and prints the requested Markdown from outside the checkout', () => {
    const workspace = makeMinimalWorkspace({ agentplanConfig: {} })
    const index = runAgentplanCli(['docs'], workspace)

    expect(index.status).toBe(0)
    expect(index.stdout).toContain('agentplan docs <topic>')
    expect(index.stdout).toContain('instructions')

    const result = runAgentplanCli(['docs', 'instructions'], workspace)

    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(
      fs.readFileSync(
        path.join(workspaceRoot, 'docs', 'instructions.md'),
        'utf8',
      ),
    )
  })

  test('rejects paths as guide topics', () => {
    const result = runAgentplanCli(['docs', '../README'])

    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain("Unknown guide '../README'")
  })

  test('unknown command prints help and exits 1', () => {
    const result = runAgentplanCli(['nonsense'])

    expect(result.status).toBe(1)
    expect(result.stdout).toContain('Usage: agentplan <command> [options]')
  })

  test('no command prints help and exits 1', () => {
    const result = runAgentplanCli([])

    expect(result.status).toBe(1)
    expect(result.stdout).toContain('Usage: agentplan <command> [options]')
  })

  test('generate writes AGENTS.md, lock, and schema', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          instructions: ['AGENTS.base.md', 'AGENTS.user.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
    })

    const result = runAgentplanCli(
      ['generate', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(result.status).toBe(0)
    expect(fs.existsSync(path.join(tempRoot, 'AGENTS.md'))).toBe(true)
    expect(fs.existsSync(path.join(tempRoot, 'agentplan.lock.json'))).toBe(true)
    expect(fs.existsSync(path.join(tempRoot, 'agentplan.schema.json'))).toBe(
      true,
    )

    const agents = fs.readFileSync(path.join(tempRoot, 'AGENTS.md'), 'utf8')

    expect(agents).toContain('# Base')
    expect(agents).toContain('# User')

    const lock = JSON.parse(
      fs.readFileSync(path.join(tempRoot, 'agentplan.lock.json'), 'utf8'),
    )

    expect(lock.schemaVersion).toBe(2)
    expect(lock.instructions).toBeDefined()
    expect(lock.harnesses).toBeUndefined()
  })

  test('generate --dry-run does not write files', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          instructions: ['AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
    })

    const result = runAgentplanCli(
      [
        'generate',
        '--dry-run',
        '--config',
        path.join(tempRoot, 'agentplan.jsonc'),
      ],
      tempRoot,
    )

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Dry run complete')
    expect(fs.existsSync(path.join(tempRoot, 'AGENTS.md'))).toBe(false)
  })

  test('verify succeeds after generate', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          instructions: ['AGENTS.base.md', 'AGENTS.user.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
    })

    const genResult = runAgentplanCli(
      ['generate', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(genResult.status).toBe(0)

    const doctorResult = runAgentplanCli(
      ['doctor', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(doctorResult.status).toBe(0)
  })

  test('generate resolves AGENTS.*.md glob pattern in instruction sources', () => {
    const tempRoot = makeMinimalWorkspace({
      baseConfig: {
        sources: {
          instructions: ['AGENTS.base.md', 'AGENTS.*.md'],
        },
        skills: { '*': 'enabled' },
      },
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: { instructions: [], skills: { global: [], scoped: [] } },
        skills: {},
        harnesses: {},
      },
      sourceFiles: {
        'AGENTS.role.md': '# Role\n\nThe user is a backend engineer.\n',
        'AGENTS.user.md': '# User Preferences\n\nBe terse.\n',
      },
    })

    const result = runAgentplanCli(
      ['generate', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(result.status).toBe(0)
    const agents = fs.readFileSync(path.join(tempRoot, 'AGENTS.md'), 'utf8')

    expect(agents).toContain('# Base')
    expect(agents).toContain('# Role')
    expect(agents).toContain('# User Preferences')
    // Deterministic three-layer order: base → role → user
    expect(agents.indexOf('# Base')).toBeLessThan(agents.indexOf('# Role'))
    expect(agents.indexOf('# Role')).toBeLessThan(
      agents.indexOf('# User Preferences'),
    )
  })

  test('generate with AGENTS.*.md glob skips missing optional files gracefully', () => {
    const tempRoot = makeMinimalWorkspace({
      baseConfig: {
        sources: {
          instructions: ['AGENTS.base.md', 'AGENTS.*.md'],
        },
        skills: { '*': 'enabled' },
      },
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: { instructions: [], skills: { global: [], scoped: [] } },
        skills: {},
        harnesses: {},
      },
    })

    // No AGENTS.*.md files exist at all — only AGENTS.user.md from makeMinimalWorkspace
    // Remove it to test the zero-match case
    fs.unlinkSync(path.join(tempRoot, 'AGENTS.user.md'))

    const result = runAgentplanCli(
      ['generate', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(result.status).toBe(0)
    const agents = fs.readFileSync(path.join(tempRoot, 'AGENTS.md'), 'utf8')

    expect(agents).toContain('# Base')
    expect(agents).not.toContain('# User')
  })

  test('generate with AGENTS.*.md glob deduplicates across patterns', () => {
    const tempRoot = makeMinimalWorkspace({
      baseConfig: {
        sources: {
          instructions: ['AGENTS.base.md', 'AGENTS.*.md'],
        },
        skills: { '*': 'enabled' },
      },
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          // User config also explicitly lists AGENTS.user.md
          instructions: ['AGENTS.user.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
      sourceFiles: {
        'AGENTS.role.md': '# Role\n',
      },
    })

    const result = runAgentplanCli(
      ['generate', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(result.status).toBe(0)
    const agents = fs.readFileSync(path.join(tempRoot, 'AGENTS.md'), 'utf8')
    // AGENTS.user.md should appear only once despite matching both glob and literal
    const userMatches = agents.match(/<!-- Source: AGENTS\.user\.md -->/g)

    expect(userMatches).toHaveLength(1)
    // AGENTS.role.md should also appear exactly once
    const roleMatches = agents.match(/<!-- Source: AGENTS\.role\.md -->/g)

    expect(roleMatches).toHaveLength(1)
  })

  test('verify fails when AGENTS.md is missing', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          instructions: ['AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
    })

    const result = runAgentplanCli(
      ['doctor', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(result.status).toBe(1)
  })

  test('verify reports errors for corrupted lock file instead of silently passing', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          instructions: ['AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
    })

    // Generate valid state first.
    runAgentplanCli(
      ['generate', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    // Corrupt the lock file.
    fs.writeFileSync(
      path.join(tempRoot, 'agentplan.lock.json'),
      '{{{invalid json',
    )

    const result = runAgentplanCli(
      ['doctor', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    // The verifier detects the parse failure rather than treating the lock as
    // missing. The instructions doctor owns lock reading now (the skills doctor
    // recomputes from sources and never reads the lock), so a corrupt lock is a
    // hard error, not a warning.
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('invalid JSON in agentplan.lock.json')
  })

  test('list returns lock contents after generate', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          instructions: ['AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
    })

    runAgentplanCli(
      ['generate', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    const result = runAgentplanCli(
      ['list', '--json', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(result.status).toBe(0)
    const output = JSON.parse(result.stdout)

    expect(output.sources).toBeDefined()
    expect(output.harnesses).toBeDefined()
  })

  test('bridge-only instructions stay bridge-only across generate, list, doctor, and clean', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        sources: {
          instructions: [
            'shared.md',
            { include: 'claude-overlay.md', harnesses: ['claude-code'] },
          ],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: { 'claude-code': 'enabled' },
      },
      sourceFiles: {
        'shared.md': '# Shared\n',
        'claude-overlay.md': '# Claude only\n',
      },
    })

    const configPath = path.join(tempRoot, 'agentplan.jsonc')

    const generated = runAgentplanCli(
      ['generate', '--config', configPath],
      tempRoot,
    )

    expect(generated.status).toBe(0)
    const canonical = fs.readFileSync(path.join(tempRoot, 'AGENTS.md'), 'utf8')
    const claude = fs.readFileSync(path.join(tempRoot, 'CLAUDE.md'), 'utf8')

    expect(canonical).toContain('# Shared')
    expect(canonical).not.toContain('# Claude only')
    expect(claude).toContain('# Shared')
    expect(claude).toContain('# Claude only')

    const listed = runAgentplanCli(
      ['list', '--text', '--config', configPath],
      tempRoot,
    )

    expect(listed.status).toBe(0)
    expect(listed.stdout).toContain('AUDIENCE')
    expect(listed.stdout).toMatch(/claude-overlay\.md\s+user\s+claude-code/)

    const healthy = runAgentplanCli(
      ['doctor', '--config', configPath],
      tempRoot,
    )

    expect(healthy.status).toBe(0)

    fs.writeFileSync(path.join(tempRoot, 'claude-overlay.md'), '# Changed\n')
    const stale = runAgentplanCli(['doctor', '--config', configPath], tempRoot)

    expect(stale.status).toBe(1)
    expect(stale.stderr).toContain('stale managed artifact CLAUDE.md')

    const cleaned = runAgentplanCli(['clean', '--config', configPath], tempRoot)

    expect(cleaned.status).toBe(0)
    for (const artifact of [
      'AGENTS.md',
      'CLAUDE.md',
      'agentplan.lock.json',
      'agentplan.schema.json',
    ]) {
      expect(fs.existsSync(path.join(tempRoot, artifact))).toBe(false)
    }
  })

  test.each([
    {
      audience: 'every output',
      exclusion: { exclude: './docs/startup.md' },
      includedElsewhere: false,
      excludesTransient: false,
    },
    {
      audience: 'every output with grouped patterns',
      exclusion: { exclude: ['./docs/**/startup*.md', 'docs/transient.md'] },
      includedElsewhere: false,
      excludesTransient: true,
    },
    {
      audience: 'Claude only',
      exclusion: {
        exclude: './docs/**/startup*.md',
        harnesses: ['claude-code'],
      },
      includedElsewhere: true,
      excludesTransient: false,
    },
  ])(
    'excludes an inherited file from $audience even when a local glob includes it',
    ({ exclusion, includedElsewhere, excludesTransient }) => {
      const tempRoot = makeMinimalWorkspace({
        baseConfig: {
          sources: {
            instructions: [{ include: ['AGENTS.base.md', 'docs/**/*.md'] }],
          },
          skills: {},
        },
        agentplanConfig: {
          extends: './agentplan.default.json',
          sources: {
            instructions: [exclusion, 'docs/startup.md', './docs/shared.md'],
          },
          harnesses: { 'claude-code': 'enabled', gemini: 'enabled' },
        },
        sourceFiles: {
          'docs/startup.md': '# Start a session\n',
          'docs/shared.md': '# Shared rules\n',
          'docs/transient.md': '# Transient rules\n',
        },
      })

      const generated = runAgentplanCli(['generate'], tempRoot)
      expect(generated.status, generated.stderr).toBe(0)

      for (const [artifact, includesStartup] of [
        ['AGENTS.md', includedElsewhere],
        ['CLAUDE.md', false],
        ['GEMINI.md', includedElsewhere],
      ] as const) {
        const content = fs.readFileSync(path.join(tempRoot, artifact), 'utf8')
        expect(content).toContain('# Base')
        expect(content.match(/# Shared rules/g)).toHaveLength(1)
        expect(content.includes('# Transient rules')).toBe(!excludesTransient)
        expect(content.indexOf('# Base')).toBeLessThan(
          content.indexOf('# Shared rules'),
        )
        expect(content.includes('# Start a session')).toBe(includesStartup)
      }

      const healthy = runAgentplanCli(['doctor'], tempRoot)
      expect(healthy.status, healthy.stderr).toBe(0)
    },
  )

  test('list fails when lock is missing', () => {
    const tempRoot = makeMinimalWorkspace()

    const result = runAgentplanCli(
      ['list', '--json', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('agentplan.lock.json')
  })
})

describe('agentplan skills subcommands', () => {
  test('skills help prints usage and exits successfully', () => {
    const result = runAgentplanCli(['skills', 'help'])

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Usage: agentplan <command> [options]')
    expect(result.stdout).toContain('skills generate')
    expect(result.stdout).toContain('skills doctor')
    expect(result.stdout).toContain('skills list')
  })

  test('skills unknown subcommand suggests the closest name and exits 1', () => {
    const result = runAgentplanCli(['skills', 'disabl'])

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "Unknown skills subcommand 'disabl'. Did you mean 'disable'?",
    )
    expect(result.stdout).toContain(
      'Usage: agentplan skills <subcommand> [options]',
    )
  })

  test('skills generate writes the ledger and schema but no skills snapshot on the lock', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          instructions: ['AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
    })

    // First generate instructions to create lock + schema
    runAgentplanCli(
      ['generate', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    // Then skills generate should merge into existing lock
    const result = runAgentplanCli(
      [
        'skills',
        'generate',
        '--config',
        path.join(tempRoot, 'agentplan.jsonc'),
      ],
      tempRoot,
    )

    expect(result.status).toBe(0)
    const lock = JSON.parse(
      fs.readFileSync(path.join(tempRoot, 'agentplan.lock.json'), 'utf8'),
    )

    // The persisted lock's only state is the unified ownership ledger. There is
    // no per-surface `skills` snapshot; list/doctor recompute the inventory.
    expect(lock.skills).toBeUndefined()
    expect(Array.isArray(lock.artifacts)).toBe(true)
    expect(lock.schemaVersion).toBe(2)
  })

  test('skills doctor succeeds after full generate', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          instructions: ['AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
    })

    runAgentplanCli(
      ['generate', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    const result = runAgentplanCli(
      ['skills', 'doctor', '--config', path.join(tempRoot, 'agentplan.jsonc')],
      tempRoot,
    )

    expect(result.status).toBe(0)
  })

  test('skills sources prints resolved source paths', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        sources: {
          instructions: ['AGENTS.base.md'],
          skills: { global: ['./test-skills'], scoped: [] },
        },
        skills: {},
        harnesses: {},
      },
    })

    fs.mkdirSync(path.join(tempRoot, 'test-skills'), { recursive: true })

    const result = runAgentplanCli(
      [
        'skills',
        'sources',
        '--json',
        '--config',
        path.join(tempRoot, 'agentplan.jsonc'),
      ],
      tempRoot,
    )

    expect(result.status).toBe(0)
    const output = JSON.parse(result.stdout)

    expect(output.sources).toBeDefined()
    expect(Array.isArray(output.sources)).toBe(true)
  })

  test('skills list rejects conflicting filters', () => {
    const conflictingFilters = runAgentplanCli([
      'skills',
      'list',
      '--enabled',
      '--disabled',
    ])

    expect(conflictingFilters.status).toBe(1)
    expect(conflictingFilters.stderr).toContain(
      'Use only one of --enabled or --disabled',
    )
  })

  test('skills list rejects conflicting format flags', () => {
    const conflictingFormats = runAgentplanCli([
      'skills',
      'list',
      '--json',
      '--text',
    ])

    expect(conflictingFormats.status).toBe(1)
    expect(conflictingFormats.stderr).toContain(
      'Use only one of --json or --text',
    )
  })

  test('skills list finds config by walking up from cwd', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'project-cli-root-'))

    tempRoots.push(tempRoot)
    const nestedDir = path.join(tempRoot, 'frontend/packages/example')

    fs.mkdirSync(path.join(tempRoot, '.workspace'), { recursive: true })
    fs.mkdirSync(nestedDir, { recursive: true })
    fs.writeFileSync(
      path.join(tempRoot, 'agentplan.jsonc'),
      '{ "skills": {} }\n',
    )

    const result = runAgentplanCli(['skills', 'list'], nestedDir)

    // The config is found by walking up from the nested cwd; list recomputes
    // from it. With no declared sources it resolves an empty inventory (exit 0),
    // not an error — "config present, zero skills" is a valid state.
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ total: 0, enabled: 0 })
  })

  test('skills enable writes preference to config', () => {
    const tempRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-cli-skills-'),
    )

    tempRoots.push(tempRoot)
    fs.writeFileSync(
      path.join(tempRoot, 'agentplan.jsonc'),
      '{\n  "skills": {}\n}\n',
    )

    const enableResult = runAgentplanCli(
      ['skills', 'enable', 'frontend-pr'],
      tempRoot,
    )

    expect(enableResult.status).toBe(0)
    expect(
      fs.readFileSync(path.join(tempRoot, 'agentplan.jsonc'), 'utf8'),
    ).toContain('"frontend-pr": "enabled"')
  })

  test('skills disable writes preference to config', () => {
    const tempRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'project-cli-skills-'),
    )

    tempRoots.push(tempRoot)
    fs.writeFileSync(
      path.join(tempRoot, 'agentplan.jsonc'),
      '{\n  "skills": {}\n}\n',
    )

    const result = runAgentplanCli(
      ['skills', 'disable', 'frontend-pr'],
      tempRoot,
    )

    expect(result.status).toBe(0)
    expect(
      fs.readFileSync(path.join(tempRoot, 'agentplan.jsonc'), 'utf8'),
    ).toContain('"frontend-pr": "disabled"')
  })

  test('skills enable without key prints usage and exits 1', () => {
    const result = runAgentplanCli(['skills', 'enable'])

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Usage: agentplan skills enable')
  })

  test('skills generate fails with missing config', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'project-cli-'))

    tempRoots.push(tempRoot)

    const result = runAgentplanCli(
      [
        'skills',
        'generate',
        '--config',
        path.join(tempRoot, 'nonexistent.jsonc'),
      ],
      tempRoot,
    )

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Config not found')
  })
})

/**
 * Creates a workspace with Claude Code enabled and generates it once, so
 * AGENTS.md and CLAUDE.md are recorded in the lock.
 */
function makeGeneratedInstructionWorkspace() {
  const root = makeMinimalWorkspace({
    agentplanConfig: {
      sources: { instructions: ['AGENTS.base.md'] },
      harnesses: { 'claude-code': 'enabled' },
    },
  })
  expect(runAgentplanCli(['generate'], root).status).toBe(0)

  return root
}

test('an edited instruction file makes generate incomplete until it is resolved', () => {
  const root = makeGeneratedInstructionWorkspace()
  const claudePath = path.join(root, 'CLAUDE.md')
  const edited = `${fs.readFileSync(claudePath, 'utf8')}\nMy notes\n`
  fs.writeFileSync(claudePath, edited)
  fs.writeFileSync(path.join(root, 'AGENTS.base.md'), '# Updated base\n')

  const preview = runAgentplanCli(['generate', '--dry-run'], root)
  expect(preview.status).toBe(1)
  expect(preview.stdout).toContain('Dry run found blocked updates.')
  expect(preview.stdout).not.toMatch(/CLAUDE\.md/)

  const blocked = runAgentplanCli(['generate'], root)
  expect(blocked.status).toBe(1)
  expect(blocked.stdout).toContain('Generate incomplete.')
  expect(blocked.stderr).toContain('Preserving existing CLAUDE.md')
  expect(fs.readFileSync(claudePath, 'utf8')).toBe(edited)
  expect(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toContain(
    '# Updated base',
  )

  fs.rmSync(claudePath)
  const resolved = runAgentplanCli(['generate'], root)
  expect(resolved.status).toBe(0)
  expect(resolved.stdout).toContain('Generate complete.')
  expect(fs.readFileSync(claudePath, 'utf8')).toContain('# Updated base')
})

test('replacing a recorded CLAUDE.md with a symlink hands it to the user', () => {
  const root = makeGeneratedInstructionWorkspace()
  const claudePath = path.join(root, 'CLAUDE.md')
  fs.rmSync(claudePath)
  fs.symlinkSync('AGENTS.md', claudePath)

  const takeover = runAgentplanCli(['generate'], root)
  expect(takeover.status).toBe(0)
  expect(takeover.stderr).toContain('stopped managing it')

  const settled = runAgentplanCli(['generate'], root)
  expect(settled.status).toBe(0)
  expect(settled.stdout).toContain('No changes.')
  expect(settled.stderr).not.toContain('CLAUDE.md')
  expect(fs.lstatSync(claudePath).isSymbolicLink()).toBe(true)
})

test('a user-owned CLAUDE.md symlink leaves generate complete and settled', () => {
  const root = makeMinimalWorkspace({
    agentplanConfig: {
      sources: { instructions: ['AGENTS.base.md'] },
      harnesses: { 'claude-code': 'enabled' },
    },
  })
  fs.symlinkSync('AGENTS.md', path.join(root, 'CLAUDE.md'))

  expect(runAgentplanCli(['generate'], root).status).toBe(0)
  const second = runAgentplanCli(['generate'], root)

  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')
  expect(second.stderr).not.toContain('CLAUDE.md')
  expect(fs.lstatSync(path.join(root, 'CLAUDE.md')).isSymbolicLink()).toBe(true)
})

function makePreservedSkillWorkspace() {
  const root = makeMinimalWorkspace({
    agentplanConfig: {
      sources: { instructions: [], skills: { global: ['skills'], scoped: [] } },
      skills: { '*': 'enabled' },
      harnesses: {},
    },
    sourceFiles: {
      'skills/demo/SKILL.md':
        '---\nname: demo\ndescription: Demo skill\n---\nOriginal body.\n',
      'skills/sibling/SKILL.md':
        '---\nname: sibling\ndescription: Sibling skill\n---\nSibling body.\n',
    },
  })

  expect(runAgentplanCli(['generate'], root).status).toBe(0)
  const runtime = path.join(root, '.agents/skills/demo')

  fs.mkdirSync(path.join(runtime, 'scripts/node_modules/.bin'), {
    recursive: true,
  })
  fs.writeFileSync(
    path.join(runtime, 'scripts/node_modules/tool.js'),
    'installed dependency',
  )
  fs.symlinkSync(
    '../tool.js',
    path.join(runtime, 'scripts/node_modules/.bin/tool'),
  )
  fs.writeFileSync(
    path.join(root, 'skills/demo/SKILL.md'),
    '---\nname: demo\ndescription: Demo skill\n---\nUpdated body.\n',
  )

  return { root, runtime }
}

test('generation and both doctors explain preserved skills even after their lock entry is dropped', () => {
  const { root, runtime } = makePreservedSkillWorkspace()

  for (const command of [
    ['skills', 'generate', '--dry-run'],
    ['skills', 'generate'],
    ['generate'],
  ]) {
    const result = runAgentplanCli(command, root)

    expect(result.status).toBe(1)

    if (command.includes('--dry-run')) {
      expect(result.stdout).toContain('Dry run found blocked updates.')
    } else {
      expect(result.stdout).toContain('Generate incomplete.')
      expect(result.stdout).not.toContain('Generate complete.')
    }
    expect(result.stderr).toContain('Cannot update .agents/skills/demo')
    expect(result.stderr).toContain('installed dependencies')
    expect(result.stderr).toContain('agentplan skills repair demo')
    expect(fs.readFileSync(path.join(runtime, 'SKILL.md'), 'utf8')).toContain(
      'Original body.',
    )
  }

  for (const command of [['doctor'], ['skills', 'doctor']]) {
    const result = runAgentplanCli(command, root)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Cannot update .agents/skills/demo')
    expect(result.stderr).toContain('agentplan skills repair demo')
    expect(result.stderr).not.toContain('All checks passed')
  }

  const listed = runAgentplanCli(['skills', 'list', '--text'], root)

  expect(listed.stdout).toContain('Reason: Cannot update .agents/skills/demo')
  expect(listed.stdout).toContain('NEXT: agentplan skills repair demo')
})

test.each([false, true])(
  'blocked generation reports failure in JSON and preserves files (dry run: %s)',
  (dryRun) => {
    const { root, runtime } = makePreservedSkillWorkspace()
    const siblingSource = path.join(root, 'skills/sibling/SKILL.md')
    const siblingRuntime = path.join(root, '.agents/skills/sibling/SKILL.md')
    fs.appendFileSync(siblingSource, 'Sibling update.\n')

    const result = runAgentplanCli(
      ['generate', '--json', ...(dryRun ? ['--dry-run'] : [])],
      root,
    )

    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout).incomplete).toBe(true)
    expect(fs.readFileSync(path.join(runtime, 'SKILL.md'), 'utf8')).toContain(
      'Original body.',
    )
    expect(
      fs.readFileSync(
        path.join(runtime, 'scripts/node_modules/tool.js'),
        'utf8',
      ),
    ).toBe('installed dependency')
    expect(
      fs.readFileSync(siblingRuntime, 'utf8').includes('Sibling update.'),
    ).toBe(!dryRun)
  },
)

test('repair previews without writes and preserves the whole original package before regeneration', () => {
  const { root, runtime } = makePreservedSkillWorkspace()
  const sibling = fs.readFileSync(
    path.join(root, '.agents/skills/sibling/SKILL.md'),
    'utf8',
  )

  const preview = runAgentplanCli(
    ['skills', 'repair', 'demo', '--dry-run'],
    root,
  )

  expect(preview.status).toBe(0)
  expect(preview.stdout).toContain('No files were changed')
  expect(fs.existsSync(path.join(root, '.agentplan/skill-backups'))).toBe(false)
  expect(fs.readFileSync(path.join(runtime, 'SKILL.md'), 'utf8')).toContain(
    'Original body.',
  )

  const repaired = runAgentplanCli(['skills', 'repair', 'demo'], root)

  expect(repaired.status, repaired.stderr).toBe(0)
  const backup = repaired.stdout.match(/^Backup: (.+)$/m)?.[1]

  expect(backup).toBeTruthy()
  expect(fs.readFileSync(path.join(backup!, 'SKILL.md'), 'utf8')).toContain(
    'Original body.',
  )
  expect(
    fs.readlinkSync(path.join(backup!, 'scripts/node_modules/.bin/tool')),
  ).toBe('../tool.js')
  expect(
    fs.readFileSync(path.join(backup!, 'scripts/node_modules/tool.js'), 'utf8'),
  ).toBe('installed dependency')
  expect(fs.readFileSync(path.join(runtime, 'SKILL.md'), 'utf8')).toContain(
    'Updated body.',
  )
  expect(
    fs.readFileSync(path.join(root, '.agents/skills/sibling/SKILL.md'), 'utf8'),
  ).toBe(sibling)
  expect(runAgentplanCli(['doctor'], root).status).toBe(0)
  expect(runAgentplanCli(['skills', 'list', '--text'], root).stdout).toContain(
    'Skills status: synced',
  )
  expect(runAgentplanCli(['skills', 'repair', 'demo'], root).stderr).toContain(
    'does not need repair',
  )
})

test('repair rejects path traversal, unknown skills, and symlinked backup directories without moving files', () => {
  const { root, runtime } = makePreservedSkillWorkspace()

  for (const name of ['../demo', 'unknown']) {
    expect(runAgentplanCli(['skills', 'repair', name], root).status).toBe(1)
  }

  const outside = fs.mkdtempSync(
    path.join(os.tmpdir(), 'skill-backup-outside-'),
  )

  tempRoots.push(outside)
  fs.mkdirSync(path.join(root, '.agentplan'), { recursive: true })
  fs.symlinkSync(outside, path.join(root, '.agentplan/skill-backups'))
  const result = runAgentplanCli(['skills', 'repair', 'demo'], root)

  expect(result.status).toBe(1)
  expect(result.stderr).toContain('symlink')
  expect(fs.readdirSync(outside)).toEqual([])
  expect(fs.readFileSync(path.join(runtime, 'SKILL.md'), 'utf8')).toContain(
    'Original body.',
  )
})

test('invalid source packages produce actionable diagnostics without crashing read-only commands', () => {
  const { root, runtime } = makePreservedSkillWorkspace()
  fs.symlinkSync('/outside', path.join(root, 'skills/demo/unsupported'))
  for (const command of [
    ['doctor'],
    ['skills', 'doctor'],
    ['generate'],
    ['skills', 'generate'],
  ]) {
    const result = runAgentplanCli(command, root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Cannot read skill source skills/demo')
    expect(result.stderr).toContain('Fix the source package')
    expect(result.stderr).not.toContain('at readManagedPackage')
  }
  const listed = runAgentplanCli(['skills', 'list', '--text'], root)
  expect(listed.status).toBe(0)
  expect(listed.stdout).toContain('NEXT: Fix the source package')
  const repair = runAgentplanCli(['skills', 'repair', 'demo'], root)
  expect(repair.status).toBe(1)
  expect(fs.existsSync(path.join(root, '.agentplan/skill-backups'))).toBe(false)
  expect(fs.readFileSync(path.join(runtime, 'SKILL.md'), 'utf8')).toContain(
    'Original body.',
  )
})

test('doctor gives a consistent repair instruction for extra files inside scoped runtime skills', () => {
  const root = makeMinimalWorkspace({
    agentplanConfig: {
      sources: { skills: { global: [], scoped: ['frontend/.agents/skills'] } },
      skills: { '*': 'enabled' },
    },
    sourceFiles: {
      'frontend/.agents/skills/demo/SKILL.md':
        '---\nname: demo\ndescription: Demo\n---\nBody\n',
    },
  })
  expect(runAgentplanCli(['generate'], root).status).toBe(0)
  fs.writeFileSync(
    path.join(root, '.agents/skills/frontend-demo/local.txt'),
    'keep',
  )
  const result = runAgentplanCli(['doctor'], root)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('Fix: agentplan skills repair frontend-demo')
  expect(result.stderr).not.toContain('Fix: agentplan skills generate')
})

test('doctor recommends generation for an owned package that can migrate to a scoped proxy', () => {
  const root = makeMinimalWorkspace({
    agentplanConfig: {
      sources: { skills: { global: ['skills'], scoped: [] } },
      skills: { '*': 'enabled' },
    },
    sourceFiles: {
      'skills/frontend-demo/SKILL.md':
        '---\nname: frontend-demo\ndescription: Demo\n---\nBody\n',
    },
  })
  expect(runAgentplanCli(['generate'], root).status).toBe(0)
  fs.mkdirSync(path.join(root, 'frontend/.agents/skills'), { recursive: true })
  fs.renameSync(
    path.join(root, 'skills/frontend-demo'),
    path.join(root, 'frontend/.agents/skills/demo'),
  )
  fs.writeFileSync(
    path.join(root, 'frontend/.agents/skills/demo/SKILL.md'),
    '---\nname: demo\ndescription: Demo\n---\nBody\n',
  )
  fs.writeFileSync(
    path.join(root, 'agentplan.jsonc'),
    JSON.stringify({
      sources: { skills: { global: [], scoped: ['frontend/.agents/skills'] } },
      skills: { '*': 'enabled' },
    }),
  )

  const result = runAgentplanCli(['doctor'], root)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('skills-runtime-proxy-unexpected-entry')
  expect(result.stderr).toContain('Fix: agentplan skills generate')
  expect(result.stderr).not.toContain('agentplan skills repair')
  expect(runAgentplanCli(['skills', 'generate'], root).status).toBe(0)
  expect(runAgentplanCli(['doctor'], root).status).toBe(0)
})

test.for(['missing', 'invalid'])(
  'repair requires a valid ownership lock before moving files (%s)',
  (state) => {
    const { root, runtime } = makePreservedSkillWorkspace()
    const lockPath = path.join(root, 'agentplan.lock.json')
    fs.renameSync(lockPath, path.join(root, 'saved.lock.json'))
    if (state === 'invalid') fs.writeFileSync(lockPath, '{}')
    const result = runAgentplanCli(['skills', 'repair', 'demo'], root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'Run agentplan generate before repairing skills',
    )
    expect(result.stdout).not.toContain('Repaired')
    expect(fs.existsSync(path.join(root, '.agentplan/skill-backups'))).toBe(
      false,
    )
    expect(fs.readFileSync(path.join(runtime, 'SKILL.md'), 'utf8')).toContain(
      'Original body.',
    )
  },
)

test('repair rejects a source nested in the runtime through a symlinked workspace root', () => {
  const root = makeMinimalWorkspace({
    agentplanConfig: {
      sources: { skills: { global: [], scoped: [] } },
      skills: { demo: 'file:.agents/skills/demo/inner' },
    },
    sourceFiles: {
      '.agents/skills/demo/inner/SKILL.md':
        '---\nname: demo\ndescription: Demo\n---\nBody\n',
    },
  })
  expect(runAgentplanCli(['generate'], root).status).toBe(1)
  const aliasParent = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-alias-'))
  tempRoots.push(aliasParent)
  const alias = path.join(aliasParent, 'workspace')
  fs.symlinkSync(root, alias)
  const doctor = runAgentplanCli(
    ['doctor', '--config', path.join(alias, 'agentplan.jsonc')],
    root,
  )
  expect(doctor.status).toBe(1)
  expect(doctor.stderr).toContain(
    'its configured source is inside the runtime entry',
  )
  expect(doctor.stderr).toContain('Move the source outside .agents/skills')
  expect(doctor.stderr).not.toContain('Fix: agentplan skills repair')
  const listed = runAgentplanCli(['skills', 'list', '--text'], root)
  expect(listed.stdout).toContain(
    'NEXT: Move the source outside .agents/skills',
  )
  const result = runAgentplanCli(
    [
      'skills',
      'repair',
      'demo',
      '--config',
      path.join(alias, 'agentplan.jsonc'),
    ],
    root,
  )
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(
    'its configured source is inside the runtime entry',
  )
  expect(result.stderr).not.toContain('Repair failed')
  expect(fs.existsSync(path.join(root, '.agentplan/skill-backups'))).toBe(false)
  expect(
    fs.readFileSync(
      path.join(root, '.agents/skills/demo/inner/SKILL.md'),
      'utf8',
    ),
  ).toContain('Body')
})

describe('doctor and the skills commands hold the generate contract', () => {
  /** Builds a minimal workspace, generates it once, and returns its root. */
  function generatedWorkspace(): string {
    const root = makeMinimalWorkspace()
    const generated = runAgentplanCli(['generate'], root)

    expect(generated.status).toBe(0)

    return root
  }

  /** Runs `doctor --json` and returns its exit code and parsed report. */
  function doctorJson(root: string) {
    const result = runAgentplanCli(['doctor', '--json'], root)

    return {
      status: result.status,
      stderr: result.stderr,
      report: JSON.parse(result.stdout),
    }
  }

  test.each(['null', 'false', '0', '""'])(
    'doctor fails when agentplan.jsonc holds %s instead of an object',
    (content) => {
      const root = generatedWorkspace()

      fs.writeFileSync(path.join(root, 'agentplan.jsonc'), content)

      const { status, report } = doctorJson(root)

      expect(status).toBe(1)
      expect(report.verdict.ok).toBe(false)
      expect(report.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'config-shape-root' }),
      )
    },
  )

  test.each([
    ['agentplan.lock.json', 'lock-unreadable'],
    ['agentplan.schema.json', 'schema-shape-root'],
  ])('doctor fails when %s holds null', (file, code) => {
    const root = generatedWorkspace()

    fs.writeFileSync(path.join(root, file), 'null')

    const { status, report } = doctorJson(root)

    expect(status).toBe(1)
    expect(report.diagnostics).toContainEqual(expect.objectContaining({ code }))
  })

  test('doctor --json reports an unreadable agentplan.jsonc as JSON', () => {
    const root = generatedWorkspace()
    const configPath = path.join(root, 'agentplan.jsonc')

    fs.rmSync(configPath)
    fs.mkdirSync(configPath)

    const result = runAgentplanCli(
      ['doctor', '--json', '--config', configPath],
      root,
    )

    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout).verdict.ok).toBe(false)
  })

  test('doctor --json keeps a malformed agentplan.schema.json inside the JSON report', () => {
    const root = generatedWorkspace()

    fs.writeFileSync(path.join(root, 'agentplan.schema.json'), '{ not json')

    const { status, stderr, report } = doctorJson(root)

    expect(status).toBe(1)
    expect(stderr).toBe('')
    expect(report.verdict.ok).toBe(false)
  })

  test.each([
    ['unreadable', '{ not json'],
    ['from agentplan 1.x', JSON.stringify({ schemaVersion: 1, skills: [] })],
    ['from a newer agentplan', JSON.stringify({ schemaVersion: 99 })],
  ])(
    'skills doctor fails when the lock is %s, as skills generate does',
    (_label, lockText) => {
      const root = generatedWorkspace()

      fs.writeFileSync(path.join(root, 'agentplan.lock.json'), lockText)

      expect(runAgentplanCli(['skills', 'generate'], root).status).toBe(1)

      const doctor = runAgentplanCli(['skills', 'doctor'], root)

      expect(doctor.status).toBe(1)
      expect(doctor.stderr).toContain('agentplan.lock.json')
    },
  )

  const invalidContracts: Array<[string, Record<string, unknown>]> = [
    ['a 1.x harness id', { harnesses: { claudeCode: 'enabled' } }],
    ['an invalid mcp server', { harnesses: {}, mcp: { docs: { bogus: 1 } } }],
  ]
  const skillsCommands = [
    ['skills', 'generate'],
    ['skills', 'doctor'],
    ['skills', 'list'],
    ['skills', 'sources'],
  ]

  describe.each(invalidContracts)('a config with %s', (_label, config) => {
    test.each(skillsCommands)('fails %s %s, as generate does', (...args) => {
      const root = makeMinimalWorkspace({
        agentplanConfig: {
          sources: { instructions: ['AGENTS.base.md'] },
          ...config,
        },
      })

      expect(runAgentplanCli(['generate'], root).status).toBe(1)
      expect(runAgentplanCli(args, root).status).toBe(1)
    })
  })
})

describe('config discovery in real layouts', () => {
  /** Runs the CLI with no --config, from `cwd`, with HOME pointed at `home`. */
  function runDiscovering(args: string[], cwd: string, home: string) {
    return childProcess.spawnSync('node', [agentplanCliPath, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, HOME: home, NO_COLOR: '1' },
    })
  }

  function makeHome(): string {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-layout-')),
    )

    tempRoots.push(root)
    fs.mkdirSync(path.join(root, 'home'))

    return path.join(root, 'home')
  }

  test('generate in a Git repo inside a workspace folder builds the workspace from the team base and personal notes', () => {
    const home = makeHome()
    const workspace = path.join(home, 'projects', 'workspace')
    const childRepo = path.join(workspace, 'web-app')

    fs.mkdirSync(path.join(workspace, '.team'), { recursive: true })
    fs.mkdirSync(path.join(childRepo, '.git'), { recursive: true })
    fs.writeFileSync(path.join(workspace, '.team', 'rules.md'), 'Team rule.\n')
    fs.writeFileSync(path.join(workspace, 'AGENTS.user.md'), 'My note.\n')
    fs.writeFileSync(
      path.join(workspace, '.team', 'base.jsonc'),
      JSON.stringify({
        sources: { instructions: ['.team/rules.md', 'AGENTS.user.md'] },
      }),
    )
    fs.writeFileSync(
      path.join(workspace, 'agentplan.jsonc'),
      JSON.stringify({
        extends: '.team/base.jsonc',
        harnesses: { 'claude-code': 'enabled' },
      }),
    )

    const result = runDiscovering(['generate', '--text'], childRepo, home)

    expect(result.status, result.stderr).toBe(0)
    expect(fs.existsSync(path.join(childRepo, 'agentplan.jsonc'))).toBe(false)

    const agentsMd = fs.readFileSync(path.join(workspace, 'AGENTS.md'), 'utf8')

    expect(agentsMd).toContain('Team rule.')
    expect(agentsMd).toContain('My note.')
    expect(fs.readFileSync(path.join(workspace, 'CLAUDE.md'), 'utf8')).toBe(
      agentsMd,
    )
  })

  test('the README recipe puts the team rules, then personal notes, into every enabled agent file', () => {
    const home = makeHome()
    const project = path.join(home, 'projects', 'app')

    fs.mkdirSync(path.join(project, 'team'), { recursive: true })
    fs.mkdirSync(path.join(project, '.git'))
    fs.mkdirSync(path.join(home, 'ai'))
    fs.writeFileSync(path.join(project, 'team', 'rules.md'), 'Team rule.\n')
    fs.writeFileSync(path.join(home, 'ai', 'this-project.md'), 'My note.\n')
    fs.writeFileSync(
      path.join(project, 'team', 'agentplan.base.jsonc'),
      JSON.stringify({ sources: { instructions: ['team/rules.md'] } }),
    )
    fs.writeFileSync(
      path.join(project, 'agentplan.jsonc'),
      JSON.stringify({
        extends: 'team/agentplan.base.jsonc',
        sources: { instructions: ['~/ai/this-project.md'] },
        harnesses: { 'claude-code': 'enabled', codex: 'enabled' },
      }),
    )

    const result = runDiscovering(['generate', '--text'], project, home)

    expect(result.status, result.stderr).toBe(0)

    const agentsMd = fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8')

    expect(agentsMd.indexOf('Team rule.')).toBeGreaterThan(-1)
    expect(agentsMd.indexOf('My note.')).toBeGreaterThan(
      agentsMd.indexOf('Team rule.'),
    )
    expect(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8')).toBe(
      agentsMd,
    )
  })

  test("a home config writes each agent's own home instruction file and no shared one", () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: { instructions: ['rules.md'] },
        harnesses: {
          'claude-code': 'enabled',
          codex: 'enabled',
          gemini: 'enabled',
          opencode: 'enabled',
          junie: 'enabled',
          cursor: 'enabled',
          copilot: 'enabled',
          pi: 'enabled',
        },
      }),
    )

    const result = runDiscovering(['generate', '--text'], home, home)
    const userLevelSection = result.stdout
      .split('User-level instruction files:')[1]
      ?.split('\n\n')[0]

    expect(result.status, result.stderr).toBe(0)
    expect(userLevelSection).toContain('.codex/AGENTS.md')
    expect(result.stdout.split('Bridges:')[1] ?? '').not.toContain(
      '.codex/AGENTS.md',
    )
    for (const homeFile of [
      '.claude/CLAUDE.md',
      '.codex/AGENTS.md',
      '.gemini/GEMINI.md',
      '.config/opencode/AGENTS.md',
      '.junie/AGENTS.md',
      '.copilot/copilot-instructions.md',
      '.pi/agent/AGENTS.md',
    ]) {
      expect(
        fs.readFileSync(path.join(home, homeFile), 'utf8'),
        homeFile,
      ).toContain('Home rule.')
    }
    for (const projectFile of [
      'AGENTS.md',
      'CLAUDE.md',
      'GEMINI.md',
      '.junie/guidelines.md',
    ]) {
      expect(fs.existsSync(path.join(home, projectFile)), projectFile).toBe(
        false,
      )
    }
    expect(result.stderr).toMatch(
      /^Note: Cursor has no user-level instruction file on disk, so this config writes no instructions for it\.$/m,
    )

    const doctor = runDiscovering(['doctor', '--text'], home, home)

    expect(doctor.status, doctor.stdout + doctor.stderr).toBe(0)
  })

  test('a home config removes the shared home files agentplan wrote before and keeps a hand-written one', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')

    fs.mkdirSync(elsewhere)
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'GEMINI.md'), 'My own Gemini notes.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: { instructions: ['rules.md'] },
        harnesses: { 'claude-code': 'enabled', gemini: 'enabled' },
      }),
    )

    // With HOME pointed elsewhere, the same folder is an ordinary project, so
    // this run writes the shared ~/AGENTS.md and ~/CLAUDE.md.
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    expect(fs.existsSync(path.join(home, 'CLAUDE.md'))).toBe(true)

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(fs.existsSync(path.join(home, 'AGENTS.md'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'CLAUDE.md'))).toBe(false)
    expect(fs.readFileSync(path.join(home, 'GEMINI.md'), 'utf8')).toBe(
      'My own Gemini notes.\n',
    )
    expect(
      fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'),
    ).toContain('Home rule.')
    expect(
      fs.readFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'utf8'),
    ).toContain('Home rule.')
  })

  test('a home config keeps a shared file that your own home link reads', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')

    fs.mkdirSync(elsewhere)
    fs.mkdirSync(path.join(home, '.claude'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: { instructions: ['rules.md'] },
        harnesses: { 'claude-code': 'enabled' },
      }),
    )
    // An earlier setup: agentplan wrote ~/CLAUDE.md, and the user linked
    // ~/.claude/CLAUDE.md to it.
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    fs.symlinkSync('../CLAUDE.md', path.join(home, '.claude', 'CLAUDE.md'))

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toMatch(
      /^Note: \S*\.claude\/CLAUDE\.md links to CLAUDE\.md, so agentplan keeps CLAUDE\.md instead of removing it\. To have agentplan write \S*\.claude\/CLAUDE\.md itself, remove the link and run agentplan generate\.$/m,
    )
    expect(
      fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'),
    ).toContain('Home rule.')
    expect(
      fs.lstatSync(path.join(home, '.claude', 'CLAUDE.md')).isSymbolicLink(),
    ).toBe(true)
    expect(fs.existsSync(path.join(home, 'AGENTS.md'))).toBe(false)
  })

  test("a home config keeps another agent's file that a link reads, and warns when its text differs", () => {
    const home = makeHome()
    const writeConfig = (claude: string) => {
      fs.writeFileSync(
        path.join(home, 'agentplan.jsonc'),
        JSON.stringify({
          sources: {
            instructions: [
              'rules.md',
              { include: 'claude-rules.md', harnesses: ['claude-code'] },
            ],
          },
          harnesses: { 'claude-code': claude, codex: 'enabled' },
        }),
      )
    }

    fs.mkdirSync(path.join(home, '.claude'))
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'claude-rules.md'), 'Claude-only rule.\n')
    fs.symlinkSync(
      '../.claude/CLAUDE.md',
      path.join(home, '.codex', 'AGENTS.md'),
    )
    writeConfig('enabled')

    const shared = runDiscovering(['generate', '--text'], home, home)

    expect(shared.status, shared.stderr).toBe(0)
    expect(shared.stderr).toContain(
      "Codex reads .claude/CLAUDE.md through the link at .codex/AGENTS.md, but that file holds Claude Code's instructions, not Codex's.",
    )

    writeConfig('disabled')

    const codexOnly = runDiscovering(['generate', '--text'], home, home)
    const codexReads = fs.readFileSync(
      path.join(home, '.codex', 'AGENTS.md'),
      'utf8',
    )

    expect(codexOnly.status, codexOnly.stderr).toBe(0)
    expect(codexReads).toContain('Home rule.')
    expect(codexReads).not.toContain('Claude-only rule.')
    expect(codexOnly.stderr).not.toContain('Codex reads')
  })

  test('doctor at home does not call an AGENTS.md stale that generate leaves alone', () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: { instructions: ['rules.md'] },
        harnesses: { codex: 'enabled' },
      }),
    )
    expect(runDiscovering(['generate', '--text'], home, home).status).toBe(0)
    // Left from another setup: generated-looking, but this lock has no claim.
    fs.writeFileSync(
      path.join(home, 'AGENTS.md'),
      `${GENERATED_HEADER}\n\nOld rule.\n`,
    )

    const generate = runDiscovering(['generate', '--text'], home, home)
    const doctor = runDiscovering(['doctor', '--text'], home, home)

    expect(generate.status, generate.stderr).toBe(0)
    expect(fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8')).toContain(
      'Old rule.',
    )
    expect(doctor.stdout + doctor.stderr).not.toContain('out of sync')
    expect(doctor.status, doctor.stdout + doctor.stderr).toBe(0)
  })

  test('doctor at home accepts an AGENTS.md that a link keeps with its reader text', () => {
    const home = makeHome()

    fs.mkdirSync(path.join(home, '.copilot'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'copilot-rules.md'), 'Copilot rule.\n')
    fs.symlinkSync(
      '../AGENTS.md',
      path.join(home, '.copilot', 'copilot-instructions.md'),
    )
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: {
          instructions: [
            'rules.md',
            { include: 'copilot-rules.md', harnesses: ['copilot'] },
          ],
        },
        harnesses: { copilot: 'enabled' },
      }),
    )
    expect(runDiscovering(['generate', '--text'], home, home).status).toBe(0)

    const doctor = runDiscovering(['doctor', '--text'], home, home)

    expect(doctor.stdout + doctor.stderr).not.toContain('out of sync')
    expect(doctor.status, doctor.stdout + doctor.stderr).toBe(0)
  })

  test('a home file linked to the shared AGENTS.md gets the text meant for its agent', () => {
    const home = makeHome()

    fs.mkdirSync(path.join(home, '.copilot'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'copilot-rules.md'), 'Copilot rule.\n')
    fs.symlinkSync(
      '../AGENTS.md',
      path.join(home, '.copilot', 'copilot-instructions.md'),
    )
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: {
          instructions: [
            'rules.md',
            { include: 'copilot-rules.md', harnesses: ['copilot'] },
          ],
        },
        harnesses: { copilot: 'enabled' },
      }),
    )

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8')).toContain(
      'Copilot rule.',
    )
    expect(result.stderr).not.toContain('Copilot reads')
  })

  test('two agents linked to one home file with different text get only the shared text and a warning', () => {
    const home = makeHome()

    fs.mkdirSync(path.join(home, '.copilot'))
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'copilot-rules.md'), 'Copilot rule.\n')
    fs.symlinkSync(
      '../AGENTS.md',
      path.join(home, '.copilot', 'copilot-instructions.md'),
    )
    fs.symlinkSync('../AGENTS.md', path.join(home, '.codex', 'AGENTS.md'))
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: {
          instructions: [
            'rules.md',
            { include: 'copilot-rules.md', harnesses: ['copilot'] },
          ],
        },
        harnesses: { copilot: 'enabled', codex: 'enabled' },
      }),
    )

    const result = runDiscovering(['generate', '--text'], home, home)
    const agentsMd = fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8')

    expect(result.status, result.stderr).toBe(0)
    expect(agentsMd).toContain('Home rule.')
    expect(agentsMd).not.toContain('Copilot rule.')
    expect(result.stderr).toContain(
      "GitHub Copilot reads AGENTS.md through the link at .copilot/copilot-instructions.md, but that file holds only the text every agent gets, not GitHub Copilot's.",
    )
    expect(result.stderr).not.toContain('Codex reads')
  })

  test('a home config keeps a shared AGENTS.md that home links reach through another link', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')

    fs.mkdirSync(elsewhere)
    fs.mkdirSync(path.join(home, '.agents'))
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: { instructions: ['rules.md'] },
        harnesses: { codex: 'enabled' },
      }),
    )
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    // ~/.codex/AGENTS.md -> ~/.agents/AGENTS.md -> ~/AGENTS.md
    fs.symlinkSync('../AGENTS.md', path.join(home, '.agents', 'AGENTS.md'))
    fs.symlinkSync(
      '../.agents/AGENTS.md',
      path.join(home, '.codex', 'AGENTS.md'),
    )

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toContain('Home rule.')
  })

  test('a home config cannot read a home instruction file it writes as a source', () => {
    const home = makeHome()

    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, '.codex', 'AGENTS.md'), 'Old notes.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: { instructions: ['.codex/AGENTS.md'] },
        harnesses: { codex: 'enabled' },
      }),
    )

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status).not.toBe(0)
    expect(result.stdout + result.stderr).toContain('.codex/AGENTS.md')
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toBe('Old notes.\n')
  })

  test('a home config takes over a home file it copied there through harnessFiles', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')
    const writeConfig = (harnessFiles: unknown[]) => {
      fs.writeFileSync(
        path.join(home, 'agentplan.jsonc'),
        JSON.stringify({
          sources: { instructions: ['rules.md'], harnessFiles },
          harnesses: { codex: 'enabled' },
        }),
      )
    }

    fs.mkdirSync(elsewhere)
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'codex-notes.md'), 'Copied notes.\n')
    writeConfig([{ from: 'codex-notes.md', to: '.codex/AGENTS.md' }])
    // The documented recipe before home placement existed.
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    writeConfig([])

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stdout + result.stderr).not.toContain(
      'was not written by agentplan',
    )
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toContain('Home rule.')
    expect(runDiscovering(['generate', '--text'], home, home).stdout).toContain(
      'No changes.',
    )

    const lock = JSON.parse(
      fs.readFileSync(path.join(home, 'agentplan.lock.json'), 'utf8'),
    ) as { artifacts: { id: string; path: string }[] }

    expect(
      lock.artifacts
        .filter((record) => record.path === '.codex/AGENTS.md')
        .map((record) => record.id),
    ).toEqual(['instructions-home:codex'])
    expect(runDiscovering(['doctor', '--text'], home, home).status).toBe(0)
  })

  test.runIf(isCaseInsensitiveFilesystem(os.tmpdir()))(
    'a home config takes over a copy it made under another letter case of a home file',
    () => {
      const home = makeHome()
      const elsewhere = path.join(path.dirname(home), 'elsewhere')
      const writeConfig = (harnessFiles: unknown[]) => {
        fs.writeFileSync(
          path.join(home, 'agentplan.jsonc'),
          JSON.stringify({
            sources: { instructions: ['rules.md'], harnessFiles },
            harnesses: { codex: 'enabled' },
          }),
        )
      }

      fs.mkdirSync(elsewhere)
      fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
      fs.writeFileSync(path.join(home, 'codex-notes.md'), 'Copied notes.\n')
      writeConfig([{ from: 'codex-notes.md', to: '.codex/agents.md' }])
      expect(
        runDiscovering(['generate', '--text'], home, elsewhere).status,
      ).toBe(0)
      writeConfig([])

      const result = runDiscovering(['generate', '--text'], home, home)

      expect(result.status, result.stdout + result.stderr).toBe(0)
      expect(
        fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
      ).toContain('Home rule.')

      const lock = JSON.parse(
        fs.readFileSync(path.join(home, 'agentplan.lock.json'), 'utf8'),
      ) as { artifacts: { id: string; path: string }[] }

      expect(
        lock.artifacts
          .filter((record) => record.path.toLowerCase() === '.codex/agents.md')
          .map((record) => record.id),
      ).toEqual(['instructions-home:codex'])
    },
  )

  test("list reports a home config's user-level instruction files apart from bridges", () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: { instructions: ['rules.md'] },
        harnesses: { 'claude-code': 'enabled', codex: 'enabled' },
      }),
    )
    expect(runDiscovering(['generate', '--text'], home, home).status).toBe(0)

    const listed = JSON.parse(
      runDiscovering(['list', '--json'], home, home).stdout,
    ) as {
      harnesses: {
        id: string
        bridge: string
        homeInstructions: string | null
      }[]
    }
    const entryOf = (id: string) =>
      listed.harnesses.find((entry) => entry.id === id)

    expect(entryOf('claude-code')?.homeInstructions).toBe('written')
    expect(entryOf('codex')).toMatchObject({
      bridge: 'none',
      homeInstructions: 'written',
    })
    expect(entryOf('cursor')?.homeInstructions).toBe('none')
  })

  test('a project may keep copying a file to a path that is a home instruction path at home', () => {
    const home = makeHome()
    const project = path.join(home, 'projects', 'app')

    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(project, 'rules.md'), 'Project rule.\n')
    fs.writeFileSync(path.join(project, 'codex-notes.md'), 'Codex notes.\n')
    fs.writeFileSync(
      path.join(project, 'agentplan.jsonc'),
      JSON.stringify({
        sources: {
          instructions: ['rules.md'],
          harnessFiles: [{ from: 'codex-notes.md', to: '.codex/AGENTS.md' }],
        },
        harnesses: { codex: 'enabled' },
      }),
    )

    expect(runDiscovering(['generate', '--text'], project, home).status).toBe(0)

    const second = runDiscovering(['generate', '--text'], project, home)

    expect(second.status, second.stdout + second.stderr).toBe(0)
    expect(second.stdout).toContain('No changes.')
    expect(
      fs.readFileSync(path.join(project, '.codex', 'AGENTS.md'), 'utf8'),
    ).toBe('Codex notes.\n')
  })

  test("a home config keeps a disabled agent's shared file that an enabled agent's link reads", () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')
    const writeConfig = (claude: string) => {
      fs.writeFileSync(
        path.join(home, 'agentplan.jsonc'),
        JSON.stringify({
          sources: { instructions: ['rules.md'] },
          harnesses: { 'claude-code': claude, codex: 'enabled' },
        }),
      )
    }

    fs.mkdirSync(elsewhere)
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    writeConfig('enabled')
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    fs.symlinkSync('../CLAUDE.md', path.join(home, '.codex', 'AGENTS.md'))
    writeConfig('disabled')
    fs.writeFileSync(path.join(home, 'rules.md'), 'Updated rule.\n')

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toContain('Updated rule.')
  })

  test('a home config recreates a shared file that a home link chain reads after it went missing', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')

    fs.mkdirSync(elsewhere)
    fs.mkdirSync(path.join(home, '.agents'))
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: { instructions: ['rules.md'] },
        harnesses: { codex: 'enabled' },
      }),
    )
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    fs.symlinkSync('../AGENTS.md', path.join(home, '.agents', 'AGENTS.md'))
    fs.symlinkSync(
      '../.agents/AGENTS.md',
      path.join(home, '.codex', 'AGENTS.md'),
    )
    fs.rmSync(path.join(home, 'AGENTS.md'))

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toContain('Home rule.')
  })

  test.runIf(isCaseInsensitiveFilesystem(os.tmpdir()))(
    'a home link that spells the shared file in other letter case still keeps it',
    () => {
      const home = makeHome()
      const elsewhere = path.join(path.dirname(home), 'elsewhere')

      fs.mkdirSync(elsewhere)
      fs.mkdirSync(path.join(home, '.codex'))
      fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
      fs.writeFileSync(
        path.join(home, 'agentplan.jsonc'),
        JSON.stringify({
          sources: { instructions: ['rules.md'] },
          harnesses: { codex: 'enabled' },
        }),
      )
      expect(
        runDiscovering(['generate', '--text'], home, elsewhere).status,
      ).toBe(0)
      fs.symlinkSync('../agents.md', path.join(home, '.codex', 'AGENTS.md'))

      const result = runDiscovering(['generate', '--text'], home, home)

      expect(result.status, result.stderr).toBe(0)
      expect(
        fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
      ).toContain('Home rule.')
    },
  )

  test('a home config sends a scoped source only to the agents with their own user-level file', () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Shared rule.\n')
    fs.writeFileSync(path.join(home, 'copilot.md'), 'Copilot only.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: {
          instructions: [
            'rules.md',
            { include: 'copilot.md', harnesses: ['copilot'] },
          ],
        },
        harnesses: { copilot: 'enabled', codex: 'enabled' },
      }),
    )

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(
      fs.readFileSync(
        path.join(home, '.copilot', 'copilot-instructions.md'),
        'utf8',
      ),
    ).toContain('Copilot only.')
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).not.toContain('Copilot only.')
  })

  test('a scoped source for an agent whose file is an AGENTS.md fails at home and in a project', () => {
    const home = makeHome()
    const project = path.join(home, 'projects', 'app')
    const writeConfig = (dir: string, harnessId: string) => {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'rules.md'), 'Rule.\n')
      fs.writeFileSync(
        path.join(dir, 'agentplan.jsonc'),
        JSON.stringify({
          sources: {
            instructions: [{ include: 'rules.md', harnesses: [harnessId] }],
          },
        }),
      )
    }

    writeConfig(home, 'junie')
    writeConfig(project, 'copilot')

    const atHome = runDiscovering(['generate', '--text'], home, home)
    const inProject = runDiscovering(['generate', '--text'], project, home)

    expect(atHome.status).toBe(1)
    expect(atHome.stderr).toContain(
      'junie reads an AGENTS.md in the home folder, which other agents share or link to',
    )
    expect(inProject.status).toBe(1)
    expect(inProject.stderr).toContain(
      'copilot reads an AGENTS.md in a project, which other agents share or link to',
    )
  })

  test('a home config with only scoped sources warns about the shared text, not AGENTS.md', () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'claude-rules.md'), 'Claude rule.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: {
          instructions: [
            { include: 'claude-rules.md', harnesses: ['claude-code'] },
          ],
        },
        harnesses: { 'claude-code': 'enabled', codex: 'enabled' },
      }),
    )

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain(
      'The shared instructions will be empty; agents without a source of their own will have no user-level instructions',
    )
    expect(result.stderr).not.toContain('AGENTS.md will be empty')
  })

  test('a scoped source from an extends base is blamed on that base', () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Rule.\n')
    fs.writeFileSync(
      path.join(home, 'base.jsonc'),
      JSON.stringify({
        sources: {
          instructions: [{ include: 'rules.md', harnesses: ['junie'] }],
        },
      }),
    )
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({ extends: './base.jsonc' }),
    )

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `invalid sources.instructions in ${path.join(home, 'base.jsonc')}`,
    )
    expect(result.stderr).toContain(
      'rules.md: junie reads an AGENTS.md in the home folder, which other agents share or link to',
    )
  })

  test.for(['.codex/AGENTS.md', './.codex/agents.md'])(
    'a home config cannot copy a harness file over a home instruction file spelled %s',
    (target) => {
      const home = makeHome()

      fs.writeFileSync(path.join(home, 'codex-notes.md'), 'Notes.\n')
      fs.writeFileSync(
        path.join(home, 'agentplan.jsonc'),
        JSON.stringify({
          sources: {
            instructions: [],
            harnessFiles: [{ from: 'codex-notes.md', to: target }],
          },
          harnesses: { codex: 'enabled' },
        }),
      )

      const result = runDiscovering(['generate', '--text'], home, home)

      expect(result.status).not.toBe(0)
      expect(result.stdout + result.stderr).toContain(
        'is a reserved agentplan output',
      )
    },
  )

  test('clean in an unconfigured project under home leaves the home outputs alone', () => {
    const home = makeHome()
    const project = path.join(home, 'projects', 'app')

    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(
      path.join(home, 'agentplan.jsonc'),
      JSON.stringify({
        sources: { instructions: ['rules.md'] },
        harnesses: { 'claude-code': 'enabled' },
      }),
    )

    expect(runDiscovering(['generate', '--text'], home, home).status).toBe(0)
    expect(fs.existsSync(path.join(home, '.claude', 'CLAUDE.md'))).toBe(true)

    const result = runDiscovering(['clean', '--text'], project, home)

    // Config first, like generate, list and doctor.
    expect(result.stdout.split('\n')[0]).toBe(
      `Config: ${path.join(project, 'agentplan.jsonc')}`,
    )
    expect(result.stdout).toContain('Nothing to clean')
    expect(fs.existsSync(path.join(home, '.claude', 'CLAUDE.md'))).toBe(true)
    expect(fs.existsSync(path.join(home, 'agentplan.lock.json'))).toBe(true)
  })
})
