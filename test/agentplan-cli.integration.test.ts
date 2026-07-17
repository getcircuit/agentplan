import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'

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
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acme-cli-'))

  tempRoots.push(tempRoot)

  fs.mkdirSync(path.join(tempRoot, '.acme-workspace'), { recursive: true })

  const baseConfig = options?.baseConfig || {
    sources: { global: [], scoped: [] },
    skills: { '*': 'enabled' },
  }

  fs.writeFileSync(
    path.join(tempRoot, '.acme-workspace/agentplan.base.json'),
    JSON.stringify(baseConfig, null, 2),
  )

  const agentplanConfig = options?.agentplanConfig || {
    $schema: './agentplan.schema.json',
    extends: '.acme-workspace/agentplan.base.json',
    sources: { instructions: [], skills: { global: [], scoped: [] } },
    skills: {},
    targets: {},
  }

  fs.writeFileSync(
    path.join(tempRoot, 'agentplan.jsonc'),
    JSON.stringify(agentplanConfig, null, 2),
  )

  // Minimal source files for instruction generation
  fs.writeFileSync(
    path.join(tempRoot, '.acme-workspace/AGENTS.base.md'),
    '# Base\n',
  )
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
  })

  test('--help flag prints usage', () => {
    const result = runAgentplanCli(['--help'])

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Usage: agentplan <command> [options]')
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
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          instructions: ['.acme-workspace/AGENTS.base.md', 'AGENTS.user.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: {},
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

    expect(lock.schemaVersion).toBe(1)
    expect(lock.instructions).toBeDefined()
    expect(lock.harnesses).toBeDefined()
  })

  test('generate --dry-run does not write files', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          instructions: ['.acme-workspace/AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: {},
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
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          instructions: ['.acme-workspace/AGENTS.base.md', 'AGENTS.user.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: {},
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
          instructions: ['.acme-workspace/AGENTS.base.md', 'AGENTS.*.md'],
        },
        skills: { '*': 'enabled' },
      },
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: '.acme-workspace/agentplan.base.json',
        sources: { instructions: [], skills: { global: [], scoped: [] } },
        skills: {},
        targets: {},
      },
      sourceFiles: {
        'AGENTS.role.md': '# Role\n\nThe user is a Acme engineer.\n',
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
          instructions: ['.acme-workspace/AGENTS.base.md', 'AGENTS.*.md'],
        },
        skills: { '*': 'enabled' },
      },
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: '.acme-workspace/agentplan.base.json',
        sources: { instructions: [], skills: { global: [], scoped: [] } },
        skills: {},
        targets: {},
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
          instructions: ['.acme-workspace/AGENTS.base.md', 'AGENTS.*.md'],
        },
        skills: { '*': 'enabled' },
      },
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          // User config also explicitly lists AGENTS.user.md
          instructions: ['AGENTS.user.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: {},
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
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          instructions: ['.acme-workspace/AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: {},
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
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          instructions: ['.acme-workspace/AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: {},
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
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          instructions: ['.acme-workspace/AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: {},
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

  test('targeted instructions stay bridge-only across generate, list, doctor, and clean', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        sources: {
          instructions: [
            'shared.md',
            { from: 'claude-overlay.md', targets: ['claudeCode'] },
          ],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: { claudeCode: 'enabled' },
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
    expect(listed.stdout).toMatch(/claude-overlay\.md\s+user\s+claudeCode/)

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
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          instructions: ['.acme-workspace/AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: {},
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
    expect(lock.schemaVersion).toBe(1)
  })

  test('skills doctor succeeds after full generate', () => {
    const tempRoot = makeMinimalWorkspace({
      agentplanConfig: {
        $schema: './agentplan.schema.json',
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          instructions: ['.acme-workspace/AGENTS.base.md'],
          skills: { global: [], scoped: [] },
        },
        skills: {},
        targets: {},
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
        extends: '.acme-workspace/agentplan.base.json',
        sources: {
          instructions: ['.acme-workspace/AGENTS.base.md'],
          skills: { global: ['./test-skills'], scoped: [] },
        },
        skills: {},
        targets: {},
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
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acme-cli-root-'))

    tempRoots.push(tempRoot)
    const nestedDir = path.join(tempRoot, 'frontend/packages/example')

    fs.mkdirSync(path.join(tempRoot, '.acme-workspace'), { recursive: true })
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
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acme-cli-skills-'))

    tempRoots.push(tempRoot)
    fs.writeFileSync(
      path.join(tempRoot, 'agentplan.jsonc'),
      '{\n  "skills": {}\n}\n',
    )

    const enableResult = runAgentplanCli(
      ['skills', 'enable', 'frontend:pr'],
      tempRoot,
    )

    expect(enableResult.status).toBe(0)
    expect(
      fs.readFileSync(path.join(tempRoot, 'agentplan.jsonc'), 'utf8'),
    ).toContain('"frontend:pr": "enabled"')
  })

  test('skills disable writes preference to config', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acme-cli-skills-'))

    tempRoots.push(tempRoot)
    fs.writeFileSync(
      path.join(tempRoot, 'agentplan.jsonc'),
      '{\n  "skills": {}\n}\n',
    )

    const result = runAgentplanCli(
      ['skills', 'disable', 'frontend:pr'],
      tempRoot,
    )

    expect(result.status).toBe(0)
    expect(
      fs.readFileSync(path.join(tempRoot, 'agentplan.jsonc'), 'utf8'),
    ).toContain('"frontend:pr": "disabled"')
  })

  test('skills enable without key prints usage and exits 1', () => {
    const result = runAgentplanCli(['skills', 'enable'])

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Usage: agentplan skills enable')
  })

  test('skills generate fails with missing config', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acme-cli-'))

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
