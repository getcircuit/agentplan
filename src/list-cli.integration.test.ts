import childProcess from 'node:child_process'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'

// Resolve the CLI entry relative to this test file so the path survives a repo
// move and does not assume any nesting depth.
const cliPath = fileURLToPath(new URL('../cli.ts', import.meta.url))
const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    realFs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

function makeTempWorkspace(): string {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'agentplan-list-'),
  )

  tempRoots.push(workspaceRoot)
  // Detection probes HOME, so the spawned CLI must never see the developer's
  // real home. The fake home carries only the opencode marker, keeping the
  // historical "opencode default-enabled" expectations stable.
  const fakeHome = realPath.join(workspaceRoot, '.fake-home')

  realFs.mkdirSync(realPath.join(fakeHome, '.config/opencode'), {
    recursive: true,
  })
  writeConfig(workspaceRoot, ['docs.js'])

  return workspaceRoot
}

function writeConfig(workspaceRoot: string, args: string[]): void {
  writeMcpConfig(workspaceRoot, {
    docs: {
      command: 'node',
      args,
    },
  })
}

function writeMcpConfig(
  workspaceRoot: string,
  mcp: Record<string, unknown>,
  targets: Record<string, string> = {},
): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: { instructions: [] },
        targets,
        skills: {},
        mcp,
      },
      null,
      2,
    )}\n`,
  )
}

function runAgentplan(
  workspaceRoot: string,
  args: string[],
  colorEnv: Record<string, string> = { NO_COLOR: '1' },
) {
  // Start from a clean color baseline so the inherited NO_COLOR/FORCE_COLOR of
  // the host shell never leaks into a test that means to pin one explicitly.
  const { NO_COLOR: _no, FORCE_COLOR: _force, ...env } = process.env

  // process.execPath is the absolute path to the Node binary already running
  // vitest. Spawning it directly bypasses the `node` PATH lookup (a Volta
  // shim on this machine) that re-resolves a binary per invocation and races
  // when many subprocess tests run concurrently.
  return childProcess.spawnSync(
    process.execPath,
    [
      cliPath,
      ...args,
      '--config',
      realPath.join(workspaceRoot, 'agentplan.jsonc'),
    ],
    {
      cwd: workspaceRoot,
      encoding: 'utf8',
      env: {
        ...env,
        ...colorEnv,
        HOME: realPath.join(workspaceRoot, '.fake-home'),
      },
    },
  )
}

test('list collapses a healthy workspace to summary lines with no inactive rows', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  const result = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(result.status).toBe(0)
  // Config moves to the top, printed once.
  expect(result.stdout).toContain(
    `Config: ${realPath.join(workspaceRoot, 'agentplan.jsonc')}`,
  )
  // A declared server renders one line with its materialized targets.
  expect(result.stdout).toMatch(/docs -> opencode/)
  // All managed targets are in sync, so the block collapses to a summary line.
  expect(result.stdout).toMatch(/\d+ targets managed, in sync/)
  // Inactive targets are named inline on the summary line, never as their
  // own rows. The reason (no detected config dir) rides alongside the name.
  expect(result.stdout).toMatch(/\(inactive: [^)]+\)/)
  expect(result.stdout).not.toContain('inactive-target')
  // No per-target rows in the healthy path.
  expect(result.stdout).not.toMatch(/managed-in-sync\s+opencode/)
  // The skills summary and the full-tree hint both appear.
  expect(result.stdout).toMatch(/Skills: \d+ enabled, \d+ disabled, synced/)
  expect(result.stdout).toContain('Full skills tree:')
})

test('list and doctor distinguish mixed MCP states in CLI output', () => {
  const workspaceRoot = makeTempWorkspace()

  writeMcpConfig(
    workspaceRoot,
    {
      archived: {
        enabled: false,
        command: 'node',
        args: ['archived.js'],
      },
      docs: {
        command: 'node',
        args: ['docs.js'],
      },
    },
    { claudeCode: 'enabled' },
  )
  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  const textList = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(textList.status).toBe(0)
  // Two managed targets in sync, the rest collapsed; no per-target rows.
  expect(textList.stdout).toMatch(/2 targets managed, in sync/)
  expect(textList.stdout).not.toMatch(/managed-in-sync\s+opencode/)
  // The inactive junie target never appears as a row.
  expect(textList.stdout).not.toContain('inactive-target')
  expect(textList.stdout).not.toContain('.junie/mcp/mcp.json')
  // A declared-but-disabled server renders without an arrow.
  expect(textList.stdout).toMatch(/archived \(disabled\)/)
  // The enabled server renders with its materialized targets.
  expect(textList.stdout).toMatch(/docs -> opencode/)

  const jsonList = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(jsonList.status).toBe(0)
  const output = JSON.parse(jsonList.stdout)

  expect(output.mcp.desiredTargets).toEqual(['opencode', 'claudeCode'])
  expect(output.mcp.materializedTargets).toEqual(['opencode', 'claudeCode'])
  expect(output.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'claudeCode',
        artifactPath: '.mcp.json',
        artifactState: 'managed-in-sync',
        reason: 'content-matches',
      }),
    ]),
  )
  expect(output.mcp.servers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'archived',
        enabled: false,
        materializedTargets: ['opencode'],
        omittedTargets: ['claudeCode'],
      }),
    ]),
  )

  const doctorWarning = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorWarning.status).toBe(0)
  expect(doctorWarning.stderr).not.toContain('claudeCode')

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'opencode.json'),
    '{ broken',
  )
  const doctorFailure = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorFailure.status).toBe(1)
  expect(doctorFailure.stderr).toContain(
    'Error: diverged managed MCP artifact opencode.json',
  )
  expect(doctorFailure.stderr).toContain(
    'Error: malformed managed MCP artifact opencode.json',
  )
  expect(doctorFailure.stderr).not.toContain('claudeCode')
})

test('list JSON exposes MCP artifact status collections', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)
  writeConfig(workspaceRoot, ['changed.js'])

  const result = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(result.status).toBe(0)
  const output = JSON.parse(result.stdout)

  expect(output.mcp).toMatchObject({
    configPath: realPath.join(workspaceRoot, 'agentplan.jsonc'),
    desiredTargets: ['opencode'],
    materializedTargets: ['opencode'],
    skippedUserOwnedArtifacts: [],
    divergedManagedArtifacts: [],
    staleManagedArtifacts: ['opencode'],
  })
  expect(output.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        artifactState: 'stale-managed',
        status: 'update',
        reason: 'content-outdated',
      }),
    ]),
  )
})

test('list JSON carries a lean skills summary without the full per-skill array', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  const result = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(result.status).toBe(0)
  const output = JSON.parse(result.stdout)

  // The summary carries counts, status, and problem reasons only.
  expect(output.skills).toMatchObject({
    enabled: expect.any(Number),
    disabled: expect.any(Number),
    total: expect.any(Number),
    status: expect.stringMatching(/^(synced|out-of-sync)$/),
    problems: expect.any(Array),
  })
  // The heavy per-skill array stays owned by the skills list command.
  expect(output.skills.skills).toBeUndefined()
})

test('list text surfaces a drifted MCP target as a row with a fix hint', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)
  // Editing the generated artifact after generate leaves it managed-drifted:
  // Agentplan will not silently overwrite a changed managed file.
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'opencode.json'),
    '{"mcpServers":{"docs":{"command":"node","args":["tampered.js"]}}}\n',
  )

  const result = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(result.status).toBe(0)
  // The exceptional target gets its own row with state, id, and path.
  expect(result.stdout).toMatch(/managed-drifted\s+opencode\s+opencode\.json/)
  // The trailing footer routes the reader at the next verb.
  expect(result.stdout).toContain('Next: agentplan generate')
})

test('list skills summary truncates standalone names and scoped repos', () => {
  const workspaceRoot = makeTempWorkspace()

  // Craft a real on-disk source set the summary recomputes from: more than
  // three enabled standalone skills and more than three enabled scoped repos,
  // plus a disabled skill that must never be named. `generate` materializes the
  // runtime so the status reads synced; the truncation is driven by the
  // recomputed enabled inventory, never a hand-written lock.
  const writeSourceSkill = (relativeDir: string, name: string): void => {
    const skillDir = realPath.join(workspaceRoot, relativeDir)

    realFs.mkdirSync(skillDir, { recursive: true })
    realFs.writeFileSync(
      realPath.join(skillDir, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name} skill.\n---\n\nBody.\n`,
    )
  }

  for (const name of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) {
    writeSourceSkill(`knowledge/skills/${name}`, name)
  }
  writeSourceSkill('knowledge/skills/secret-disabled-skill', 'secret-disabled')

  const scopedRepos: Array<[string, number]> = [
    ['android-client', 4],
    ['ios-client', 3],
    ['frontend', 2],
    ['web-packages', 1],
    ['domain', 1],
  ]

  for (const [repo, count] of scopedRepos) {
    for (let index = 0; index < count; index += 1) {
      writeSourceSkill(
        `${repo}/.agents/skills/skill-${index}`,
        `skill-${index}`,
      )
    }
  }

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: {
          instructions: [],
          skills: {
            global: ['knowledge/skills'],
            scoped: scopedRepos.map(([repo]) => `${repo}/.agents/skills`),
          },
        },
        targets: {},
        skills: { '*': 'enabled', 'secret-disabled': 'disabled' },
        mcp: { docs: { command: 'node', args: ['docs.js'] } },
      },
      null,
      2,
    )}\n`,
  )

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  const result = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(result.status).toBe(0)
  // First three standalone names alphabetically, then the remaining count.
  expect(result.stdout).toMatch(/standalone: alpha, bravo, charlie, \+2 more/)
  // Top three repos by count as repo (count), then the remaining repo count.
  expect(result.stdout).toMatch(
    /scoped: android-client \(4\), ios-client \(3\), frontend \(2\), \+2 more repos/,
  )
  // Disabled skills are counted but never named.
  expect(result.stdout).not.toContain('secret-disabled')
})

test('list degrades to a dim note when the skills inventory cannot be read', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)
  // The instruction lock exists, but the skills runtime directory is replaced
  // by a regular file, so the skills inventory read throws. The list must keep
  // rendering everything it knows and only the skills summary degrades.
  const runtimeDir = realPath.join(workspaceRoot, '.agents/skills')

  realFs.rmSync(runtimeDir, { force: true, recursive: true })
  realFs.mkdirSync(realPath.dirname(runtimeDir), { recursive: true })
  realFs.writeFileSync(runtimeDir, 'not a directory')

  const result = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(result.status).toBe(0)
  // The MCP block still renders, proving the whole list did not fail.
  expect(result.stdout).toMatch(/targets managed, in sync/)
  // The skills section degrades to the dim not-generated note.
  expect(result.stdout).toContain('Skills: not generated yet')
})

test('list emits no ANSI to piped stdout even when NO_COLOR is unset', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  // No NO_COLOR, no FORCE_COLOR: stdout is a pipe under spawnSync, so color
  // must auto-suppress. The pre-fix stdoutColor leaked ANSI here.
  const result = runAgentplan(workspaceRoot, ['list', '--text'], {})

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(/targets managed, in sync/)
  expect(result.stdout).not.toContain('\u001B')
})

test('list emits ANSI to piped stdout when FORCE_COLOR is set', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  const result = runAgentplan(workspaceRoot, ['list', '--text'], {
    FORCE_COLOR: '1',
  })

  expect(result.status).toBe(0)
  expect(result.stdout).toContain('\u001B')
})
