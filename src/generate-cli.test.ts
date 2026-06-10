import childProcess from 'node:child_process'
import crypto from 'node:crypto'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'

const realWorkspaceRoot = realPath.resolve('..')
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
    servers: {
      docs: {
        type: 'local',
        command: 'node',
        args,
      },
    },
  })
}

function writeWorkspaceMcpConfig(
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

/**
 * Writes a config with the given harness bridges forced on or off, no MCP
 * servers, and no skill sources. Lets harness-surface tests run independently
 * of which harnesses happen to be auto-detected from the fake home.
 */
function writeWorkspaceHarnessConfig(
  workspaceRoot: string,
  harnesses: Record<string, boolean>,
): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        sources: { instructions: [] },
        harnesses,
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
        harnesses: {},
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
  expect(lock.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]),
  )
  // The lock carries no servers section; server state is recomputed live.
  expect(lock.mcp.servers).toBeUndefined()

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

  const verifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyResult.status).toBe(0)
  expect(verifyResult.stderr).not.toContain('MCP')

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

test('lock entries exist only for owned artifacts', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  const lock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )
  // Only the owned opencode artifact gets a ledger entry, carrying exactly the
  // ownership-proof fields and nothing else.
  expect(lock.mcp.targets).toHaveLength(1)
  const [entry] = lock.mcp.targets
  expect(Object.keys(entry).sort()).toEqual([
    'artifactPath',
    'contentHash',
    'targetId',
  ])
  expect(entry).toEqual({
    targetId: 'opencode',
    artifactPath: 'opencode.json',
    contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
  })
  const lockedTargetIds = lock.mcp.targets.map(
    (target: { targetId: string }) => target.targetId,
  )
  for (const unownedTargetId of ['claudeCode', 'cursor', 'junie', 'codex']) {
    expect(lockedTargetIds).not.toContain(unownedTargetId)
  }
  expect(lock.mcp.servers).toBeUndefined()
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
      docs: { type: 'local', command: 'node', args: ['docs-server.js'] },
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

  const verifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyResult.status).toBe(0)
  expect(verifyResult.stderr).toContain(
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

  const verifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyResult.status).toBe(0)
  expect(verifyResult.stderr).not.toContain('stale managed MCP artifact')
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
  delete lockWithoutMcp.mcp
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
  expect(readoptedLock.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]),
  )
  expect(runAgentplan(workspaceRoot, ['verify']).status).toBe(0)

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
        type: 'local',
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
  const initialTarget = initialLock.mcp.targets.find(
    (target: { targetId: string }) => target.targetId === 'claudeCode',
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
      docs: { type: 'local', command: 'node', args: ['new-docs-server.js'] },
    },
  })
  const updateResult = runGenerate(workspaceRoot, ['--text'])
  const updatedMcp = JSON.parse(realFs.readFileSync(mcpPath, 'utf8'))
  const updatedLock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))
  const updatedTarget = updatedLock.mcp.targets.find(
    (target: { targetId: string }) => target.targetId === 'claudeCode',
  )
  expect(updateResult.status).toBe(0)
  expect(updateResult.stdout).toMatch(/updated\s+claudeCode\s+\.mcp\.json/)
  expect(updatedMcp.mcpServers.docs).toEqual({
    command: 'node',
    args: ['new-docs-server.js'],
  })
  expect(updatedTarget.contentHash).not.toBe(initialTarget.contentHash)

  const manualContent = '{"mcpServers":{"manual":{"command":"node"}}}\n'
  realFs.writeFileSync(mcpPath, manualContent)
  const driftVerifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(driftVerifyResult.status).toBe(1)
  expect(driftVerifyResult.stderr).toContain(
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
      docs: { type: 'local', command: 'node', args: ['new-docs-server.js'] },
    },
  })
  const cleanupResult = runGenerate(workspaceRoot, ['--text'])
  expect(cleanupResult.status).toBe(0)
  expect(cleanupResult.stdout).toMatch(/removed\s+claudeCode\s+\.mcp\.json/)
  expect(realFs.existsSync(mcpPath)).toBe(false)
  expect(runAgentplan(workspaceRoot, ['verify']).status).toBe(0)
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
        type: 'remote',
        enabled: false,
        url: 'https://inactive.example.com/secret',
        headers: { Authorization: 'Bearer inactive-codex-secret' },
      },
      docs: {
        type: 'local',
        command: 'node',
        args: ['scripts/mcp/docs.js'],
        cwd: '.',
        env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
        timeoutMs: 5000,
      },
      search: {
        type: 'remote',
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

  const preservedVerifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(preservedVerifyResult.status).toBe(0)
  expect(preservedVerifyResult.stderr).toContain(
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
  expect(lock.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetId: 'codex',
        artifactPath: '.codex/config.toml',
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]),
  )
  // The lock carries no servers section; server state is recomputed live.
  expect(lock.mcp.servers).toBeUndefined()

  const settledResult = runGenerate(workspaceRoot, ['--text'])
  expect(settledResult.status).toBe(0)
  // Nothing changed on any surface, so the settled run collapses to one line.
  expect(settledResult.stdout).toContain('No changes.')
  expect(settledResult.stdout).not.toContain('MCP artifacts:')
  expect(runAgentplan(workspaceRoot, ['verify']).status).toBe(0)

  realFs.writeFileSync(codexPath, `${codexContent}# user drift\n`)
  const driftVerifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(driftVerifyResult.status).toBe(1)
  expect(driftVerifyResult.stderr).toContain(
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
      docs: { type: 'local', command: 'node', args: ['scripts/mcp/docs.js'] },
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
      docs: { type: 'local', command: 'node', args: ['scripts/mcp/docs.js'] },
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
      docs: { type: 'local', command: 'node', args: ['docs-server.js'] },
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
      docs: { type: 'local', command: 'node', args: ['new-docs-server.js'] },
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

  const staleVerifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(staleVerifyResult.status).toBe(1)
  expect(staleVerifyResult.stderr).toContain(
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
  expect(runAgentplan(workspaceRoot, ['verify']).status).toBe(0)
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
            type: 'remote',
            enabled: false,
            url: 'https://inactive.example.com/secret',
            headers: { Authorization: `Bearer inactive-${label}-secret` },
          },
          docs: {
            type: 'local',
            command: 'node',
            args: ['scripts/mcp/docs.js'],
            env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          },
          search: {
            type: 'remote',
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
      const preservedVerifyResult = runAgentplan(workspaceRoot, ['verify'])
      expect(preservedVerifyResult.status).toBe(0)
      expect(preservedVerifyResult.stderr).toContain(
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
      expect(createdLock.mcp.targets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            targetId: label,
            artifactPath,
            contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          }),
        ]),
      )
      // The lock carries no servers section; server state is recomputed live.
      expect(createdLock.mcp.servers).toBeUndefined()

      const settledResult = runGenerate(workspaceRoot, ['--text'])
      expect(settledResult.status).toBe(0)
      // Nothing changed on any surface, so the settled run collapses to one
      // line instead of showing the artifact as an unchanged row.
      expect(settledResult.stdout).toContain('No changes.')
      expect(settledResult.stdout).not.toContain('MCP artifacts:')
      expect(runAgentplan(workspaceRoot, ['verify']).status).toBe(0)

      writeWorkspaceMcpConfig(workspaceRoot, {
        targets: { opencode: 'disabled', [label]: 'enabled' },
        servers: {
          docs: {
            type: 'local',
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
      const staleVerifyResult = runAgentplan(workspaceRoot, ['verify'])
      expect(staleVerifyResult.status).toBe(1)
      expect(staleVerifyResult.stderr).toContain(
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
      const driftVerifyResult = runAgentplan(workspaceRoot, ['verify'])
      expect(driftVerifyResult.status).toBe(1)
      expect(driftVerifyResult.stderr).toContain(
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
            type: 'local',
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
            type: 'remote',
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
  expect(lock.mcp.targets).toEqual([])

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
  expect(settledLockJson.mcp.targets).toEqual([])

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
  writeWorkspaceHarnessConfig(workspaceRoot, { claude: true, opencode: false })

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

  const verifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyResult.status).toBe(0)
  expect(verifyResult.stderr).toContain(
    'user-owned MCP artifact preserved: opencode.json',
  )
  expect(verifyResult.stderr).not.toContain('overwrite')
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
  const initialHash = initialLock.mcp.targets.find(
    (target: { targetId: string }) => target.targetId === 'opencode',
  ).contentHash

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
  const updatedTarget = updatedLock.mcp.targets.find(
    (target: { targetId: string }) => target.targetId === 'opencode',
  )

  expect(updateResult.status).toBe(0)
  expect(updateResult.stdout).toMatch(/updated\s+opencode\s+opencode\.json/)
  expect(updatedOpencode.mcp.docs.command).toEqual([
    'node',
    'new-docs-server.js',
  ])
  expect(updatedTarget.contentHash).not.toBe(initialHash)

  const manualContent = '{"theme":"manual"}\n'
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'opencode.json'),
    manualContent,
  )

  const verifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyResult.status).toBe(1)
  expect(verifyResult.stderr).toContain(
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
    driftLock.mcp.targets.map(
      (target: { targetId: string }) => target.targetId,
    ),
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
        type: 'local',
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

  const disabledVerifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(disabledVerifyResult.status).toBe(0)
  expect(disabledVerifyResult.stderr).not.toContain('claudeCode')

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { claudeCode: 'enabled' },
    servers: {
      docs: {
        type: 'local',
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
    type: 'local',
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
        type: 'remote',
        enabled: false,
        url: 'https://inactive.example.com/mcp',
        headers: { Authorization: 'Bearer inactive-secret' },
      },
      docs: {
        type: 'local',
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
    type: 'local',
    command: ['node', 'docs-server.js'],
    enabled: true,
  })
  expect(opencodeConfig.mcp.archived).toEqual({ enabled: false })
  expect(opencodeText).not.toContain('inactive-secret')
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    true,
  )
  // The lock carries no servers section; server state is recomputed live.
  expect(lock.mcp.servers).toBeUndefined()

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
  const verifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyResult.status).toBe(0)
  expect(verifyResult.stderr).not.toContain('claudeCode')

  const repeatResult = runGenerate(workspaceRoot, ['--text'])
  expect(repeatResult.status).toBe(0)
  // The settled run changes nothing, so it collapses to a single line.
  expect(repeatResult.stdout).toContain('No changes.')
  expect(repeatResult.stdout).not.toContain('MCP artifacts:')
  expect(realFs.readFileSync(opencodePath, 'utf8')).toBe(opencodeText)
  const settledLockText = realFs.readFileSync(lockPath, 'utf8')
  // Unchanged targets stay in the ledger with their ownership proof.
  expect(JSON.parse(settledLockText).mcp.targets).toEqual(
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
      docs: { type: 'local', command: 'node', args: ['docs-server.js'] },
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
      docs: { type: 'local', command: 'node', args: ['docs-server.js'] },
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
      docs: { type: 'local', command: ['node', 'docs-server.js'] },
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

  const verifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyResult.status).toBe(0)
  expect(verifyResult.stderr).not.toContain('unsupported MCP target')
})

