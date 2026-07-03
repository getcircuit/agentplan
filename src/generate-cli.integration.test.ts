import childProcess from 'node:child_process'
import crypto from 'node:crypto'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'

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
    realPath.join(os.tmpdir(), 'agentplan-generate-'),
  )

  tempRoots.push(workspaceRoot)

  // Detection probes HOME, so the spawned CLI must never see the developer's
  // real home. The default fake home carries the opencode marker, keeping the
  // historical "opencode default-enabled" expectations stable. Tests that need
  // a different installed harness set their own marker via setFakeHomeMarkers.
  setFakeHomeMarkers(workspaceRoot, ['.config/opencode'])
  writeWorkspaceConfig(workspaceRoot, ['docs-server.js'])

  return workspaceRoot
}

/** Returns the per-workspace fake home directory used as HOME for spawned CLIs. */
function fakeHomePath(workspaceRoot: string): string {
  return realPath.join(workspaceRoot, '.fake-home')
}

/** Resets the workspace fake home to contain exactly the given marker paths. */
function setFakeHomeMarkers(workspaceRoot: string, markers: string[]): void {
  const home = fakeHomePath(workspaceRoot)

  realFs.rmSync(home, { force: true, recursive: true })
  realFs.mkdirSync(home, { recursive: true })
  for (const marker of markers) {
    realFs.mkdirSync(realPath.join(home, marker), { recursive: true })
  }
}

function writeWorkspaceConfig(workspaceRoot: string, args: string[]): void {
  writeWorkspaceMcpConfig(workspaceRoot, {
    docs: {
      command: 'node',
      args,
    },
  })
}

/**
 * Writes a v2 config. The `config` argument may carry `targets` (the root gate)
 * and `servers` (a flat server map); both are unwrapped to their v2 positions
 * so existing call sites can keep passing `{ targets, servers }`.
 */
function writeWorkspaceMcpConfig(
  workspaceRoot: string,
  config: Record<string, unknown>,
): void {
  const { targets, servers, ...flatServers } = config
  const mcp =
    servers !== undefined && typeof servers === 'object'
      ? (servers as Record<string, unknown>)
      : flatServers

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: { instructions: [] },
        targets: targets ?? {},
        skills: {},
        mcp,
      },
      null,
      2,
    )}\n`,
  )
}

/**
 * Writes a config with the given harness bridges gated via the root `targets`
 * map, no MCP servers, and no skill sources. Lets harness-surface tests run
 * independently of which harnesses happen to be auto-detected from the fake
 * home.
 */
function writeWorkspaceHarnessConfig(
  workspaceRoot: string,
  targets: Record<string, 'enabled' | 'disabled'>,
): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: { instructions: [] },
        targets,
        skills: {},
      },
      null,
      2,
    )}\n`,
  )
}

