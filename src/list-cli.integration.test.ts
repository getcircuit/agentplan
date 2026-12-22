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

/**
 * The harnesses rendered for one server's arrow line (`name -> a, b, c`)
 * in the text list output, split and SORTED. The list projection is now
 * surfaceId-sorted, so tests compare the harness set, not the
 * exact rendered position.
 */
function arrowHarnesses(stdout: string, serverName: string): string[] {
  const match = stdout.match(new RegExp(`${serverName} -> ([^\\n]+)`))
  if (!match) throw new Error(`no arrow line for server '${serverName}'`)
  return match[1].split(', ').sort()
}

function makeTempWorkspace(): string {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'agentplan-list-'),
  )

  tempRoots.push(workspaceRoot)
  // Detection probes HOME, so the spawned CLI must never see the developer's
  // real home. The fake home carries the opencode marker (a detected universal
  // agent) plus the cursor marker, so both MCP surfaces are detection-defaulted.
  // Every MCP surface owns its entries inside a user-owned file, so
  // the MCP lifecycle these tests exercise is the owned-entry one.
  const fakeHome = realPath.join(workspaceRoot, '.fake-home')

  realFs.mkdirSync(realPath.join(fakeHome, '.config/opencode'), {
    recursive: true,
  })
  realFs.mkdirSync(realPath.join(fakeHome, '.cursor'), { recursive: true })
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
  harnesses: Record<string, string> = {},
): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: { instructions: [] },
        harnesses,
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

test('list names a missing detection path only for a single or preferred path', () => {
  const workspaceRoot = makeTempWorkspace()
  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)
  const result = runAgentplan(workspaceRoot, ['list', '--text'])
  expect(result.status).toBe(0)
  expect(result.stdout).toContain('gemini (not detected)')
  expect(result.stdout).toContain('antigravity (not detected)')
  expect(result.stdout).toContain('codex (no ~/.codex)')
  expect(result.stdout).toContain('claude-code (no ~/.claude)')
})