test('generate materializes representative local MCP server shapes', () => {
  const workspaceRoot = makeTempWorkspace()
  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      bunDev: {
        type: 'local',
        command: 'bunx',
        args: ['tsx', 'scripts/mcp/dev.ts'],
      },
      dotnetTool: {
        type: 'local',
        command: 'dnx',
        args: ['mcp-server-package', '--option', 'value with spaces'],
      },
      filesystem: {
        type: 'local',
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
        type: 'local',
        command: 'node',
        args: ['scripts/mcp/docs.js', '--scope', 'support tickets'],
      },
      noArgs: {
        type: 'local',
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
    type: 'local',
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
        type: 'remote',
        url: 'https://mcp.example.com/oauth',
        oauth: {
          scopes: ['docs:read'],
          resource: 'https://mcp.example.com',
        },
        timeoutMs: 15000,
      },
      plain: {
        type: 'remote',
        url: 'https://mcp.example.com/plain',
      },
      tokenHeader: {
        type: 'remote',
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
    type: 'remote',
    url: 'https://mcp.example.com/plain',
    enabled: true,
  })
  expect(opencodeConfig.mcp.tokenHeader).toMatchObject({
    type: 'remote',
    url: 'https://mcp.example.com/authenticated',
    headers: {
      Authorization: 'Bearer ${MCP_REMOTE_TOKEN}',
      'X-Acme-Workspace': '${WORKSPACE_ID}',
    },
    oauth: false,
    enabled: true,
  })
  expect(opencodeConfig.mcp.oauthObject).toMatchObject({
    type: 'remote',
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
        type: 'remote',
        enabled: false,
        url: 'https://disabled.example.com/agentplan-disabled-secret-value',
        headers: {
          Authorization: 'Bearer agentplan-disabled-secret-value',
        },
      },
      localSecret: {
        type: 'local',
        command: 'node',
        args: ['secret-server.js'],
        env: { API_TOKEN: 'agentplan-env-secret-value' },
      },
      remoteSecret: {
        type: 'remote',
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

  const verifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyResult.status).toBe(0)
  expectNoSentinels(verifyResult.stdout + verifyResult.stderr, sentinels)

  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      badEnvSecret: {
        type: 'local',
        command: 'node',
        env: { API_TOKEN: { value: 'agentplan-env-secret-value' } },
      },
      badHeaderSecret: {
        type: 'remote',
        url: 'https://mcp.example.com/secret',
        headers: {
          Authorization: { value: 'agentplan-header-secret-value' },
        },
      },
      badOauthSecret: {
        type: 'remote',
        url: 'https://mcp.example.com/secret',
        oauth: { clientSecret: 'agentplan-env-secret-value' },
      },
    },
  })
  const invalidResult = runGenerate(workspaceRoot, ['--text'])
  expect(invalidResult.status).toBe(1)
  expect(invalidResult.stderr).toContain(
    'mcp.servers.badEnvSecret.env.API_TOKEN: must be a string',
  )
  expect(invalidResult.stderr).toContain(
    'mcp.servers.badHeaderSecret.headers.Authorization: must be a string',
  )
  expect(invalidResult.stderr).toContain(
    'mcp.servers.badOauthSecret.oauth.clientSecret: is not supported',
  )
  expectNoSentinels(invalidResult.stdout + invalidResult.stderr, sentinels)
})