function writeWorkspaceNoMcpConfig(workspaceRoot: string): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: { instructions: [] },
        targets: {},
        skills: {},
      },
      null,
      2,
    )}\n`,
  )
}

function runGenerate(workspaceRoot: string, args: string[] = []) {
  return runAgentplan(workspaceRoot, ['generate', ...args])
}

function runAgentplan(workspaceRoot: string, args: string[]) {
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
        ...process.env,
        NO_COLOR: '1',
        HOME: fakeHomePath(workspaceRoot),
      },
    },
  )
}

function expectNoSentinels(value: string, sentinels: string[]): void {
  for (const sentinel of sentinels) {
    expect(value).not.toContain(sentinel)
  }
}

/**
 * The MCP ownership entries from a lock's unified `artifacts[]`, normalized to
 * `{ targetId, artifactPath, contentHash }` (targetId == the surface id) so the
 * existing lock-shape assertions read the same facts the old `mcp.targets[]`
 * section carried. MCP ownership lives under `mcp:<surfaceId>` ids now; there is
 * no separate `mcp` lock section.
 */
function mcpLockEntries(lock: {
  artifacts?: Array<{ id?: unknown; path?: unknown; contentHash?: unknown }>
}): Array<{ targetId: string; artifactPath: unknown; contentHash: unknown }> {
  return (lock.artifacts ?? [])
    .filter(
      (entry) => typeof entry.id === 'string' && entry.id.startsWith('mcp:'),
    )
    .map((entry) => ({
      targetId: (entry.id as string).slice('mcp:'.length),
      artifactPath: entry.path,
      contentHash: entry.contentHash,
    }))
}

test('generate creates a fresh opencode MCP workspace journey', () => {
  const workspaceRoot = makeTempWorkspace()

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain('Generate complete.')
  expect(result.stdout).toContain(
    `Config: ${realPath.join(workspaceRoot, 'agentplan.jsonc')}`,
  )
  expect(result.stdout).toMatch(/created\s+opencode\s+opencode\.json/)
  // Inactive targets are projected in JSON but suppressed from the text report
  // so a fresh workspace does not drown the active rows in noise.
  expect(result.stdout).not.toContain('skipped-inactive')
  const jsonRun = runGenerate(workspaceRoot, ['--json'])
  const jsonReport = JSON.parse(jsonRun.stdout)

  expect(jsonReport.mcpArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'claudeCode',
        artifactPath: '.mcp.json',
        state: 'skipped-inactive',
      }),
      expect.objectContaining({
        targetId: 'junie',
        artifactPath: '.junie/mcp/mcp.json',
        state: 'skipped-inactive',
      }),
    ]),
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    false,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.junie/mcp/mcp.json')),
  ).toBe(false)

  const opencodeConfig = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  expect(opencodeConfig).toEqual({
    $schema: 'https://opencode.ai/config.json',
    mcp: {
      docs: {
        type: 'local',
        command: ['node', 'docs-server.js'],
        enabled: true,
      },
    },
  })

  const lock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  expect(mcpLockEntries(lock)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]),
  )
  // MCP ownership lives in the unified ledger; there is no separate mcp section.
  expect(lock.mcp).toBeUndefined()

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  expect(listOutput.mcp).toMatchObject({
    configPath: realPath.join(workspaceRoot, 'agentplan.jsonc'),
    desiredTargets: ['opencode'],
    materializedTargets: ['opencode'],
    skippedUserOwnedArtifacts: [],
    divergedManagedArtifacts: [],
    staleManagedArtifacts: [],
  })
  expect(listOutput.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        artifactState: 'managed-in-sync',
        status: 'unchanged',
        reason: 'content-matches',
      }),
    ]),
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).not.toContain('MCP')

  const generatedOpencodeContent = realFs.readFileSync(
    realPath.join(workspaceRoot, 'opencode.json'),
    'utf8',
  )

  const noOpResult = runGenerate(workspaceRoot, ['--text'])

  expect(noOpResult.status).toBe(0)
  // A run that changes nothing on any surface collapses to a single line and
  // suppresses every section header, including the unchanged MCP rows.
  expect(noOpResult.stdout).toContain('No changes.')
  expect(noOpResult.stdout).not.toContain('MCP artifacts:')
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  ).toBe(generatedOpencodeContent)
})

test('a no-op generate leaves the lock and schema mtimes untouched', () => {
  // collectChanges ignores the lock and schema, so a settled run reports "No
  // changes". The write of those two files must be conditional on a byte diff,
  // otherwise their mtimes churn every run and contradict that report. Proven
  // the same way materialize proves an unchanged file write: the mtime is the
  // instrument, an unchanged mtime means nothing was written.
  const workspaceRoot = makeTempWorkspace()
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const schemaPath = realPath.join(workspaceRoot, 'agentplan.schema.json')

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  expect(realFs.existsSync(lockPath)).toBe(true)
  expect(realFs.existsSync(schemaPath)).toBe(true)
  const lockMtime = realFs.statSync(lockPath).mtimeMs
  const schemaMtime = realFs.statSync(schemaPath).mtimeMs

  const noOpResult = runGenerate(workspaceRoot, ['--text'])

  expect(noOpResult.status).toBe(0)
  expect(noOpResult.stdout).toContain('No changes.')
  // The second run rewrote neither file, so both mtimes are exactly preserved.
  expect(realFs.statSync(lockPath).mtimeMs).toBe(lockMtime)
  expect(realFs.statSync(schemaPath).mtimeMs).toBe(schemaMtime)

  // A real config change still rewrites the lock: the conditional write only
  // skips a byte-identical no-op, it does not stop legitimate updates. Adding a
  // server changes the MCP ownership ledger, so the lock content differs; the
  // content diff is the deterministic proof of the rewrite. (The schema mirrors
  // the config's shape, not its server list, so it stays byte-identical here,
  // which is itself the conditional write doing its job.)
  const lockBefore = realFs.readFileSync(lockPath, 'utf8')

  writeWorkspaceMcpConfig(workspaceRoot, {
    docs: { command: 'node', args: ['docs-server.js'] },
    extra: { command: 'node', args: ['extra-server.js'] },
  })
  const changedResult = runGenerate(workspaceRoot, ['--text'])

  expect(changedResult.status).toBe(0)
  expect(changedResult.stdout).not.toContain('No changes.')
  expect(realFs.readFileSync(lockPath, 'utf8')).not.toBe(lockBefore)
})

test('lock entries exist only for owned artifacts', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  const lock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  // Only the owned opencode artifact gets an MCP ledger entry in the unified
  // artifacts section, carrying exactly the ownership-proof fields and nothing
  // else (id, path, kind, contentHash).
  const mcpEntries = (lock.artifacts as Array<{ id: string }>).filter((entry) =>
    entry.id.startsWith('mcp:'),
  )

  expect(mcpEntries).toHaveLength(1)
  const [entry] = mcpEntries

  expect(Object.keys(entry).sort()).toEqual([
    'contentHash',
    'id',
    'kind',
    'path',
  ])
  expect(entry).toEqual({
    id: 'mcp:opencode',
    path: 'opencode.json',
    kind: 'file',
    contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
  })
  const lockedTargetIds = mcpLockEntries(lock).map((target) => target.targetId)

  for (const unownedTargetId of ['claudeCode', 'cursor', 'junie', 'codex']) {
    expect(lockedTargetIds).not.toContain(unownedTargetId)
  }

  // MCP ownership lives in the unified ledger; there is no separate mcp section.
  expect(lock.mcp).toBeUndefined()
})

test('generate dry-run JSON reports MCP artifact states without writing', () => {
  const workspaceRoot = makeTempWorkspace()

  const result = runGenerate(workspaceRoot, ['--dry-run', '--json'])

  expect(result.status).toBe(0)
  const output = JSON.parse(result.stdout)

  expect(output).toMatchObject({
    configPath: realPath.join(workspaceRoot, 'agentplan.jsonc'),
    dryRun: true,
    noOp: false,
  })
  expect(output.mcpArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        state: 'created',
        status: 'write',
        reason: 'target-enabled',
      }),
    ]),
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(false)
})

test('generate preserves user-owned Claude Code MCP artifacts', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled', claudeCode: 'enabled' },
    servers: {
      docs: { command: 'node', args: ['docs-server.js'] },
    },
  })
  const userMcpServers = `${JSON.stringify(
    { mcpServers: { user: { command: 'node', args: ['user.js'] } } },
    null,
    2,
  )}\n`

  realFs.writeFileSync(
    realPath.join(workspaceRoot, '.mcp.json'),
    userMcpServers,
  )

  const generateResult = runGenerate(workspaceRoot, ['--text'])

  expect(generateResult.status).toBe(0)
  expect(generateResult.stdout).toMatch(
    /preserved-user-owned\s+claudeCode\s+\.mcp\.json/,
  )
  expect(generateResult.stderr).toContain(
    'Preserving existing .mcp.json because it is not managed by agentplan.lock.json',
  )
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, '.mcp.json'), 'utf8'),
  ).toBe(userMcpServers)

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  expect(listOutput.mcp.skippedUserOwnedArtifacts).toEqual(['claudeCode'])
  expect(listOutput.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'claudeCode',
        artifactPath: '.mcp.json',
        artifactState: 'user-owned-preserved',
        reason: 'user-owned-artifact',
      }),
    ]),
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).toContain(
    'user-owned MCP artifact preserved: .mcp.json',
  )
})

test('generate leaves user-owned artifacts at disabled targets alone across repeated runs', () => {
  // Regression: the lock records a hashless reporting entry for skipped
  // targets. A second run must not read that entry back as ownership and plan
  // the user's own file as a removal of managed content.
  const workspaceRoot = makeTempWorkspace()
  const userCursorConfig = `${JSON.stringify(
    { mcpServers: { user: { command: 'node', args: ['user.js'] } } },
    null,
    2,
  )}\n`

  realFs.mkdirSync(realPath.join(workspaceRoot, '.cursor'))
  realFs.writeFileSync(
    realPath.join(workspaceRoot, '.cursor/mcp.json'),
    userCursorConfig,
  )

  const firstRun = runGenerate(workspaceRoot, ['--json'])

  expect(firstRun.status).toBe(0)
  expect(JSON.parse(firstRun.stdout).mcpArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'cursor',
        artifactPath: '.cursor/mcp.json',
        state: 'skipped-inactive',
      }),
    ]),
  )

  const secondRun = runGenerate(workspaceRoot, ['--json'])

  expect(secondRun.status).toBe(0)
  const secondArtifacts = JSON.parse(secondRun.stdout).mcpArtifacts

  expect(secondArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'cursor',
        artifactPath: '.cursor/mcp.json',
        state: 'skipped-inactive',
      }),
    ]),
  )
  // The user's cursor file is never planned as a managed removal.
  const cursorRemoved = secondArtifacts.some(
    (artifact: { targetId: string; state: string }) =>
      artifact.targetId === 'cursor' && artifact.state === 'removed',
  )

  expect(cursorRemoved).toBe(false)
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  ).toBe(userCursorConfig)

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  expect(listOutput.mcp.staleManagedArtifacts).toEqual([])

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).not.toContain('stale managed MCP artifact')
})

test('generate re-adopts managed artifacts after another agentplan version rewrites the lock', () => {
  // Branch-switch regression: an agentplan without MCP support rewrites the
  // lock wholesale, dropping the mcp section while the managed artifacts stay
  // on disk. Back on this version, byte-identical artifacts must be re-adopted
  // as managed instead of being permanently demoted to user-owned.
  const workspaceRoot = makeTempWorkspace()
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  const managedContent = realFs.readFileSync(
    realPath.join(workspaceRoot, 'opencode.json'),
    'utf8',
  )

  const lockWithoutMcp = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))

  // Simulate the MCP-unaware version: it rewrites the unified ledger without the
  // mcp ownership entries (and there is no separate mcp section to drop).
  lockWithoutMcp.artifacts = (
    lockWithoutMcp.artifacts as Array<{ id: string }>
  ).filter((entry) => !entry.id.startsWith('mcp:'))
  realFs.writeFileSync(lockPath, `${JSON.stringify(lockWithoutMcp, null, 2)}\n`)

  const readoptResult = runGenerate(workspaceRoot, ['--text'])

  expect(readoptResult.status).toBe(0)
  // The artifact is re-adopted as managed without any byte change, so the run
  // is a no-op: it collapses to "No changes." instead of an unchanged row.
  expect(readoptResult.stdout).toContain('No changes.')
  expect(readoptResult.stdout).not.toContain('MCP artifacts:')
  expect(readoptResult.stdout).not.toMatch(/preserved-user-owned/)
  expect(readoptResult.stderr).not.toMatch(/[Pp]reserving existing/)

  const readoptedLock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))

  // Re-adoption restores the ownership ledger entry for the unchanged artifact.
  expect(mcpLockEntries(readoptedLock)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]),
  )
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)

  // Ownership is genuinely re-established: a config change updates the
  // artifact instead of preserving it as user-owned.
  writeWorkspaceConfig(workspaceRoot, ['renamed-docs-server.js'])
  const updateResult = runGenerate(workspaceRoot, ['--text'])

  expect(updateResult.status).toBe(0)
  expect(updateResult.stdout).toMatch(/updated\s+opencode\s+opencode\.json/)
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  ).not.toBe(managedContent)
})

test('generate protects lock-owned Claude Code MCP artifacts through lifecycle changes', () => {
  const workspaceRoot = makeTempWorkspace()
  const secret = 'agentplan-claude-local-secret'

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled', claudeCode: 'enabled' },
    servers: {
      docs: {
        command: 'node',
        args: ['docs-server.js'],
        env: { DOCS_TOKEN: secret },
      },
    },
  })

  const dryRunResult = runGenerate(workspaceRoot, ['--dry-run', '--json'])

  expect(dryRunResult.status).toBe(0)
  expect(dryRunResult.stdout).not.toContain(secret)
  expect(JSON.parse(dryRunResult.stdout).mcpArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'claudeCode',
        artifactPath: '.mcp.json',
        state: 'created',
      }),
    ]),
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    false,
  )

  const initialResult = runGenerate(workspaceRoot, ['--text'])

  expect(initialResult.status).toBe(0)
  expect(initialResult.stdout).toMatch(/created\s+claudeCode\s+\.mcp\.json/)
  expect(initialResult.stdout + initialResult.stderr).not.toContain(secret)
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )

  const mcpPath = realPath.join(workspaceRoot, '.mcp.json')
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const initialMcp = JSON.parse(realFs.readFileSync(mcpPath, 'utf8'))
  const initialLock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))
  const initialTarget = mcpLockEntries(initialLock).find(
    (target) => target.targetId === 'claudeCode',
  )

  expect(initialMcp).toEqual({
    mcpServers: {
      docs: {
        command: 'node',
        args: ['docs-server.js'],
        env: { DOCS_TOKEN: secret },
      },
    },
  })
  expect(initialTarget).toMatchObject({
    artifactPath: '.mcp.json',
    contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
  })
  expect(JSON.stringify(initialLock)).not.toContain(secret)

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled', claudeCode: 'enabled' },
    servers: {
      docs: { command: 'node', args: ['new-docs-server.js'] },
    },
  })
  const updateResult = runGenerate(workspaceRoot, ['--text'])
  const updatedMcp = JSON.parse(realFs.readFileSync(mcpPath, 'utf8'))
  const updatedLock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))
  const updatedTarget = mcpLockEntries(updatedLock).find(
    (target) => target.targetId === 'claudeCode',
  )

  expect(updateResult.status).toBe(0)
  expect(updateResult.stdout).toMatch(/updated\s+claudeCode\s+\.mcp\.json/)
  expect(updatedMcp.mcpServers.docs).toEqual({
    command: 'node',
    args: ['new-docs-server.js'],
  })
  expect(updatedTarget?.contentHash).not.toBe(initialTarget?.contentHash)

  const manualContent = '{"mcpServers":{"manual":{"command":"node"}}}\n'

  realFs.writeFileSync(mcpPath, manualContent)
  const driftDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(driftDoctorResult.status).toBe(1)
  expect(driftDoctorResult.stderr).toContain(
    'diverged managed MCP artifact .mcp.json',
  )

  const driftGenerateResult = runGenerate(workspaceRoot, ['--text'])

  expect(driftGenerateResult.status).toBe(0)
  expect(driftGenerateResult.stdout).toMatch(
    /preserved-drifted\s+claudeCode\s+\.mcp\.json/,
  )
  expect(realFs.readFileSync(mcpPath, 'utf8')).toBe(manualContent)

  realFs.unlinkSync(mcpPath)
  const recoveryResult = runGenerate(workspaceRoot, ['--text'])

  expect(recoveryResult.status).toBe(0)
  expect(recoveryResult.stdout).toMatch(/created\s+claudeCode\s+\.mcp\.json/)
  expect(
    JSON.parse(realFs.readFileSync(mcpPath, 'utf8')).mcpServers.docs,
  ).toEqual({
    command: 'node',
    args: ['new-docs-server.js'],
  })

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled', claudeCode: 'disabled' },
    servers: {
      docs: { command: 'node', args: ['new-docs-server.js'] },
    },
  })
  const cleanupResult = runGenerate(workspaceRoot, ['--text'])

  expect(cleanupResult.status).toBe(0)
  expect(cleanupResult.stdout).toMatch(/removed\s+claudeCode\s+\.mcp\.json/)
  expect(realFs.existsSync(mcpPath)).toBe(false)
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)
})

test('generate protects lock-owned Codex MCP artifacts through lifecycle changes', () => {
  const workspaceRoot = makeTempWorkspace()
  const codexDir = realPath.join(workspaceRoot, '.codex')
  const codexPath = realPath.join(codexDir, 'config.toml')
  const userCodexContent = '# user-owned Codex config\n'

  realFs.mkdirSync(codexDir, { recursive: true })
  realFs.writeFileSync(codexPath, userCodexContent)
  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled', codex: 'enabled' },
    servers: {
      archived: {
        enabled: false,
        url: 'https://inactive.example.com/secret',
        headers: { Authorization: 'Bearer inactive-codex-secret' },
      },
      docs: {
        command: 'node',
        args: ['scripts/mcp/docs.js'],
        cwd: '.',
        env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
        timeoutMs: 5000,
      },
      search: {
        url: 'https://mcp.example.com/search',
        headers: { 'X-Acme-Workspace': '${WORKSPACE_ID}' },
        oauth: {
          scopes: ['search.read'],
          resource: 'https://mcp.example.com',
        },
      },
    },
  })

  const preservedResult = runGenerate(workspaceRoot, ['--text'])

  expect(preservedResult.status).toBe(0)
  expect(preservedResult.stdout).toMatch(
    /preserved-user-owned\s+codex\s+\.codex\/config\.toml/,
  )
  expect(realFs.readFileSync(codexPath, 'utf8')).toBe(userCodexContent)

  const preservedListResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(preservedListResult.status).toBe(0)
  expect(JSON.parse(preservedListResult.stdout).mcp).toMatchObject({
    desiredTargets: ['codex'],
    materializedTargets: [],
    skippedUserOwnedArtifacts: ['codex'],
  })

  const preservedDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(preservedDoctorResult.status).toBe(0)
  expect(preservedDoctorResult.stderr).toContain(
    'Warning: user-owned MCP artifact preserved: .codex/config.toml',
  )

  realFs.unlinkSync(codexPath)
  const createdResult = runGenerate(workspaceRoot, ['--text'])

  expect(createdResult.status).toBe(0)
  expect(createdResult.stdout).toMatch(
    /created\s+codex\s+\.codex\/config\.toml/,
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )

  const codexContent = realFs.readFileSync(codexPath, 'utf8')

  expect(codexContent).toBe(`[mcp_servers."archived"]
