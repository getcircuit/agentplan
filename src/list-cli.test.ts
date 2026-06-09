import childProcess from 'node:child_process'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { afterEach, expect, test } from 'vitest'

const realWorkspaceRoot = realPath.resolve('..')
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
    servers: {
      docs: {
        type: 'local',
        command: 'node',
        args,
      },
    },
  })
}

function writeMcpConfig(
  workspaceRoot: string,
  mcp: Record<string, unknown>,
): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: { instructions: [] },
        harnesses: {},
        skills: {},
        mcp,
      },
      null,
      2,
    )}\n`,
  )
}

function runAgentplan(workspaceRoot: string, args: string[]) {
  return childProcess.spawnSync(
    'node',
    [
      realPath.join(
        realWorkspaceRoot,
        '.acme-workspace/features/agentplan/cli.ts',
      ),
      ...args,
      '--config',
      realPath.join(workspaceRoot, 'agentplan.jsonc'),
    ],
    {
      cwd: workspaceRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        NO_COLOR: '1',
        HOME: realPath.join(workspaceRoot, '.fake-home'),
      },
    },
  )
}

test('list reports MCP targets and servers in text output', () => {
  const workspaceRoot = makeTempWorkspace()
  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  const result = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain(
    `Config: ${realPath.join(workspaceRoot, 'agentplan.jsonc')}`,
  )
  expect(result.stdout).toMatch(/managed-in-sync\s+opencode\s+opencode\.json/)
  expect(result.stdout).toMatch(/enabled\s+docs\s+materialized:opencode/)
})

test('list and verify distinguish mixed MCP states in CLI output', () => {
  const workspaceRoot = makeTempWorkspace()
  writeMcpConfig(workspaceRoot, {
    targets: { claudeCode: 'enabled' },
    servers: {
      archived: {
        type: 'local',
        enabled: false,
        command: 'node',
        args: ['archived.js'],
      },
      docs: {
        type: 'local',
        command: 'node',
        args: ['docs.js'],
      },
    },
  })
  expect(runAgentplan(workspaceRoot, ['generate', '--text']).status).toBe(0)

  const textList = runAgentplan(workspaceRoot, ['list', '--text'])
  expect(textList.status).toBe(0)
  expect(textList.stdout).toMatch(/managed-in-sync\s+opencode\s+opencode\.json/)
  expect(textList.stdout).toMatch(/managed-in-sync\s+claudeCode\s+\.mcp\.json/)
  expect(textList.stdout).toMatch(
    /inactive-target\s+junie\s+\.junie\/mcp\/mcp\.json/,
  )
  expect(textList.stdout).toMatch(
    /disabled\s+archived\s+materialized:opencode\s+omitted:claudeCode/,
  )
  expect(textList.stdout).toMatch(/enabled\s+docs\s+materialized:opencode/)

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

  const verifyWarning = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyWarning.status).toBe(0)
  expect(verifyWarning.stderr).not.toContain('claudeCode')

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'opencode.json'),
    '{ broken',
  )
  const verifyFailure = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyFailure.status).toBe(1)
  expect(verifyFailure.stderr).toContain(
    'Error: diverged managed MCP artifact opencode.json',
  )
  expect(verifyFailure.stderr).toContain(
    'Error: malformed managed MCP artifact opencode.json',
  )
  expect(verifyFailure.stderr).not.toContain('claudeCode')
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