test('list collapses a healthy workspace to summary lines with no inactive rows', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  const result = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(result.status).toBe(0)
  // Config moves to the top, printed once.
  expect(result.stdout).toContain(
    `Config: ${realPath.join(workspaceRoot, 'agentplan.jsonc')}`,
  )
  // A declared server renders one line with its materialized owned-entry
  // harnesses (opencode + cursor are detection-defaulted via the fake home).
  // Order-insensitive: the projection is surfaceId-sorted, so the
  // rendered harness list is compared as a set (split + sort before compare).
  expect(arrowHarnesses(result.stdout, 'docs')).toEqual(['cursor', 'opencode'])
  // Every MCP surface is owned-entries: the whole-file target-status
  // block is gone, so no per-target or inactive rows appear.
  expect(result.stdout).not.toContain('inactive-target')
  expect(result.stdout).not.toContain('targets managed')
  expect(result.stdout).not.toMatch(/managed-in-sync\s+cursor/)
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
    { 'claude-code': 'enabled' },
  )
  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  const textList = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(textList.status).toBe(0)
  // Every MCP surface is owned-entries: the whole-file target-status
  // block is gone, so no per-target rows appear.
  expect(textList.stdout).not.toContain('targets managed')
  expect(textList.stdout).not.toMatch(/managed-in-sync\s+cursor/)
  // The inactive junie harness never appears as a row.
  expect(textList.stdout).not.toContain('inactive-target')
  expect(textList.stdout).not.toContain('.junie/mcp/mcp.json')
  // A declared-but-disabled server renders without an arrow.
  expect(textList.stdout).toMatch(/archived \(disabled\)/)
  // The enabled server renders with its materialized owned-entry harnesses.
  // Order-insensitive: split + sort before compare.
  expect(arrowHarnesses(textList.stdout, 'docs')).toEqual([
    'claude-code',
    'cursor',
    'opencode',
  ])

  const jsonList = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(jsonList.status).toBe(0)
  const output = JSON.parse(jsonList.stdout)

  // All three enabled surfaces project through the owned-entry path; the
  // whole-file target table is empty. Order-insensitive: the
  // projection is surfaceId-sorted, so compare the harness sets (sort before compare).
  expect([...output.mcp.desiredHarnesses].sort()).toEqual([
    'claude-code',
    'cursor',
    'opencode',
  ])
  expect([...output.mcp.materializedHarnesses].sort()).toEqual([
    'claude-code',
    'cursor',
    'opencode',
  ])
  // Per-entry ownership rows replace the whole-file managed-in-sync state.
  expect(output.managedEntries).toEqual(
    expect.arrayContaining([
      { file: '.mcp.json', name: 'docs' },
      { file: '.cursor/mcp.json', name: 'docs' },
      { file: 'opencode.json', name: 'docs' },
      // opencode persists disablement as an owned `{ enabled: false }` stub.
      { file: 'opencode.json', name: 'archived' },
    ]),
  )
  expect(output.mcp.servers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'archived',
        enabled: false,
        // cursor and claude-code both omit disabled servers; opencode persists
        // disablement as an owned `{ enabled: false }` entry, so the disabled
        // server still materializes there.
        materializedHarnesses: ['opencode'],
        omittedHarnesses: ['claude-code', 'cursor'],
      }),
    ]),
  )

  const doctorWarning = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorWarning.status).toBe(0)
  expect(doctorWarning.stderr).not.toContain('claude-code')

  realFs.writeFileSync(
    realPath.join(workspaceRoot, '.cursor/mcp.json'),
    '{ broken',
  )
  const doctorFailure = runAgentplan(workspaceRoot, ['doctor'])

  // An unparseable owned-entry file is a fail-closed WARNING (the file is the
  // user's and is preserved untouched), not a whole-file error.
  expect(doctorFailure.status).toBe(0)
  expect(doctorFailure.stderr).toContain(
    'cannot read managed MCP entry .cursor/mcp.json :: docs',
  )
  expect(doctorFailure.stderr).toContain('owned-entry-unreadable')
  expect(doctorFailure.stderr).not.toContain('claude-code')
})

test('a removed or rejected extends base makes list, skills list and skills sources fail as generate does', () => {
  const workspaceRoot = makeTempWorkspace()
  const configPath = realPath.join(workspaceRoot, 'agentplan.jsonc')
  const basePath = realPath.join(workspaceRoot, 'base.json')
  realFs.writeFileSync(basePath, '{}\n')
  const skillDir = realPath.join(workspaceRoot, 'skills', 'demo')
  realFs.mkdirSync(skillDir, { recursive: true })
  realFs.writeFileSync(
    realPath.join(skillDir, 'SKILL.md'),
    '---\nname: demo\ndescription: Demo skill\n---\nBody.\n',
  )
  const config = JSON.parse(realFs.readFileSync(configPath, 'utf8'))
  realFs.writeFileSync(
    configPath,
    JSON.stringify(
      {
        ...config,
        extends: './base.json',
        sources: {
          ...config.sources,
          skills: { global: ['skills'], scoped: [] },
        },
        skills: { '*': 'enabled' },
      },
      null,
      2,
    ),
  )
  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)
  realFs.rmSync(basePath)

  for (const command of [
    ['list', '--json'],
    ['list', '--text'],
    ['skills', 'list', '--json'],
    ['skills', 'sources', '--json'],
    ['generate', '--text'],
  ]) {
    const result = runAgentplan(workspaceRoot, command)

    expect(result.status, command.join(' ')).toBe(1)
    expect(result.stderr, command.join(' ')).toContain(
      'extends base not found: ./base.json',
    )
  }

  realFs.writeFileSync(basePath, '{ "namespaces": {} }\n')

  for (const command of [
    ['list', '--json'],
    ['skills', 'list', '--json'],
    ['skills', 'sources', '--json'],
  ]) {
    const result = runAgentplan(workspaceRoot, command)

    expect(result.status, command.join(' ')).toBe(1)
    expect(result.stdout, command.join(' ')).toBe('')
    expect(result.stderr, command.join(' ')).toContain(
      'unknown key: namespaces (./base.json)',
    )
  }
})