enabled = false

[mcp_servers."docs"]
command = "node"
args = ["scripts/mcp/docs.js"]
cwd = "."
enabled = true
startup_timeout_ms = 5000

[mcp_servers."docs".env]
DOCS_TOKEN = "\${DOCS_TOKEN}"

[mcp_servers."search"]
url = "https://mcp.example.com/search"
enabled = true
scopes = ["search.read"]
oauth_resource = "https://mcp.example.com"

[mcp_servers."search".http_headers]
X-Acme-Workspace = "\${WORKSPACE_ID}"
`)
  expect(codexContent).not.toContain('inactive-codex-secret')

  const lock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  expect(mcpLockEntries(lock)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'codex',
        artifactPath: '.codex/config.toml',
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]),
  )
  // MCP ownership lives in the unified ledger; there is no separate mcp section.
  expect(lock.mcp).toBeUndefined()

  const settledResult = runGenerate(workspaceRoot, ['--text'])

  expect(settledResult.status).toBe(0)
  // Nothing changed on any surface, so the settled run collapses to one line.
  expect(settledResult.stdout).toContain('No changes.')
  expect(settledResult.stdout).not.toContain('MCP artifacts:')
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)

  realFs.writeFileSync(codexPath, `${codexContent}# user drift\n`)
  const driftDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(driftDoctorResult.status).toBe(1)
  expect(driftDoctorResult.stderr).toContain(
    'Error: diverged managed MCP artifact .codex/config.toml',
  )
  const driftGenerateResult = runGenerate(workspaceRoot, ['--text'])

  expect(driftGenerateResult.status).toBe(0)
  expect(driftGenerateResult.stdout).toMatch(
    /preserved-drifted\s+codex\s+\.codex\/config\.toml/,
  )

  realFs.unlinkSync(codexPath)
  const recoveryResult = runGenerate(workspaceRoot, ['--text'])

  expect(recoveryResult.status).toBe(0)
  expect(recoveryResult.stdout).toMatch(
    /created\s+codex\s+\.codex\/config\.toml/,
  )
  expect(realFs.readFileSync(codexPath, 'utf8')).toBe(codexContent)

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { codex: 'disabled' },
    servers: {
      docs: { command: 'node', args: ['scripts/mcp/docs.js'] },
    },
  })
  const cleanupResult = runGenerate(workspaceRoot, ['--text'])

  expect(cleanupResult.status).toBe(0)
  expect(cleanupResult.stdout).toMatch(
    /removed\s+codex\s+\.codex\/config\.toml/,
  )
  expect(realFs.existsSync(codexPath)).toBe(false)

  realFs.rmSync(codexDir, { force: true, recursive: true })
  realFs.writeFileSync(codexDir, 'blocked')
  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled', codex: 'enabled' },
    servers: {
      docs: { command: 'node', args: ['scripts/mcp/docs.js'] },
    },
  })
  const blockedResult = runGenerate(workspaceRoot, ['--text'])

  expect(blockedResult.status).toBe(0)
  expect(blockedResult.stdout).toMatch(
    /preserved-user-owned\s+codex\s+\.codex\/config\.toml/,
  )
  expect(realFs.readFileSync(codexDir, 'utf8')).toBe('blocked')
})

test('generate reports Codex dry-run update and stale list states', () => {
  const workspaceRoot = makeTempWorkspace()
  const codexPath = realPath.join(workspaceRoot, '.codex/config.toml')

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled', codex: 'enabled' },
    servers: {
      docs: { command: 'node', args: ['docs-server.js'] },
    },
  })

  const dryRunCreateResult = runGenerate(workspaceRoot, ['--dry-run', '--json'])

  expect(dryRunCreateResult.status).toBe(0)
  expect(JSON.parse(dryRunCreateResult.stdout).mcpArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'codex',
        artifactPath: '.codex/config.toml',
        state: 'created',
        status: 'write',
        reason: 'target-enabled',
      }),
    ]),
  )
  expect(realFs.existsSync(codexPath)).toBe(false)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(false)

  const createResult = runGenerate(workspaceRoot, ['--text'])

  expect(createResult.status).toBe(0)
  expect(createResult.stdout).toMatch(/created\s+codex\s+\.codex\/config\.toml/)
  const initialContent = realFs.readFileSync(codexPath, 'utf8')

  const noOpResult = runGenerate(workspaceRoot, ['--text'])

  expect(noOpResult.status).toBe(0)
  expect(noOpResult.stdout).toContain('No changes.')
  expect(noOpResult.stdout).not.toContain('MCP artifacts:')
  expect(realFs.readFileSync(codexPath, 'utf8')).toBe(initialContent)

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled', codex: 'enabled' },
    servers: {
      docs: { command: 'node', args: ['new-docs-server.js'] },
    },
  })

  const staleListResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(staleListResult.status).toBe(0)
  const staleList = JSON.parse(staleListResult.stdout)

  expect(staleList.mcp).toMatchObject({
    desiredTargets: ['codex'],
    materializedTargets: ['codex'],
    staleManagedArtifacts: ['codex'],
  })
  expect(staleList.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'codex',
        artifactPath: '.codex/config.toml',
        artifactState: 'stale-managed',
        status: 'update',
        reason: 'content-outdated',
      }),
    ]),
  )

  const staleDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(staleDoctorResult.status).toBe(1)
  expect(staleDoctorResult.stderr).toContain(
    'Error: stale managed MCP artifact .codex/config.toml',
  )

  const dryRunUpdateResult = runGenerate(workspaceRoot, ['--dry-run', '--json'])

  expect(dryRunUpdateResult.status).toBe(0)
  expect(JSON.parse(dryRunUpdateResult.stdout).mcpArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'codex',
        artifactPath: '.codex/config.toml',
        state: 'updated',
        status: 'update',
        reason: 'content-outdated',
      }),
    ]),
  )
  expect(realFs.readFileSync(codexPath, 'utf8')).toBe(initialContent)

  const updateResult = runGenerate(workspaceRoot, ['--text'])

  expect(updateResult.status).toBe(0)
  expect(updateResult.stdout).toMatch(/updated\s+codex\s+\.codex\/config\.toml/)
  expect(realFs.readFileSync(codexPath, 'utf8')).toContain(
    'args = ["new-docs-server.js"]',
  )
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)
})

// Cursor and Junie share an identical lifecycle on the mcpServers family (same
// phases, same runtime-OAuth behavior), differing only in artifact path and the
// nested-directory pruning. They are parametrized here. Claude Code, Codex, and
// opencode have structurally different lifecycle tests (secret/dry-run, TOML
// format, default-on enablement) and intentionally stay separate above.
type McpServersLifecycleCase = {
  label: 'cursor' | 'junie'
  dir: string
  artifactPath: string
  prunedDirs: string[]
}

const mcpServersLifecycleCases: McpServersLifecycleCase[] = [
  {
    label: 'cursor',
    dir: '.cursor',
    artifactPath: '.cursor/mcp.json',
    prunedDirs: [],
  },
  {
    label: 'junie',
    dir: '.junie/mcp',
    artifactPath: '.junie/mcp/mcp.json',
    prunedDirs: ['.junie/mcp'],
  },
]

function mcpLifecycleLine(
  verb: string,
  label: string,
  artifactPath: string,
): RegExp {
  return new RegExp(
    `${verb}\\s+${label}\\s+${artifactPath.replace(/\./g, '\\.')}`,
  )
}