test('generate keeps MCP cleanup lifecycle understandable across CLI surfaces', () => {
  const workspaceRoot = makeTempWorkspace()
  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      docs: {
        type: 'local',
        command: 'node',
        args: ['docs-server.js'],
      },
      search: {
        type: 'remote',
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
        type: 'local',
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
  expect(runAgentplan(workspaceRoot, ['verify']).status).toBe(0)

  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'disabled' },
    servers: {
      docs: {
        type: 'local',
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

  const verifyAfterTargetRemoval = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyAfterTargetRemoval.status).toBe(0)
  expect(verifyAfterTargetRemoval.stderr).not.toContain('MCP')

  writeWorkspaceMcpConfig(workspaceRoot, { servers: {} })
  const noMcpResult = runGenerate(workspaceRoot, ['--text'])
  expect(noMcpResult.status).toBe(0)
  expect(noMcpResult.stdout).toContain('No changes.')
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )
  expect(runAgentplan(workspaceRoot, ['verify']).status).toBe(0)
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
  expect(
    lock.mcp.targets.map((target: { targetId: string }) => target.targetId),
  ).not.toContain('opencode')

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

  const verifyResult = runAgentplan(workspaceRoot, ['verify'])
  expect(verifyResult.status).toBe(0)
  expect(verifyResult.stderr).toContain(
    'user-owned MCP artifact preserved: opencode.json',
  )
  expect(verifyResult.stderr).not.toContain('malformed')
})