test('list JSON exposes MCP artifact status collections', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)
  writeConfig(workspaceRoot, ['changed.js'])

  const result = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(result.status).toBe(0)
  const output = JSON.parse(result.stdout)

  // Owned-entry surfaces have no whole-file staleness projection:
  // the lock still claims the entries it wrote, so the config change stays
  // invisible to list until the next generate updates the entries in place.
  expect(output.mcp).toMatchObject({
    configPath: realPath.join(workspaceRoot, 'agentplan.jsonc'),
  })
  // Order-insensitive: sort before compare.
  expect([...output.mcp.desiredHarnesses].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  expect([...output.mcp.materializedHarnesses].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  // The per-entry ownership rows carry the managed state instead.
  expect(output.managedEntries).toEqual(
    expect.arrayContaining([
      { file: '.cursor/mcp.json', name: 'docs' },
      { file: 'opencode.json', name: 'docs' },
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

test('doctor surfaces a tampered managed MCP entry; list stays a lock projection', () => {
  // Under whole-file ownership, list itself surfaced a managed-drifted row for
  // a tampered artifact. Owned-entry drift judgement lives in
  // doctor's per-entry disk check instead: list projects only the lock and
  // config (no disk proof), so it keeps rendering the healthy summary, while
  // doctor names the edited entry and explains the preserved-as-yours outcome.
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)
  // Editing the managed entry after generate breaks its per-entry proof:
  // agentplan will not silently overwrite the changed value.
  realFs.writeFileSync(
    realPath.join(workspaceRoot, '.cursor/mcp.json'),
    '{"mcpServers":{"docs":{"command":"node","args":["tampered.js"]}}}\n',
  )

  const listResult = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(listResult.status).toBe(0)
  // list projects only lock + config, so the tampered entry surfaces no drift row.
  expect(listResult.stdout).not.toContain('targets managed')
  expect(listResult.stdout).not.toContain('managed-drifted')

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).toContain(
    'managed MCP entry .cursor/mcp.json :: docs was edited and is now preserved as yours',
  )
  expect(doctorResult.stderr).toContain('owned-entry-drifted')
})

test('list skills summary truncates global names and scoped repos', () => {
  const workspaceRoot = makeTempWorkspace()

  // Craft a real on-disk source set the summary recomputes from: more than
  // three enabled global skills and more than three enabled scoped repos,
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
    writeSourceSkill(`shared/skills/${name}`, name)
  }
  writeSourceSkill('shared/skills/secret-disabled-skill', 'secret-disabled')

  const scopedRepos: Array<[string, number]> = [
    ['android-client', 4],
    ['ios-client', 3],
    ['frontend', 2],
    ['libraries', 1],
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
            global: ['shared/skills'],
            scoped: scopedRepos.map(([repo]) => `${repo}/.agents/skills`),
          },
        },
        harnesses: {},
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
  // First three global names alphabetically, then the remaining count.
  expect(result.stdout).toMatch(/global: alpha, bravo, charlie, \+2 more/)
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
  expect(result.stdout).toMatch(/docs ->/)
  // The skills section degrades to the dim unavailable note.
  expect(result.stdout).toContain('Skills: unavailable')
})

test('list emits no ANSI to piped stdout even when NO_COLOR is unset', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  // No NO_COLOR, no FORCE_COLOR: stdout is a pipe under spawnSync, so color
  // must auto-suppress. The pre-fix stdoutColor leaked ANSI here.
  const result = runAgentplan(workspaceRoot, ['list', '--text'], {})

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(/docs ->/)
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