describe.each(mcpServersLifecycleCases)(
  'generate protects lock-owned $label MCP artifacts through lifecycle changes',
  ({ label, dir, artifactPath, prunedDirs }) => {
    test('preserves user-owned, creates, updates, preserves drift, recovers, cleans up, and materializes OAuth at runtime', () => {
      const workspaceRoot = makeTempWorkspace()
      const artifactDir = realPath.join(workspaceRoot, dir)
      const fullPath = realPath.join(workspaceRoot, artifactPath)
      const userContent = `${JSON.stringify(
        { mcpServers: { user: { command: 'node', args: ['user.js'] } } },
        null,
        2,
      )}\n`

      realFs.mkdirSync(artifactDir, { recursive: true })
      realFs.writeFileSync(fullPath, userContent)
      writeWorkspaceMcpConfig(workspaceRoot, {
        targets: { opencode: 'disabled', [label]: 'enabled' },
        servers: {
          archived: {
            enabled: false,
            url: 'https://inactive.example.com/secret',
            headers: { Authorization: `Bearer inactive-${label}-secret` },
          },
          docs: {
            command: 'node',
            args: ['scripts/mcp/docs.js'],
            env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          },
          search: {
            url: 'https://mcp.example.com/search',
            headers: { 'X-Acme-Workspace': '${WORKSPACE_ID}' },
          },
        },
      })

      const preservedResult = runGenerate(workspaceRoot, ['--text'])

      expect(preservedResult.status).toBe(0)
      expect(preservedResult.stdout).toMatch(
        mcpLifecycleLine('preserved-user-owned', label, artifactPath),
      )
      expect(realFs.readFileSync(fullPath, 'utf8')).toBe(userContent)

      const preservedList = JSON.parse(
        runAgentplan(workspaceRoot, ['list', '--json']).stdout,
      )

      expect(preservedList.mcp).toMatchObject({
        desiredTargets: [label],
        materializedTargets: [],
        skippedUserOwnedArtifacts: [label],
      })
      const preservedDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

      expect(preservedDoctorResult.status).toBe(0)
      expect(preservedDoctorResult.stderr).toContain(
        `Warning: user-owned MCP artifact preserved: ${artifactPath}`,
      )

      realFs.unlinkSync(fullPath)
      const createdResult = runGenerate(workspaceRoot, ['--text'])

      expect(createdResult.status).toBe(0)
      expect(createdResult.stdout).toMatch(
        mcpLifecycleLine('created', label, artifactPath),
      )
      expect(
        realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json')),
      ).toBe(false)
      const createdContent = realFs.readFileSync(fullPath, 'utf8')

      expect(JSON.parse(createdContent)).toEqual({
        mcpServers: {
          docs: {
            command: 'node',
            args: ['scripts/mcp/docs.js'],
            env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          },
          search: {
            url: 'https://mcp.example.com/search',
            headers: { 'X-Acme-Workspace': '${WORKSPACE_ID}' },
          },
        },
      })
      expect(createdContent).not.toContain('archived')
      expect(createdContent).not.toContain(`inactive-${label}-secret`)

      const createdLock = JSON.parse(
        realFs.readFileSync(
          realPath.join(workspaceRoot, 'agentplan.lock.json'),
          'utf8',
        ),
      )

      expect(mcpLockEntries(createdLock)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            targetId: label,
            artifactPath,
            contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          }),
        ]),
      )
      // MCP ownership lives in the unified ledger; no separate mcp section.
      expect(createdLock.mcp).toBeUndefined()

      const settledResult = runGenerate(workspaceRoot, ['--text'])

      expect(settledResult.status).toBe(0)
      // Nothing changed on any surface, so the settled run collapses to one
      // line instead of showing the artifact as an unchanged row.
      expect(settledResult.stdout).toContain('No changes.')
      expect(settledResult.stdout).not.toContain('MCP artifacts:')
      expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)

      writeWorkspaceMcpConfig(workspaceRoot, {
        targets: { opencode: 'disabled', [label]: 'enabled' },
        servers: {
          docs: {
            command: 'node',
            args: ['new-docs-server.js'],
          },
        },
      })
      const staleList = JSON.parse(
        runAgentplan(workspaceRoot, ['list', '--json']).stdout,
      )

      expect(staleList.mcp).toMatchObject({
        desiredTargets: [label],
        materializedTargets: [label],
        staleManagedArtifacts: [label],
      })
      const staleDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

      expect(staleDoctorResult.status).toBe(1)
      expect(staleDoctorResult.stderr).toContain(
        `Error: stale managed MCP artifact ${artifactPath}`,
      )
      const updateResult = runGenerate(workspaceRoot, ['--text'])

      expect(updateResult.status).toBe(0)
      expect(updateResult.stdout).toMatch(
        mcpLifecycleLine('updated', label, artifactPath),
      )
      const updatedContent = realFs.readFileSync(fullPath, 'utf8')

      expect(JSON.parse(updatedContent).mcpServers.docs.args).toEqual([
        'new-docs-server.js',
      ])

      const manualContent = `${updatedContent}{"drift":true}\n`

      realFs.writeFileSync(fullPath, manualContent)
      const driftDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

      expect(driftDoctorResult.status).toBe(1)
      expect(driftDoctorResult.stderr).toContain(
        `Error: diverged managed MCP artifact ${artifactPath}`,
      )
      const driftGenerateResult = runGenerate(workspaceRoot, ['--text'])

      expect(driftGenerateResult.status).toBe(0)
      expect(driftGenerateResult.stdout).toMatch(
        mcpLifecycleLine('preserved-drifted', label, artifactPath),
      )
      expect(realFs.readFileSync(fullPath, 'utf8')).toBe(manualContent)

      realFs.unlinkSync(fullPath)
      const recoveryResult = runGenerate(workspaceRoot, ['--text'])

      expect(recoveryResult.status).toBe(0)
      expect(recoveryResult.stdout).toMatch(
        mcpLifecycleLine('created', label, artifactPath),
      )
      expect(
        JSON.parse(realFs.readFileSync(fullPath, 'utf8')).mcpServers.docs,
      ).toEqual({ command: 'node', args: ['new-docs-server.js'] })

      writeWorkspaceMcpConfig(workspaceRoot, {
        targets: { [label]: 'disabled' },
        servers: {
          docs: {
            command: 'node',
            args: ['new-docs-server.js'],
          },
        },
      })
      const cleanupResult = runGenerate(workspaceRoot, ['--text'])

      expect(cleanupResult.status).toBe(0)
      expect(cleanupResult.stdout).toMatch(
        mcpLifecycleLine('removed', label, artifactPath),
      )
      expect(realFs.existsSync(fullPath)).toBe(false)
      for (const pruned of prunedDirs) {
        expect(realFs.existsSync(realPath.join(workspaceRoot, pruned))).toBe(
          false,
        )
      }

      writeWorkspaceMcpConfig(workspaceRoot, {
        targets: { opencode: 'disabled', [label]: 'enabled' },
        servers: {
          auth: {
            url: 'https://mcp.example.com/auth',
            oauth: { scopes: ['repo'] },
          },
        },
      })
      const oauthResult = runGenerate(workspaceRoot, ['--text'])

      expect(oauthResult.status).toBe(0)
      expect(oauthResult.stdout).toMatch(
        mcpLifecycleLine('created', label, artifactPath),
      )
      const oauthContent = realFs.readFileSync(fullPath, 'utf8')

      expect(JSON.parse(oauthContent)).toEqual({
        mcpServers: { auth: { url: 'https://mcp.example.com/auth' } },
      })
      expect(oauthContent).not.toContain('oauth')
      expect(oauthContent).not.toContain('scopes')
    })
  },
)

test('generate keeps no-MCP workspaces free of MCP artifacts', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceNoMcpConfig(workspaceRoot)

  const dryRunResult = runGenerate(workspaceRoot, ['--dry-run', '--json'])

  expect(dryRunResult.status).toBe(0)
  const dryRunOutput = JSON.parse(dryRunResult.stdout)

  expect(dryRunOutput).toMatchObject({ dryRun: true, noOp: true })
  expect(dryRunOutput.mcpArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        artifactPath: 'opencode.json',
        state: 'skipped-inactive',
      }),
      expect.objectContaining({
        artifactPath: '.mcp.json',
        state: 'skipped-inactive',
      }),
      expect.objectContaining({
        artifactPath: '.junie/mcp/mcp.json',
        state: 'skipped-inactive',
      }),
    ]),
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'AGENTS.md'))).toBe(
    false,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(false)
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    false,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.junie/mcp/mcp.json')),
  ).toBe(false)

  const generateResult = runGenerate(workspaceRoot, ['--text'])

  expect(generateResult.status).toBe(0)
  // The first generate of a no-MCP workspace still creates AGENTS.md, so it is
  // not a no-op: the report names the AGENTS.md change and shows no MCP rows.
  expect(generateResult.stdout).toContain('AGENTS.md updated')
  expect(generateResult.stdout).not.toContain('No changes.')
  expect(generateResult.stdout).not.toContain('MCP artifacts:')
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'AGENTS.md'))).toBe(
    true,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(true)
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    false,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.junie/mcp/mcp.json')),
  ).toBe(false)

  const generatedAgents = realFs.readFileSync(
    realPath.join(workspaceRoot, 'AGENTS.md'),
    'utf8',
  )

  const generatedLock = realFs.readFileSync(
    realPath.join(workspaceRoot, 'agentplan.lock.json'),
    'utf8',
  )

  const lock = JSON.parse(generatedLock)

  // Skipped targets get no ledger entry; their state is recomputed live.
  expect(mcpLockEntries(lock)).toEqual([])

  const repeatResult = runGenerate(workspaceRoot, ['--text'])

  expect(repeatResult.status).toBe(0)
  expect(repeatResult.stdout).toContain('No changes.')
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, 'AGENTS.md'), 'utf8'),
  ).toBe(generatedAgents)
  const settledLock = realFs.readFileSync(
    realPath.join(workspaceRoot, 'agentplan.lock.json'),
    'utf8',
  )

  const settledLockJson = JSON.parse(settledLock)

  // The repeat run still records no ownership for skipped targets, so no
  // phantom missing artifact is ever reported.
  expect(mcpLockEntries(settledLockJson)).toEqual([])

  const secondRepeatResult = runGenerate(workspaceRoot, ['--text'])

  expect(secondRepeatResult.status).toBe(0)
  expect(secondRepeatResult.stdout).toContain('No changes.')
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, 'AGENTS.md'), 'utf8'),
  ).toBe(generatedAgents)
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  ).toBe(settledLock)
})

test('generate says when MCP artifacts are already unchanged', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain('No changes.')
  expect(result.stdout).not.toContain('MCP artifacts:')
})

test('generate lists harness surface and skill bridge changes under their sections', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceHarnessConfig(workspaceRoot, {
    claudeCode: 'enabled',
    opencode: 'disabled',
  })

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  // The first generate writes AGENTS.md, copies it to CLAUDE.md, and links the
  // Claude skills bridge: each change appears under the right section.
  expect(result.stdout).toContain('AGENTS.md updated')
  expect(result.stdout).toContain('Harness surfaces:')
  expect(result.stdout).toMatch(/written\s+CLAUDE\.md/)
  expect(result.stdout).toMatch(/linked\s+\.claude\/skills/)
  expect(result.stdout).not.toContain('No changes.')
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'CLAUDE.md'))).toBe(
    true,
  )
  expect(
    realFs
      .lstatSync(realPath.join(workspaceRoot, '.claude/skills'))
      .isSymbolicLink(),
  ).toBe(true)

  // A second run changes nothing on any surface and collapses to one line: the
  // already-correct copy and link report 'unchanged' and produce no text rows.
  const settledResult = runGenerate(workspaceRoot, ['--text'])

  expect(settledResult.status).toBe(0)
  expect(settledResult.stdout).toContain('No changes.')
  expect(settledResult.stdout).not.toContain('Harness surfaces:')

  // The JSON report carries the unified no-op signal and the per-surface
  // outcomes. The harness planner adopts byte-identical content at plan time,
  // so a settled run emits no harness operations at all.
  const settledJson = JSON.parse(runGenerate(workspaceRoot, ['--json']).stdout)

  expect(settledJson.noOp).toBe(true)
  expect(settledJson.agents).toBe('unchanged')
  expect(settledJson.harnessArtifacts).toEqual([])
  expect(settledJson.skillArtifacts).toEqual([])
})