test('generate reports path-aware MCP validation errors without partial writes', () => {
  const workspaceRoot = makeTempWorkspace()
  writeWorkspaceMcpConfig(workspaceRoot, {
    targets: { opencode: 'maybe' },
    servers: {
      'bad/name': {
        type: 'local',
        command: 'node',
      },
      badEnabled: {
        type: 'local',
        enabled: 'sometimes',
        command: 'node',
      },
      badEnv: {
        type: 'local',
        command: 'node',
        env: { TOKEN: 123 },
      },
      badHeader: {
        type: 'remote',
        url: 'https://mcp.example.com',
        headers: { Authorization: 123 },
      },
      badTimeout: {
        type: 'local',
        command: 'node',
        timeoutMs: 0,
      },
      badTransport: {
        kind: 'stdio',
        command: 'node',
      },
      context7: {
        type: 'local',
      },
      remoteDocs: {
        type: 'remote',
      },
    },
  })

  const result = runGenerate(workspaceRoot, ['--text'])
  const stderr = result.stderr

  expect(result.status).toBe(1)
  expect(stderr).toContain(
    `invalid MCP config in ${realPath.join(workspaceRoot, 'agentplan.jsonc')}`,
  )
  expect(stderr).toContain(
    'mcp.targets.opencode: must be "enabled" or "disabled"',
  )
  expect(stderr).toContain(
    'mcp.servers["bad/name"]: server name must start with a letter or number',
  )
  expect(stderr).toContain(
    'mcp.servers.context7.command: is required for enabled local MCP servers',
  )
  expect(stderr).toContain(
    'mcp.servers.remoteDocs.url: is required for enabled remote MCP servers',
  )
  expect(stderr).toContain('mcp.servers.badEnabled.enabled: must be a boolean')
  expect(stderr).toContain(
    'mcp.servers.badTimeout.timeoutMs: must be a positive number',
  )
  expect(stderr).toContain('mcp.servers.badEnv.env.TOKEN: must be a string')
  expect(stderr).toContain(
    'mcp.servers.badHeader.headers.Authorization: must be a string',
  )
  expect(stderr).toContain('mcp.servers.badTransport.kind: is not supported')
  expect(stderr).toContain(
    'mcp.servers.badTransport.type: must be "local" or "remote"',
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