test('generate preserves user-owned opencode.json across CLI surfaces', () => {
  const workspaceRoot = makeTempWorkspace()
  const userOpencode = '{"theme":"user"}\n'

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'opencode.json'),
    userOpencode,
  )

  const generateResult = runGenerate(workspaceRoot, ['--text'])

  expect(generateResult.status).toBe(0)
  expect(generateResult.stdout).toMatch(
    /preserved-user-owned\s+opencode\s+opencode\.json/,
  )
  expect(generateResult.stderr).toContain(
    'Preserving existing opencode.json because it is not managed by agentplan.lock.json',
  )
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  ).toBe(userOpencode)
  expect(JSON.parse(userOpencode)).toEqual({ theme: 'user' })

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  expect(listOutput.mcp.skippedUserOwnedArtifacts).toEqual(['opencode'])
  expect(listOutput.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        artifactState: 'user-owned-preserved',
        reason: 'user-owned-artifact',
      }),
    ]),
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).toContain(
    'user-owned MCP artifact preserved: opencode.json',
  )
  expect(doctorResult.stderr).not.toContain('overwrite')
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  ).toBe(userOpencode)
})

test('generate protects lock-owned opencode.json through update drift and recovery', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  const initialLock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  const initialHash = mcpLockEntries(initialLock).find(
    (target) => target.targetId === 'opencode',
  )?.contentHash

  writeWorkspaceConfig(workspaceRoot, ['new-docs-server.js'])
  const updateResult = runGenerate(workspaceRoot, ['--text'])
  const updatedOpencode = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  const updatedLock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  const updatedTarget = mcpLockEntries(updatedLock).find(
    (target) => target.targetId === 'opencode',
  )

  expect(updateResult.status).toBe(0)
  expect(updateResult.stdout).toMatch(/updated\s+opencode\s+opencode\.json/)
  expect(updatedOpencode.mcp.docs.command).toEqual([
    'node',
    'new-docs-server.js',
  ])
  expect(updatedTarget?.contentHash).not.toBe(initialHash)

  const manualContent = '{"theme":"manual"}\n'

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'opencode.json'),
    manualContent,
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(1)
  expect(doctorResult.stderr).toContain(
    'diverged managed MCP artifact opencode.json',
  )

  const driftGenerateResult = runGenerate(workspaceRoot, ['--text'])

  expect(driftGenerateResult.status).toBe(0)
  expect(driftGenerateResult.stdout).toMatch(
    /preserved-drifted\s+opencode\s+opencode\.json/,
  )
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  ).toBe(manualContent)

  const driftLock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  // Drift-preserved targets get no ledger entry; ownership is dropped so the
  // drifted file is never reclaimed silently.
  expect(
    mcpLockEntries(driftLock).map((target) => target.targetId),
  ).not.toContain('opencode')

  realFs.unlinkSync(realPath.join(workspaceRoot, 'opencode.json'))
  const recoveryResult = runGenerate(workspaceRoot, ['--text'])
  const recoveredOpencode = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  expect(recoveryResult.status).toBe(0)
  expect(recoveryResult.stdout).toMatch(/created\s+opencode\s+opencode\.json/)
  expect(recoveredOpencode.mcp.docs.command).toEqual([
    'node',
    'new-docs-server.js',
  ])
})

test('generate handles disabled server toggles across CLI surfaces', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  const defaultEnabledOpencode = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  expect(defaultEnabledOpencode.mcp.docs.enabled).toBe(true)

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { claudeCode: 'enabled' },
    servers: {
      docs: {
        enabled: false,
        command: 'node',
        args: ['disabled-docs-server.js'],
        env: { TOKEN: 'inactive-secret' },
        timeoutMs: 5000,
      },
    },
  })
  const disabledResult = runGenerate(workspaceRoot, ['--text'])
  const disabledOpencode = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  expect(disabledResult.status).toBe(0)
  expect(disabledResult.stdout).toMatch(/updated\s+opencode\s+opencode\.json/)
  expect(disabledResult.stdout).toMatch(/created\s+claudeCode\s+\.mcp\.json/)
  expect(disabledOpencode.mcp.docs).toEqual({ enabled: false })
  expect(JSON.stringify(disabledOpencode)).not.toContain(
    'disabled-docs-server.js',
  )
  expect(JSON.stringify(disabledOpencode)).not.toContain('inactive-secret')
  expect(
    JSON.parse(
      realFs.readFileSync(realPath.join(workspaceRoot, '.mcp.json'), 'utf8'),
    ),
  ).toEqual({ mcpServers: {} })

  const disabledListResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(disabledListResult.status).toBe(0)
  const disabledList = JSON.parse(disabledListResult.stdout)

  expect(disabledList.mcp.servers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'docs',
        enabled: false,
        desiredTargets: ['opencode', 'claudeCode'],
        materializedTargets: ['opencode'],
        omittedTargets: ['claudeCode'],
      }),
    ]),
  )
  expect(disabledList.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'claudeCode',
        artifactPath: '.mcp.json',
        artifactState: 'managed-in-sync',
        reason: 'content-matches',
      }),
    ]),
  )

  const disabledDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(disabledDoctorResult.status).toBe(0)
  expect(disabledDoctorResult.stderr).not.toContain('claudeCode')

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { claudeCode: 'enabled' },
    servers: {
      docs: {
        enabled: true,
        command: 'node',
        args: ['enabled-docs-server.js'],
      },
    },
  })
  const reenabledResult = runGenerate(workspaceRoot, ['--text'])
  const reenabledOpencode = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  const reenabledListResult = runAgentplan(workspaceRoot, ['list', '--json'])
  const reenabledList = JSON.parse(reenabledListResult.stdout)

  expect(reenabledResult.status).toBe(0)
  expect(reenabledResult.stdout).toMatch(/updated\s+opencode\s+opencode\.json/)
  expect(reenabledOpencode.mcp.docs).toMatchObject({
    command: ['node', 'enabled-docs-server.js'],
    enabled: true,
  })
  expect(reenabledListResult.status).toBe(0)
  expect(reenabledList.mcp.servers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'docs',
        enabled: true,
        materializedTargets: ['opencode', 'claudeCode'],
        omittedTargets: [],
      }),
    ]),
  )
})

test('MCP artifact lock list and verify state stay consistent across surfaces', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { claudeCode: 'enabled' },
    servers: {
      archived: {
        enabled: false,
        url: 'https://inactive.example.com/mcp',
        headers: { Authorization: 'Bearer inactive-secret' },
      },
      docs: {
        command: 'node',
        args: ['docs-server.js'],
      },
    },
  })

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  const opencodePath = realPath.join(workspaceRoot, 'opencode.json')
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const opencodeText = realFs.readFileSync(opencodePath, 'utf8')
  const lockText = realFs.readFileSync(lockPath, 'utf8')
  const opencodeConfig = JSON.parse(opencodeText)
  const lock = JSON.parse(lockText)

  expect(opencodeConfig.mcp.docs).toMatchObject({
    command: ['node', 'docs-server.js'],
    enabled: true,
  })
  expect(opencodeConfig.mcp.archived).toEqual({ enabled: false })
  expect(opencodeText).not.toContain('inactive-secret')
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    true,
  )
  // MCP ownership lives in the unified ledger; there is no separate mcp section.
  expect(lock.mcp).toBeUndefined()

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  expect(listOutput.mcp.materializedTargets).toEqual(['opencode', 'claudeCode'])
  expect(listOutput.mcp.servers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'archived',
        enabled: false,
        materializedTargets: ['opencode'],
        omittedTargets: ['claudeCode'],
      }),
      expect.objectContaining({
        name: 'docs',
        enabled: true,
        materializedTargets: ['opencode', 'claudeCode'],
        omittedTargets: [],
      }),
    ]),
  )
  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).not.toContain('claudeCode')

  const repeatResult = runGenerate(workspaceRoot, ['--text'])

  expect(repeatResult.status).toBe(0)
  // The settled run changes nothing, so it collapses to a single line.
  expect(repeatResult.stdout).toContain('No changes.')
  expect(repeatResult.stdout).not.toContain('MCP artifacts:')
  expect(realFs.readFileSync(opencodePath, 'utf8')).toBe(opencodeText)
  const settledLockText = realFs.readFileSync(lockPath, 'utf8')

  // Unchanged targets stay in the ledger with their ownership proof.
  expect(mcpLockEntries(JSON.parse(settledLockText))).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]),
  )
  const secondRepeatResult = runGenerate(workspaceRoot, ['--text'])

  expect(secondRepeatResult.status).toBe(0)
  expect(realFs.readFileSync(opencodePath, 'utf8')).toBe(opencodeText)
  expect(realFs.readFileSync(lockPath, 'utf8')).toBe(settledLockText)

  const userMcpServersContent = `${JSON.stringify(
    { mcpServers: { user: { command: 'node', args: ['user.js'] } } },
    null,
    2,
  )}\n`

  realFs.writeFileSync(
    realPath.join(workspaceRoot, '.mcp.json'),
    userMcpServersContent,
  )
  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled', claudeCode: 'enabled' },
    servers: {
      docs: { command: 'node', args: ['docs-server.js'] },
    },
  })
  const removalResult = runGenerate(workspaceRoot, ['--text'])

  expect(removalResult.status).toBe(0)
  expect(removalResult.stdout).toMatch(/removed\s+opencode\s+opencode\.json/)
  expect(realFs.existsSync(opencodePath)).toBe(false)
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, '.mcp.json'), 'utf8'),
  ).toBe(userMcpServersContent)
})

test('generate materializes multiple MCP targets without schema leakage', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { claudeCode: 'enabled', junie: 'enabled' },
    servers: {
      docs: { command: 'node', args: ['docs-server.js'] },
    },
  })

  const generateResult = runGenerate(workspaceRoot, ['--json'])

  expect(generateResult.status).toBe(0)
  const generateOutput = JSON.parse(generateResult.stdout)

  expect(generateOutput.mcpArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        state: 'created',
      }),
      expect.objectContaining({
        targetId: 'claudeCode',
        artifactPath: '.mcp.json',
        state: 'created',
      }),
      expect.objectContaining({
        targetId: 'junie',
        artifactPath: '.junie/mcp/mcp.json',
        state: 'created',
      }),
    ]),
  )

  const opencodeConfig = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  expect(opencodeConfig).toMatchObject({
    $schema: 'https://opencode.ai/config.json',
    mcp: {
      docs: { command: ['node', 'docs-server.js'] },
    },
  })
  expect(opencodeConfig).not.toHaveProperty('mcpServers')
  expect(
    JSON.parse(
      realFs.readFileSync(realPath.join(workspaceRoot, '.mcp.json'), 'utf8'),
    ),
  ).toEqual(
    expect.objectContaining({
      mcpServers: {
        docs: { command: 'node', args: ['docs-server.js'] },
      },
    }),
  )
  const junieConfig = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.junie/mcp/mcp.json'),
      'utf8',
    ),
  )

  expect(junieConfig).toEqual({
    mcpServers: {
      docs: { command: 'node', args: ['docs-server.js'] },
    },
  })
  expect(junieConfig).not.toHaveProperty('$schema')
  expect(junieConfig).not.toHaveProperty('mcp')

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  expect(listOutput.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactState: 'managed-in-sync',
      }),
      expect.objectContaining({
        targetId: 'claudeCode',
        artifactState: 'managed-in-sync',
      }),
      expect.objectContaining({
        targetId: 'junie',
        artifactState: 'managed-in-sync',
      }),
    ]),
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).not.toContain('unsupported MCP target')
})

test('generate materializes representative local MCP server shapes', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      bunDev: {
        command: 'bunx',
        args: ['tsx', 'scripts/mcp/dev.ts'],
      },
      dotnetTool: {
        command: 'dnx',
        args: ['mcp-server-package', '--option', 'value with spaces'],
      },
      filesystem: {
        command: 'npx',
        args: [
          '-y',
          '@modelcontextprotocol/server-filesystem',
          '/tmp/path with spaces',
        ],
        env: { FILESYSTEM_TOKEN: '${FILESYSTEM_TOKEN}' },
        cwd: 'tools/mcp',
        timeoutMs: 10000,
      },
      nodeScript: {
        command: 'node',
        args: ['scripts/mcp/docs.js', '--scope', 'support tickets'],
      },
      noArgs: {
        command: 'node',
        args: [],
      },
    },
  })

  const result = runGenerate(workspaceRoot, ['--text'])
  const opencodeConfig = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  const lockText = realFs.readFileSync(
    realPath.join(workspaceRoot, 'agentplan.lock.json'),
    'utf8',
  )

  expect(result.status).toBe(0)
  expect(result.stdout).not.toContain('${FILESYSTEM_TOKEN}')
  expect(opencodeConfig.mcp.filesystem).toMatchObject({
    command: [
      'npx',
      '-y',
      '@modelcontextprotocol/server-filesystem',
      '/tmp/path with spaces',
    ],
    environment: { FILESYSTEM_TOKEN: '${FILESYSTEM_TOKEN}' },
    timeout: 10000,
    enabled: true,
  })
  expect(opencodeConfig.mcp.filesystem).not.toHaveProperty('env')
  expect(opencodeConfig.mcp.nodeScript.command).toEqual([
    'node',
    'scripts/mcp/docs.js',
    '--scope',
    'support tickets',
  ])
  expect(opencodeConfig.mcp.bunDev.command).toEqual([
    'bunx',
    'tsx',
    'scripts/mcp/dev.ts',
  ])
  expect(opencodeConfig.mcp.dotnetTool.command).toEqual([
    'dnx',
    'mcp-server-package',
    '--option',
    'value with spaces',
  ])
  expect(opencodeConfig.mcp.noArgs.command).toEqual(['node'])
  expect(lockText).not.toContain('${FILESYSTEM_TOKEN}')
  expect(lockText).not.toContain('@modelcontextprotocol/server-filesystem')
})

test('generate materializes representative remote MCP server shapes', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      oauthObject: {
        url: 'https://mcp.example.com/oauth',
        oauth: {
          scopes: ['docs:read'],
          resource: 'https://mcp.example.com',
        },
        timeoutMs: 15000,
      },
      plain: {
        url: 'https://mcp.example.com/plain',
      },
      tokenHeader: {
        url: 'https://mcp.example.com/authenticated',
        headers: {
          Authorization: 'Bearer ${MCP_REMOTE_TOKEN}',
          'X-Acme-Workspace': '${WORKSPACE_ID}',
        },
        oauth: false,
      },
    },
  })

  const result = runGenerate(workspaceRoot, ['--text'])
  const opencodeConfig = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  const lockText = realFs.readFileSync(
    realPath.join(workspaceRoot, 'agentplan.lock.json'),
    'utf8',
  )

  expect(result.status).toBe(0)
  expect(result.stdout).not.toContain('${MCP_REMOTE_TOKEN}')
  expect(opencodeConfig.mcp.plain).toMatchObject({
    url: 'https://mcp.example.com/plain',
    enabled: true,
  })
  expect(opencodeConfig.mcp.tokenHeader).toMatchObject({
    url: 'https://mcp.example.com/authenticated',
    headers: {
      Authorization: 'Bearer ${MCP_REMOTE_TOKEN}',
      'X-Acme-Workspace': '${WORKSPACE_ID}',
    },
    oauth: false,
    enabled: true,
  })
  expect(opencodeConfig.mcp.oauthObject).toMatchObject({
    url: 'https://mcp.example.com/oauth',
    oauth: {
      scopes: ['docs:read'],
      resource: 'https://mcp.example.com',
    },
    timeout: 15000,
    enabled: true,
  })
  expect(lockText).not.toContain('${MCP_REMOTE_TOKEN}')
  expect(lockText).not.toContain('https://mcp.example.com/authenticated')
})

test('MCP secrets stay out of CLI reports lock metadata and validation errors', () => {
  const workspaceRoot = makeTempWorkspace()
  const sentinels = [
    'agentplan-env-secret-value',
    'agentplan-header-secret-value',
    'agentplan-disabled-secret-value',
  ]

  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      disabledWithSecrets: {
        enabled: false,
        url: 'https://disabled.example.com/agentplan-disabled-secret-value',
        headers: {
          Authorization: 'Bearer agentplan-disabled-secret-value',
        },
      },
      localSecret: {
        command: 'node',
        args: ['secret-server.js'],
        env: { API_TOKEN: 'agentplan-env-secret-value' },
      },
      remoteSecret: {
        url: 'https://mcp.example.com/secret',
        headers: {
          Authorization: 'Bearer agentplan-header-secret-value',
        },
      },
    },
  })

  const dryRunResult = runGenerate(workspaceRoot, ['--dry-run', '--json'])

  expect(dryRunResult.status).toBe(0)
  expectNoSentinels(dryRunResult.stdout + dryRunResult.stderr, sentinels)

  const generateResult = runGenerate(workspaceRoot, ['--text'])

  expect(generateResult.status).toBe(0)
  expectNoSentinels(generateResult.stdout + generateResult.stderr, sentinels)

  const opencodeText = realFs.readFileSync(
    realPath.join(workspaceRoot, 'opencode.json'),
    'utf8',
  )

  expect(opencodeText).toContain('agentplan-env-secret-value')
  expect(opencodeText).toContain('agentplan-header-secret-value')
  expect(opencodeText).not.toContain('agentplan-disabled-secret-value')

  const lockText = realFs.readFileSync(
    realPath.join(workspaceRoot, 'agentplan.lock.json'),
    'utf8',
  )

  expectNoSentinels(lockText, sentinels)

  const listJsonResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listJsonResult.status).toBe(0)
  expectNoSentinels(listJsonResult.stdout + listJsonResult.stderr, sentinels)

  const listTextResult = runAgentplan(workspaceRoot, ['list', '--text'])

  expect(listTextResult.status).toBe(0)
  expectNoSentinels(listTextResult.stdout + listTextResult.stderr, sentinels)

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expectNoSentinels(doctorResult.stdout + doctorResult.stderr, sentinels)

  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      badEnvSecret: {
        command: 'node',
        env: { API_TOKEN: { value: 'agentplan-env-secret-value' } },
      },
      badHeaderSecret: {
        url: 'https://mcp.example.com/secret',
        headers: {
          Authorization: { value: 'agentplan-header-secret-value' },
        },
      },
      badOauthSecret: {
        url: 'https://mcp.example.com/secret',
        oauth: { clientSecret: 'agentplan-env-secret-value' },
      },
    },
  })
  const invalidResult = runGenerate(workspaceRoot, ['--text'])

  expect(invalidResult.status).toBe(1)
  expect(invalidResult.stderr).toContain(
    'mcp.badEnvSecret.env.API_TOKEN: must be a string',
  )
  expect(invalidResult.stderr).toContain(
    'mcp.badHeaderSecret.headers.Authorization: must be a string',
  )
  expect(invalidResult.stderr).toContain(
    'mcp.badOauthSecret.oauth.clientSecret: is not supported',
  )
  expectNoSentinels(invalidResult.stdout + invalidResult.stderr, sentinels)
})

test('generate keeps MCP cleanup lifecycle understandable across CLI surfaces', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      docs: {
        command: 'node',
        args: ['docs-server.js'],
      },
      search: {
        url: 'https://mcp.example.com/search',
      },
    },
  })

  const initialResult = runGenerate(workspaceRoot, ['--text'])

  expect(initialResult.status).toBe(0)
  expect(initialResult.stdout).toMatch(/created\s+opencode\s+opencode\.json/)

  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      docs: {
        command: 'node',
        args: ['docs-server.js'],
      },
    },
  })
  const removedServerResult = runGenerate(workspaceRoot, ['--text'])
  const opencodeAfterServerRemoval = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, 'opencode.json'), 'utf8'),
  )

  expect(removedServerResult.status).toBe(0)
  expect(removedServerResult.stdout).toMatch(
    /updated\s+opencode\s+opencode\.json/,
  )
  expect(opencodeAfterServerRemoval.mcp.docs).toBeDefined()
  expect(opencodeAfterServerRemoval.mcp.search).toBeUndefined()

  const listAfterServerRemoval = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listAfterServerRemoval.status).toBe(0)
  const serverRemovalList = JSON.parse(listAfterServerRemoval.stdout)

  expect(serverRemovalList.mcp.materializedTargets).toEqual(['opencode'])
  expect(serverRemovalList.mcp.staleManagedArtifacts).toEqual([])
  expect(serverRemovalList.mcp.servers).toEqual([
    expect.objectContaining({
      name: 'docs',
      materializedTargets: ['opencode'],
    }),
  ])
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled' },
    servers: {
      docs: {
        command: 'node',
        args: ['docs-server.js'],
      },
    },
  })
  const disabledTargetResult = runGenerate(workspaceRoot, ['--text'])

  expect(disabledTargetResult.status).toBe(0)
  expect(disabledTargetResult.stdout).toMatch(
    /removed\s+opencode\s+opencode\.json/,
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )

  const listAfterTargetRemoval = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listAfterTargetRemoval.status).toBe(0)
  const targetRemovalList = JSON.parse(listAfterTargetRemoval.stdout)

  expect(targetRemovalList.mcp.materializedTargets).toEqual([])
  expect(targetRemovalList.mcp.staleManagedArtifacts).toEqual([])
  expect(targetRemovalList.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        artifactState: 'inactive-target',
        // After a completed removal the lock entry is hashless, so the target
        // simply reports its disabled preference.
        reason: 'target-disabled',
      }),
    ]),
  )

  const verifyAfterTargetRemoval = runAgentplan(workspaceRoot, ['doctor'])

  expect(verifyAfterTargetRemoval.status).toBe(0)
  expect(verifyAfterTargetRemoval.stderr).not.toContain('MCP')

  writeWorkspaceMcpConfig(workspaceRoot, { servers: {} })
  const noMcpResult = runGenerate(workspaceRoot, ['--text'])

  expect(noMcpResult.status).toBe(0)
  expect(noMcpResult.stdout).toContain('No changes.')
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)
})

test('generate never deletes lock-listed artifacts outside the workspace root', () => {
  // The lock arrives from disk and can carry any path, e.g. via a pulled
  // branch. An entry whose path escapes the root would be classified as an
  // orphaned artifact and unlinked when its hash matches; it must be dropped.
  const parentRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'agentplan-escape-'),
  )

  tempRoots.push(parentRoot)
  const workspaceRoot = realPath.join(parentRoot, 'workspace')

  realFs.mkdirSync(workspaceRoot)
  writeWorkspaceConfig(workspaceRoot, ['docs-server.js'])

  const victimPath = realPath.join(parentRoot, 'victim.json')
  const victimContent = '{"precious":true}\n'

  realFs.writeFileSync(victimPath, victimContent)
  const victimHash = crypto
    .createHash('sha256')
    .update(victimContent)
    .digest('hex')

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.lock.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        instructions: { sources: [] },
        harnesses: {},
        skills: [],
        targets: [
          {
            targetId: 'opencode',
            artifactPath: '../victim.json',
            contentHash: victimHash,
          },
        ],
        mcp: {
          targets: [
            {
              targetId: 'opencode',
              artifactPath: '../victim.json',
              contentHash: victimHash,
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  )

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  expect(realFs.existsSync(victimPath)).toBe(true)
  expect(realFs.readFileSync(victimPath, 'utf8')).toBe(victimContent)
})

test('generate preserves blocked MCP artifact paths without claiming ownership', () => {
  const workspaceRoot = makeTempWorkspace()

  realFs.mkdirSync(realPath.join(workspaceRoot, 'opencode.json'))

  const generateResult = runGenerate(workspaceRoot, ['--text'])

  expect(generateResult.status).toBe(0)
  expect(generateResult.stdout).toMatch(
    /preserved-user-owned\s+opencode\s+opencode\.json/,
  )
  expect(generateResult.stderr).toContain(
    'Preserving existing opencode.json because it is not managed by agentplan.lock.json',
  )
  expect(
    realFs
      .statSync(realPath.join(workspaceRoot, 'opencode.json'))
      .isDirectory(),
  ).toBe(true)

  const lock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  // Preserved user-owned paths get no ledger entry, so no ownership is claimed.
  expect(mcpLockEntries(lock).map((target) => target.targetId)).not.toContain(
    'opencode',
  )

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  expect(listOutput.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        artifactState: 'user-owned-preserved',
        reason: 'user-owned-artifact',
      }),
    ]),
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).toContain(
    'user-owned MCP artifact preserved: opencode.json',
  )
  expect(doctorResult.stderr).not.toContain('malformed')
})

test('generate reports path-aware MCP validation errors without partial writes', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      'bad/name': {
        command: 'node',
      },
      badEnabled: {
        enabled: 'sometimes',
        command: 'node',
      },
      badEnv: {
        command: 'node',
        env: { TOKEN: 123 },
      },
      badHeader: {
        url: 'https://mcp.example.com',
        headers: { Authorization: 123 },
      },
      badTimeout: {
        command: 'node',
        timeoutMs: 0,
      },
      badType: {
        type: 'local',
        command: 'node',
      },
      context7: {},
      remoteDocs: {},
    },
  })

  const result = runGenerate(workspaceRoot, ['--text'])
  const { stderr } = result

  expect(result.status).toBe(1)
  expect(stderr).toContain(
    `invalid MCP config in ${realPath.join(workspaceRoot, 'agentplan.jsonc')}`,
  )
  expect(stderr).toContain(
    'mcp["bad/name"]: server name must start with a letter or number',
  )
  expect(stderr).toContain(
    'mcp.context7: an enabled server needs either command (local) or url (remote)',
  )
  expect(stderr).toContain(
    'mcp.remoteDocs: an enabled server needs either command (local) or url (remote)',
  )
  expect(stderr).toContain('mcp.badEnabled.enabled: must be a boolean')
  expect(stderr).toContain(
    'mcp.badTimeout.timeoutMs: must be a positive number',
  )
  expect(stderr).toContain('mcp.badEnv.env.TOKEN: must be a string')
  expect(stderr).toContain(
    'mcp.badHeader.headers.Authorization: must be a string',
  )
  expect(stderr).toContain(
    'mcp.badType.type: type is inferred from command/url and must be removed',
  )
  expect(stderr).not.toContain(' at ')
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(false)
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'AGENTS.md'))).toBe(
    false,
  )
})

/**
 * Writes a config whose only surface is the custom-agents source dir, with the
 * given root `targets` gate. Keeps instruction/MCP/skill surfaces empty so a
 * custom-agent run is exercised in isolation.
 */
function writeWorkspaceCustomAgentsConfig(
  workspaceRoot: string,
  targets: Record<string, 'enabled' | 'disabled'>,
): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: {
          instructions: [],
          customAgents: ['.agents/agents'],
        },
        targets,
        skills: {},
      },
      null,
      2,
    )}\n`,
  )
}

/** Writes one canonical agent markdown file under the source dir. */
function writeCustomAgent(
  workspaceRoot: string,
  name: string,
  frontmatter: string,
): void {
  const full = realPath.join(workspaceRoot, '.agents/agents', `${name}.md`)

  realFs.mkdirSync(realPath.dirname(full), { recursive: true })
  realFs.writeFileSync(full, `---\n${frontmatter}\n---\nBody for ${name}.\n`)
}

test('LIVE: an unknown frontmatter field FAILS generate (nonzero, nothing written)', () => {
  const workspaceRoot = makeTempWorkspace()

  // claudeCode enabled via explicit gate so the agent has a real target.
  writeWorkspaceCustomAgentsConfig(workspaceRoot, { claudeCode: 'enabled' })
  writeCustomAgent(
    workspaceRoot,
    'scout',
    'name: scout\ndescription: recon\nbogusField: x',
  )

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('custom-agent-unknown-field')
  // No artifact and no lock landed: the run aborted before apply.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/agents/scout.md')),
  ).toBe(false)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(false)
})

test('LIVE: one valid and one invalid agent abort the whole run with zero writes', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceCustomAgentsConfig(workspaceRoot, { claudeCode: 'enabled' })
  // A perfectly valid agent sits beside a broken one in the same run. The broken
  // one carries an unknown frontmatter field, so the run must abort BEFORE apply:
  // generate is all-or-nothing, so the valid agent's file must NOT land just
  // because it alone would have rendered.
  writeCustomAgent(
    workspaceRoot,
    'good',
    'name: good\ndescription: a valid agent',
  )
  writeCustomAgent(
    workspaceRoot,
    'bad',
    'name: bad\ndescription: recon\nbogusField: x',
  )

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('custom-agent-unknown-field')
  // The sibling valid agent was withheld: a partial failure writes nothing.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/agents/good.md')),
  ).toBe(false)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/agents/bad.md')),
  ).toBe(false)
  // No lock landed either: the abort happened before any artifact was committed.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(false)
})

test('LIVE: a non-portable namespaced field (model) FAILS generate with custom-agent-unknown-field', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceCustomAgentsConfig(workspaceRoot, { claudeCode: 'enabled' })
  // `model` carries a harness-specific token and is no longer canonical, so it is
  // rejected as an unknown field (clean break), aborting the run before apply.
  writeCustomAgent(
    workspaceRoot,
    'scout',
    'name: scout\ndescription: recon\nmodel: sonnet',
  )

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('custom-agent-unknown-field')
  expect(result.stderr).toContain('model')
  // Nothing materialized: the run aborted before apply.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/agents/scout.md')),
  ).toBe(false)
})

test('LIVE: a readonly agent skips a harness that cannot express it while cursor materializes', () => {
  const workspaceRoot = makeTempWorkspace()

  // Cursor installed AND enabled; cursor is the only harness documenting readonly.
  // claudeCode cannot express it, so the readonly:true agent is skipped for
  // claudeCode (capability warning) and rendered for cursor. No reader conflict
  // arises because claudeCode writes nothing into a dir cursor cross-reads.
  setFakeHomeMarkers(workspaceRoot, ['.config/opencode', '.cursor'])
  writeWorkspaceCustomAgentsConfig(workspaceRoot, {
    claudeCode: 'enabled',
    cursor: 'enabled',
  })
  writeCustomAgent(
    workspaceRoot,
    'scout',
    'name: scout\ndescription: recon\nreadonly: true',
  )

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  // claudeCode could not express readonly, so it wrote nothing.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/agents/scout.md')),
  ).toBe(false)
  // cursor documents readonly, so its own file carries the restriction.
  const cursorFile = realPath.join(workspaceRoot, '.cursor/agents/scout.md')

  expect(realFs.existsSync(cursorFile)).toBe(true)
  expect(realFs.readFileSync(cursorFile, 'utf8')).toContain('readonly: true')
})

test('LIVE: a clean agent generates per-harness files and the second run is a no-op', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceCustomAgentsConfig(workspaceRoot, {
    claudeCode: 'enabled',
    gemini: 'enabled',
  })
  writeCustomAgent(workspaceRoot, 'scout', 'name: scout\ndescription: recon')

  const first = runGenerate(workspaceRoot, ['--text'])

  expect(first.status).toBe(0)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/agents/scout.md')),
  ).toBe(true)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.gemini/agents/scout.md')),
  ).toBe(true)

  const second = runGenerate(workspaceRoot, ['--text'])

  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')
})

/**
 * Writes a config that exercises FOUR surfaces at once under one harness gate:
 * an instruction source (-> AGENTS.md + the CLAUDE.md instruction bridge), a
 * skills source (-> the `.claude/skills` skills bridge), an MCP server (-> the
 * `.mcp.json` artifact), and a custom-agents source (-> `.claude/agents/*.md`).
 * claudeCode is the one harness owning all four surface kinds, so a single gate
 * lights every one.
 */
function writeWorkspaceAllSurfacesConfig(workspaceRoot: string): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'AGENTS.base.md'),
    '# Project guide\n\nBe excellent to each other.\n',
  )
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: {
          instructions: ['AGENTS.base.md'],
          skills: { global: ['.agents/skills'], scoped: [] },
          customAgents: ['.agents/agents'],
        },
        targets: { opencode: 'disabled', claudeCode: 'enabled' },
        skills: { '*': 'enabled' },
        mcp: {
          docs: { command: 'node', args: ['scripts/mcp/docs.js'] },
        },
      },
      null,
      2,
    )}\n`,
  )
  // A real skill package so the skills bridge has something to link.
  const skillDir = realPath.join(workspaceRoot, '.agents/skills/recon-skill')

  realFs.mkdirSync(skillDir, { recursive: true })
  realFs.writeFileSync(
    realPath.join(skillDir, 'SKILL.md'),
    '---\nname: recon-skill\ndescription: A recon skill.\n---\n\nBody.\n',
  )
  writeCustomAgent(workspaceRoot, 'scout', 'name: scout\ndescription: recon')
}

test('LIVE: MCP, skills bridge, instruction bridge, and custom agents generate idempotently with a clean doctor', () => {
  // Cross-surface idempotency: every surface kind agentplan owns is exercised in
  // one config. The proof is that a fully-settled tree reports "No changes." on
  // the second generate and exits doctor 0, so no surface churns or drifts when
  // they coexist.
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceAllSurfacesConfig(workspaceRoot)

  const first = runGenerate(workspaceRoot, ['--text'])

  expect(first.status).toBe(0)

  // Every surface materialized its artifact.
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'AGENTS.md'))).toBe(
    true,
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'CLAUDE.md'))).toBe(
    true,
  )
  expect(
    realFs
      .lstatSync(realPath.join(workspaceRoot, '.claude/skills'))
      .isSymbolicLink(),
  ).toBe(true)
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    true,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/agents/scout.md')),
  ).toBe(true)

  // Second run is a clean no-op across all four surfaces at once.
  const second = runGenerate(workspaceRoot, ['--text'])

  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')

  // doctor is clean with every surface present and in sync.
  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
})

test('LIVE: a secret in a custom agent never leaks into lock, list, or doctor', () => {
  // Secret-safety extended to the customAgents surface: custom agents carry no
  // secrets by design, but a future field could, so the invariant must hold that
  // a secret-like frontmatter value never surfaces in the lock ledger or the
  // list/doctor projections (which carry only ownership proof and drift state).
  const secret = 'agentplan-custom-agent-frontmatter-secret'
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceCustomAgentsConfig(workspaceRoot, { claudeCode: 'enabled' })
  // The secret lives in the agent body (a legitimate part of the rendered file).
  const full = realPath.join(workspaceRoot, '.agents/agents', 'scout.md')

  realFs.mkdirSync(realPath.dirname(full), { recursive: true })
  realFs.writeFileSync(
    full,
    `---\nname: scout\ndescription: recon\n---\nBody with ${secret}.\n`,
  )

  const generateResult = runGenerate(workspaceRoot, ['--text'])

  expect(generateResult.status).toBe(0)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/agents/scout.md')),
  ).toBe(true)

  // The body value is a legitimate part of the rendered agent file, but it
  // must never appear in the ownership lock.
  const lock = realFs.readFileSync(
    realPath.join(workspaceRoot, 'agentplan.lock.json'),
    'utf8',
  )

  expect(lock).not.toContain(secret)

  // Nor in the list or doctor projections.
  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  expectNoSentinels(`${listResult.stdout}${listResult.stderr}`, [secret])

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expectNoSentinels(`${doctorResult.stdout}${doctorResult.stderr}`, [secret])
})

/**
 * A temp workspace with a fake home but NO agentplan config written, so the
 * first `generate` exercises the silent default-config-creation path.
 */
function makeBareWorkspace(): string {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'agentplan-bare-'),
  )

  tempRoots.push(workspaceRoot)
  setFakeHomeMarkers(workspaceRoot, ['.config/opencode'])

  return workspaceRoot
}

test('generate announces the default config it silently created on stderr', () => {
  const workspaceRoot = makeBareWorkspace()

  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.jsonc')),
  ).toBe(false)

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.jsonc')),
  ).toBe(true)

  // The notice rides the stderr status channel, never stdout, so a piped or
  // --json consumer of the report stays clean.
  expect(result.stderr).toContain(
    'Created agentplan.jsonc — add instruction sources, then rerun.',
  )
  expect(result.stdout).not.toContain('Created agentplan.jsonc')

  // A second run finds the config already present and stays silent about it.
  const second = runGenerate(workspaceRoot, ['--text'])

  expect(second.status).toBe(0)
  expect(second.stderr).not.toContain('Created agentplan.jsonc')
})

test('doctor --json emits one machine-readable object with the expected keys', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  const result = runAgentplan(workspaceRoot, ['doctor', '--json'])

  expect(result.status).toBe(0)

  // stdout is exactly one self-contained JSON object; under --json nothing is
  // written to stderr (the findings are carried inside the report).
  const report = JSON.parse(result.stdout)

  expect(result.stderr).toBe('')
  expect(Object.keys(report).sort()).toEqual([
    'artifacts',
    'configPath',
    'diagnostics',
    'harnesses',
    'schemaVersion',
    'sources',
    'verdict',
  ])
  expect(report.schemaVersion).toBe(1)
  expect(Array.isArray(report.sources)).toBe(true)
  expect(Array.isArray(report.artifacts)).toBe(true)
  expect(Array.isArray(report.diagnostics)).toBe(true)
  // opencode is the marker harness; the lock's resolved harness map flows through.
  expect(typeof report.harnesses).toBe('object')
  // A healthy workspace has no errors; the verdict tracks the exit code.
  expect(report.verdict.ok).toBe(true)
  expect(report.verdict.errors).toBe(0)

  // Every owned artifact reports its recorded proof against the on-disk proof;
  // a healthy workspace matches on every one.
  for (const artifact of report.artifacts) {
    expect(typeof artifact.ownerProof).toBe('string')
    expect(artifact.match).toBe(true)
  }
})

test('doctor --json exit code reflects health and the verdict tracks it', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  // Corrupt the generated AGENTS.md so doctor finds drift: a managed file whose
  // bytes no longer match what the sources produce.
  const agentsPath = realPath.join(workspaceRoot, 'AGENTS.md')
  const header = realFs.readFileSync(agentsPath, 'utf8').split('\n')[0]

  realFs.writeFileSync(agentsPath, `${header}\nhand-edited drift\n`)

  const result = runAgentplan(workspaceRoot, ['doctor', '--json'])

  expect(result.status).toBe(1)

  const report = JSON.parse(result.stdout)

  expect(report.verdict.ok).toBe(false)
  expect(report.verdict.errors).toBeGreaterThan(0)
})

test('doctor --json still emits one JSON object when the config went invalid after a valid lock', () => {
  const workspaceRoot = makeTempWorkspace()

  // A valid generate first, so a lock exists on disk.
  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  // Now invalidate the config: an explicit `type` on an MCP server is rejected
  // by the validator, so the dry-run generate that the JSON report path runs
  // throws. This is the exact unhealthy case the command exists for.
  writeWorkspaceMcpConfig(workspaceRoot, {
    docs: { type: 'local', command: 'node', args: ['docs-server.js'] },
  })

  const result = runAgentplan(workspaceRoot, ['doctor', '--json'])

  // Health-appropriate exit code: the invalid config is an error.
  expect(result.status).toBe(1)

  // stdout is exactly one self-contained parseable JSON object; under --json
  // nothing is written to stderr.
  const report = JSON.parse(result.stdout)

  expect(result.stderr).toBe('')
  expect(Object.keys(report).sort()).toEqual([
    'artifacts',
    'configPath',
    'diagnostics',
    'harnesses',
    'reportError',
    'schemaVersion',
    'sources',
    'verdict',
  ])
  // The full dry-run could not run, so the failure is surfaced as structured
  // data instead of an exception with empty stdout.
  expect(typeof report.reportError).toBe('string')
  expect(report.reportError).toContain('invalid MCP config')
  // Facts derivable from the parsed lock still populate the report.
  expect(report.schemaVersion).toBe(1)
  expect(Array.isArray(report.sources)).toBe(true)
  expect(typeof report.harnesses).toBe('object')
  // The verdict tracks the exit code even though the dry-run threw.
  expect(report.verdict.ok).toBe(false)
  expect(report.verdict.errors).toBeGreaterThan(0)

  // The finding is carried inside the JSON payload (not on stderr), so a --json
  // consumer gets the message and its fix from stdout alone.
  expect(Array.isArray(report.diagnostics)).toBe(true)
  expect(JSON.stringify(report.diagnostics)).toContain(
    'type is inferred from command/url',
  )
})
