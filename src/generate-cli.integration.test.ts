import childProcess from 'node:child_process'
import crypto from 'node:crypto'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'

import { HARNESS_IDS } from './agents/index.ts'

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
  // real home. The default fake home carries the opencode marker (still a
  // detected native harness and the "marker harness" of the resolved harness
  // map) plus the cursor marker, so the `cursor` MCP surface is
  // detection-defaulted. Every MCP surface owns its server entries inside a
  // user-owned file, so the MCP lifecycle these tests drive is the
  // owned-entry one: entries spliced in place, `mcp-entries:<id>` lock records,
  // files never whole-file-deleted. Tests that need a different installed
  // harness set their own marker via setFakeHomeMarkers.
  setFakeHomeMarkers(workspaceRoot, ['.config/opencode', '.cursor'])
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
 * Writes a config. The `config` argument may carry `harnesses` (the root gate)
 * and `servers` (a flat server map); both are unwrapped to their positions so
 * call sites can pass `{ harnesses, servers }`.
 */
function writeWorkspaceMcpConfig(
  workspaceRoot: string,
  config: Record<string, unknown>,
): void {
  const { harnesses, servers, ...flatServers } = config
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
        harnesses: harnesses ?? {},
        skills: {},
        mcp,
      },
      null,
      2,
    )}\n`,
  )
}

/**
 * Writes a config with the given harness bridges gated via the root `harnesses`
 * map, no MCP servers, and no skill sources. Lets harness-surface tests run
 * independently of which harnesses happen to be auto-detected from the fake
 * home.
 */
function writeWorkspaceHarnessConfig(
  workspaceRoot: string,
  harnesses: Record<string, 'enabled' | 'disabled'>,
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
 * The whole-file MCP ownership entries from a lock's unified `artifacts[]`.
 * Every MCP surface is owned-entries now, so production locks never
 * carry these; the helper lets tests assert no `mcp:` record appears.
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

/**
 * The owned-entry MCP record for one surface from a lock's unified
 * `artifacts[]`, or undefined. This is where MCP ownership lives:
 * one `mcp-entries:<surfaceId>` record per file, claiming each managed server
 * entry by the hash of its canonical serialization.
 */
function ownedEntryLockRecord(
  lock: {
    artifacts?: Array<{
      id?: unknown
      path?: unknown
      kind?: unknown
      entries?: unknown
    }>
  },
  surfaceId: string,
): { path: unknown; entries: Record<string, string> } | undefined {
  const record = (lock.artifacts ?? []).find(
    (entry) =>
      entry.id === `mcp-entries:${surfaceId}` && entry.kind === 'owned-entries',
  )

  if (!record) return undefined
  return {
    path: record.path,
    entries: record.entries as Record<string, string>,
  }
}

test('generate creates a fresh cursor MCP workspace journey', () => {
  const workspaceRoot = makeTempWorkspace()

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain('Generate complete.')
  expect(result.stdout).toContain(
    `Config: ${realPath.join(workspaceRoot, 'agentplan.jsonc')}`,
  )
  // The owned-entry birth: one per-entry row per detected surface.
  expect(result.stdout).toContain('Managed MCP entries:')
  expect(result.stdout).toMatch(/written\s+\.cursor\/mcp\.json :: docs/)
  expect(result.stdout).not.toContain('skipped-inactive')
  const jsonRun = runGenerate(workspaceRoot, ['--json'])
  const jsonReport = JSON.parse(jsonRun.stdout)

  // Every MCP surface is owned-entries: the whole-file artifact
  // report is permanently empty and per-entry rows carry the state instead.
  // Undetected surfaces (claude-code, junie) simply plan no operation.
  expect(jsonReport.ownedEntryArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        artifactPath: '.cursor/mcp.json :: docs',
      }),
    ]),
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    false,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.junie/mcp/mcp.json')),
  ).toBe(false)

  const cursorConfig = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  )

  expect(cursorConfig).toEqual({
    mcpServers: {
      docs: {
        command: 'node',
        args: ['docs-server.js'],
      },
    },
  })

  const lock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  // Ownership is per entry under mcp-entries:cursor; no whole-file mcp: record
  // and no separate mcp section exist.
  const cursorRecord = ownedEntryLockRecord(lock, 'cursor')

  expect(cursorRecord?.path).toBe('.cursor/mcp.json')
  expect(cursorRecord?.entries.docs).toMatch(/^[a-f0-9]{64}$/)
  expect(mcpLockEntries(lock)).toEqual([])
  expect(lock.mcp).toBeUndefined()

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  expect(listOutput.mcp).toMatchObject({
    configPath: realPath.join(workspaceRoot, 'agentplan.jsonc'),
  })
  // Both detected surfaces project through the owned-entry path. Order-insensitive:
  // the projection is surfaceId-sorted, so compare as sets.
  expect([...listOutput.mcp.desiredHarnesses].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  expect([...listOutput.mcp.materializedHarnesses].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  expect(listOutput.managedEntries).toEqual(
    expect.arrayContaining([{ file: '.cursor/mcp.json', name: 'docs' }]),
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).not.toContain('MCP')

  const generatedCursorContent = realFs.readFileSync(
    realPath.join(workspaceRoot, '.cursor/mcp.json'),
    'utf8',
  )

  const noOpResult = runGenerate(workspaceRoot, ['--text'])

  expect(noOpResult.status).toBe(0)
  // A run that changes nothing on any surface collapses to a single line and
  // suppresses every section header, including the unchanged entry rows.
  expect(noOpResult.stdout).toContain('No changes.')
  expect(noOpResult.stdout).not.toContain('Managed MCP entries:')
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  ).toBe(generatedCursorContent)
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

  // Only the two detected surfaces (opencode, cursor) claim ownership, each as
  // an owned-entries record carrying exactly the per-entry proof fields and
  // nothing else (id, path, kind, entries). No whole-file mcp: record exists.
  const ownedEntryRecords = (lock.artifacts as Array<{ id: string }>).filter(
    (entry) => entry.id.startsWith('mcp-entries:'),
  )

  expect(ownedEntryRecords.map((entry) => entry.id).sort()).toEqual([
    'mcp-entries:cursor',
    'mcp-entries:opencode',
  ])
  for (const entry of ownedEntryRecords) {
    expect(Object.keys(entry).sort()).toEqual(['entries', 'id', 'kind', 'path'])
  }
  expect(ownedEntryRecords).toContainEqual({
    id: 'mcp-entries:cursor',
    path: '.cursor/mcp.json',
    kind: 'owned-entries',
    entries: { docs: expect.stringMatching(/^[a-f0-9]{64}$/) },
  })
  expect(mcpLockEntries(lock)).toEqual([])

  for (const unownedSurfaceId of ['claude-code', 'junie', 'codex', 'copilot']) {
    expect(ownedEntryLockRecord(lock, unownedSurfaceId)).toBeUndefined()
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
  // The whole-file report is permanently empty; the dry run
  // predicts the owned-entry writes per entry without touching disk.
  expect(output.ownedEntryArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        state: 'written',
        artifactPath: '.cursor/mcp.json :: docs',
      }),
    ]),
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.cursor/mcp.json')),
  ).toBe(false)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(false)
})

test('a dry run after generate reports MCP entries as the real run would', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)

  const settled = runGenerate(workspaceRoot, ['--dry-run', '--text'])

  expect(settled.status).toBe(0)
  expect(settled.stdout).toContain('No changes.')
  expect(settled.stdout).not.toContain('.cursor/mcp.json :: docs')

  const cursorPath = realPath.join(workspaceRoot, '.cursor/mcp.json')
  const edited = JSON.parse(realFs.readFileSync(cursorPath, 'utf8'))

  edited.mcpServers.docs.args = ['edited.js']
  realFs.writeFileSync(cursorPath, JSON.stringify(edited, null, 2))

  const output = JSON.parse(
    runGenerate(workspaceRoot, ['--dry-run', '--json']).stdout,
  )

  expect(output.ownedEntryArtifacts).toEqual(
    expect.arrayContaining([
      { state: 'preserved', artifactPath: '.cursor/mcp.json :: docs' },
      { state: 'unchanged', artifactPath: 'opencode.json :: docs' },
    ]),
  )
})

test('generate preserves user content in an existing .mcp.json while splicing the managed entry in', () => {
  // Under whole-file ownership an existing user .mcp.json blocked the surface
  // entirely. Owned-entries is STRONGER: the file stays the
  // user's — their own server survives verbatim — and only the managed `docs`
  // entry is spliced in beside it, claimed per entry in the lock.
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { opencode: 'disabled', 'claude-code': 'enabled' },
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
  expect(generateResult.stdout).toMatch(/written\s+\.mcp\.json :: docs/)
  const onDisk = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, '.mcp.json'), 'utf8'),
  )

  // The user's cohabiting server is untouched; the managed one was added.
  expect(onDisk.mcpServers.user).toEqual({
    command: 'node',
    args: ['user.js'],
  })
  expect(onDisk.mcpServers.docs).toEqual({
    command: 'node',
    args: ['docs-server.js'],
  })

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  // No whole-file preserve machinery fires: the file is user-owned by
  // construction, and only the managed entry is claimed.
  expect(listOutput.managedEntries).toEqual(
    expect.arrayContaining([{ file: '.mcp.json', name: 'docs' }]),
  )
  expect(listOutput.managedEntries).not.toContainEqual({
    file: '.mcp.json',
    name: 'user',
  })

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).not.toContain('.mcp.json')
})

test('generate leaves user-owned artifacts at disabled harnesses alone across repeated runs', () => {
  // An undetected, ungated cursor surface plans NOTHING for the user's own
  // .cursor/mcp.json: no owned-entry row ever names it, no claim is recorded,
  // and repeated runs leave the file byte-identical.
  const workspaceRoot = makeTempWorkspace()

  // cursor must stay an inactive target for this scenario, so its detection
  // marker is dropped from the fake home; only opencode remains installed.
  setFakeHomeMarkers(workspaceRoot, ['.config/opencode'])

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

  for (const run of [
    runGenerate(workspaceRoot, ['--json']),
    runGenerate(workspaceRoot, ['--json']),
  ]) {
    expect(run.status).toBe(0)
    const report = JSON.parse(run.stdout)

    // No whole-file rows exist at all, and no owned-entry row ever touches
    // the inactive cursor surface's file.
    for (const row of report.ownedEntryArtifacts as Array<{
      artifactPath: string
    }>) {
      expect(row.artifactPath).not.toContain('.cursor/mcp.json')
    }
  }

  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  ).toBe(userCursorConfig)

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  // No claim was ever recorded over the user's file.
  expect(listOutput.managedEntries).not.toContainEqual(
    expect.objectContaining({ file: '.cursor/mcp.json' }),
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).not.toContain('.cursor/mcp.json')
})

test('generate does NOT re-adopt managed artifacts after another agentplan version rewrites the lock: provenance is gone, so the entry is preserved unclaimed (squatter protection)', () => {
  // Branch-switch behavior under provenance-first ownership. An agentplan without
  // MCP support rewrites the lock wholesale, dropping the owned-entry ownership
  // records while the managed artifacts stay on disk. Back on this version, the
  // ledger no longer proves agentplan wrote those entries: a byte-identical
  // on-disk entry with no record is INDISTINGUISHABLE from a user-authored
  // squatter, so provenance-first ownership PRESERVES it unclaimed rather than
  // re-adopting it. This is the accepted harness-file tradeoff (squatter protection
  // over recovery) generalized to the cross-version path — the safe direction:
  // never re-claim data we cannot prove is ours. The cost is that management does
  // not auto-resume after the lock records are lost; the user re-establishes
  // ownership by removing the orphaned entry (agentplan then births it, proven).
  const workspaceRoot = makeTempWorkspace()
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  const managedContent = realFs.readFileSync(
    realPath.join(workspaceRoot, '.cursor/mcp.json'),
    'utf8',
  )

  const lockWithoutMcp = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))

  // Simulate the MCP-unaware version: it rewrites the unified ledger without
  // the owned-entry ownership records.
  lockWithoutMcp.artifacts = (
    lockWithoutMcp.artifacts as Array<{ id: string }>
  ).filter((entry) => !entry.id.startsWith('mcp-entries:'))
  realFs.writeFileSync(lockPath, `${JSON.stringify(lockWithoutMcp, null, 2)}\n`)

  const readoptResult = runGenerate(workspaceRoot, ['--text'])

  expect(readoptResult.status).toBe(0)
  // The unproven byte-identical entry is preserved as the user's, not re-adopted.
  expect(readoptResult.stdout).toMatch(
    /preserved\s+\.cursor\/mcp\.json :: docs/,
  )
  // The file is left exactly as found: preserved, never clobbered.
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  ).toBe(managedContent)

  const readoptedLock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))

  // No ownership record is restored: the entry stays unclaimed (orphaned).
  expect(ownedEntryLockRecord(readoptedLock, 'cursor')).toBeUndefined()
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)

  // Ownership is NOT re-established, so a config change is DECLINED, not written:
  // agentplan cannot prove the on-disk entry is its own, so it leaves it as found
  // rather than clobbering what could be user-authored. The rename does not land.
  writeWorkspaceConfig(workspaceRoot, ['renamed-docs-server.js'])
  const updateResult = runGenerate(workspaceRoot, ['--text'])

  expect(updateResult.status).toBe(0)
  expect(updateResult.stdout).not.toMatch(
    /written\s+\.cursor\/mcp\.json :: docs/,
  )
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  ).toBe(managedContent)
})

test('generate protects lock-owned Claude Code MCP artifacts through lifecycle changes', () => {
  const workspaceRoot = makeTempWorkspace()
  const secret = 'agentplan-claude-local-secret'

  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { opencode: 'disabled', 'claude-code': 'enabled' },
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
  expect(JSON.parse(dryRunResult.stdout).ownedEntryArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        state: 'written',
        artifactPath: '.mcp.json :: docs',
      }),
    ]),
  )
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    false,
  )

  const initialResult = runGenerate(workspaceRoot, ['--text'])

  expect(initialResult.status).toBe(0)
  expect(initialResult.stdout).toMatch(/written\s+\.mcp\.json :: docs/)
  expect(initialResult.stdout + initialResult.stderr).not.toContain(secret)
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'opencode.json'))).toBe(
    false,
  )

  const mcpPath = realPath.join(workspaceRoot, '.mcp.json')
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const initialMcp = JSON.parse(realFs.readFileSync(mcpPath, 'utf8'))
  const initialLock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))
  const initialRecord = ownedEntryLockRecord(initialLock, 'claude-code')

  expect(initialMcp).toEqual({
    mcpServers: {
      docs: {
        command: 'node',
        args: ['docs-server.js'],
        env: { DOCS_TOKEN: secret },
      },
    },
  })
  // The lock claims the entry by canonical hash — never the raw value.
  expect(initialRecord?.path).toBe('.mcp.json')
  expect(initialRecord?.entries.docs).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(initialLock)).not.toContain(secret)

  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { opencode: 'disabled', 'claude-code': 'enabled' },
    servers: {
      docs: { command: 'node', args: ['new-docs-server.js'] },
    },
  })
  const updateResult = runGenerate(workspaceRoot, ['--text'])
  const updatedMcp = JSON.parse(realFs.readFileSync(mcpPath, 'utf8'))
  const updatedLock = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))
  const updatedRecord = ownedEntryLockRecord(updatedLock, 'claude-code')

  expect(updateResult.status).toBe(0)
  expect(updateResult.stdout).toMatch(/written\s+\.mcp\.json :: docs/)
  expect(updatedMcp.mcpServers.docs).toEqual({
    command: 'node',
    args: ['new-docs-server.js'],
  })
  expect(updatedRecord?.entries.docs).not.toBe(initialRecord?.entries.docs)

  // Drift: the user edits INSIDE the managed entry. Doctor warns (the entry is
  // theirs now) and a regenerate declines it, leaving the edit intact.
  const drifted = realFs
    .readFileSync(mcpPath, 'utf8')
    .replace('"node"', '"USER-EDITED"')

  realFs.writeFileSync(mcpPath, drifted)
  const driftDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(driftDoctorResult.status).toBe(0)
  expect(driftDoctorResult.stderr).toContain(
    'managed MCP entry .mcp.json :: docs was edited and is now preserved as yours',
  )

  const driftGenerateResult = runGenerate(workspaceRoot, ['--text'])

  expect(driftGenerateResult.status).toBe(0)
  expect(realFs.readFileSync(mcpPath, 'utf8')).toBe(drifted)

  realFs.unlinkSync(mcpPath)
  const recoveryResult = runGenerate(workspaceRoot, ['--text'])

  expect(recoveryResult.status).toBe(0)
  expect(recoveryResult.stdout).toMatch(/written\s+\.mcp\.json :: docs/)
  expect(
    JSON.parse(realFs.readFileSync(mcpPath, 'utf8')).mcpServers.docs,
  ).toEqual({
    command: 'node',
    args: ['new-docs-server.js'],
  })

  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { opencode: 'disabled', 'claude-code': 'disabled' },
    servers: {
      docs: { command: 'node', args: ['new-docs-server.js'] },
    },
  })
  const cleanupResult = runGenerate(workspaceRoot, ['--text'])

  expect(cleanupResult.status).toBe(0)
  // The managed entry is spliced OUT; the user-owned file itself is never
  // deleted.
  expect(cleanupResult.stdout).toMatch(/removed\s+\.mcp\.json :: docs/)
  expect(realFs.existsSync(mcpPath)).toBe(true)
  expect(
    JSON.parse(realFs.readFileSync(mcpPath, 'utf8')).mcpServers,
  ).toBeUndefined()
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)
})

test('generate manages Codex .codex/config.toml as owned entries through its lifecycle', () => {
  // Codex is an owned-entry surface: agentplan owns only the
  // `[mcp_servers.<name>]` tables it wrote, the user owns the file. This drives
  // the birth -> cohabitation -> drift-preserve -> servers-to-zero lifecycle
  // through the real CLI, asserting the observable file and lock state.
  const workspaceRoot = makeTempWorkspace()

  // This test isolates the codex target, so cursor's detection marker is
  // dropped to keep the whole-file MCP surface to codex alone.
  setFakeHomeMarkers(workspaceRoot, ['.config/opencode'])

  const codexDir = realPath.join(workspaceRoot, '.codex')
  const codexPath = realPath.join(codexDir, 'config.toml')

  // The user already owns a config.toml with a setting and their own MCP server.
  realFs.mkdirSync(codexDir, { recursive: true })
  realFs.writeFileSync(
    codexPath,
    '# user codex config\nmodel = "gpt-5"\n\n[mcp_servers.myTool]\ncommand = "mine"\n',
  )
  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { opencode: 'disabled', codex: 'enabled' },
    servers: {
      archived: {
        enabled: false,
        url: 'https://inactive.example.com/secret',
        headers: { Authorization: 'Bearer inactive-codex-secret' },
      },
      docs: { command: 'node', args: ['scripts/mcp/docs.js'] },
    },
  })

  // Birth-into-existing: the managed tables splice into the user's file, keeping
  // the user's setting and cohabiting server.
  const created = runGenerate(workspaceRoot, ['--text'])

  expect(created.status).toBe(0)
  const afterCreate = realFs.readFileSync(codexPath, 'utf8')

  expect(afterCreate).toContain('# user codex config')
  expect(afterCreate).toContain('model = "gpt-5"')
  expect(afterCreate).toContain('[mcp_servers.myTool]')
  expect(afterCreate).toContain('[mcp_servers."docs"]')
  expect(afterCreate).toContain('[mcp_servers."archived"]')
  // A disabled server's secret headers are NOT emitted (only `enabled = false`).
  expect(afterCreate).not.toContain('inactive-codex-secret')

  // The lock claims the managed entries under the owned-entry id, never mcp:codex.
  const lock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )
  const codexEntryRecord = (lock.artifacts ?? []).find(
    (entry: { id?: unknown }) => entry.id === 'mcp-entries:codex',
  )

  expect(codexEntryRecord).toMatchObject({
    id: 'mcp-entries:codex',
    path: '.codex/config.toml',
    kind: 'owned-entries',
  })
  expect(Object.keys(codexEntryRecord.entries).sort()).toEqual([
    'archived',
    'docs',
  ])
  expect(mcpLockEntries(lock).some((e) => e.targetId === 'codex')).toBe(false)

  // A settled re-run changes nothing.
  const settled = runGenerate(workspaceRoot, ['--text'])

  expect(settled.status).toBe(0)
  expect(settled.stdout).toContain('No changes.')
  expect(realFs.readFileSync(codexPath, 'utf8')).toBe(afterCreate)

  // Drift: the user edits a managed entry. doctor warns (the file is theirs), and
  // a regenerate declines that entry, leaving the edit intact.
  const drifted = afterCreate.replace(
    'command = "node"',
    'command = "USER-EDITED"',
  )

  realFs.writeFileSync(codexPath, drifted)
  const driftDoctor = runAgentplan(workspaceRoot, ['doctor'])

  expect(driftDoctor.stderr).toContain('.codex/config.toml :: docs')
  runGenerate(workspaceRoot, ['--text'])
  expect(realFs.readFileSync(codexPath, 'utf8')).toContain(
    'command = "USER-EDITED"',
  )

  // Servers to zero: the managed tables are spliced out, the user's file is kept.
  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { opencode: 'disabled', codex: 'enabled' },
    servers: {},
  })
  const emptied = runGenerate(workspaceRoot, ['--text'])

  expect(emptied.status).toBe(0)
  expect(realFs.existsSync(codexPath)).toBe(true)
  const afterEmpty = realFs.readFileSync(codexPath, 'utf8')

  expect(afterEmpty).toContain('model = "gpt-5"')
  expect(afterEmpty).toContain('[mcp_servers.myTool]')
  // The drifted `docs` entry stays the user's; `archived` (undrifted) is removed.
  expect(afterEmpty).not.toContain('[mcp_servers."archived"]')
})

// Cursor and Junie share an identical owned-entry lifecycle on the mcpServers
// family (same phases, same runtime-OAuth behavior), differing only in artifact
// path. They are parametrized here. Claude Code, Codex, and opencode have
// structurally different lifecycle tests (secret/dry-run, TOML format,
// default-on enablement) and intentionally stay separate above.
type McpServersLifecycleCase = {
  label: 'cursor' | 'junie'
  dir: string
  artifactPath: string
}

const mcpServersLifecycleCases: McpServersLifecycleCase[] = [
  {
    label: 'cursor',
    dir: '.cursor',
    artifactPath: '.cursor/mcp.json',
  },
  {
    label: 'junie',
    dir: '.junie/mcp',
    artifactPath: '.junie/mcp/mcp.json',
  },
]

function ownedEntryLine(
  verb: string,
  artifactPath: string,
  entryName: string,
): RegExp {
  return new RegExp(
    `${verb}\\s+${artifactPath.replace(/\./g, '\\.')} :: ${entryName}`,
  )
}

describe.each(mcpServersLifecycleCases)(
  'generate protects lock-owned $label MCP artifacts through lifecycle changes',
  ({ label, dir, artifactPath }) => {
    test('preserves user-owned, creates, updates, preserves drift, recovers, cleans up, and materializes OAuth at runtime', () => {
      const workspaceRoot = makeTempWorkspace()

      // The label under test is enabled explicitly by each config below, so
      // cursor's detection marker is dropped to keep any other MCP surface
      // (cursor for the junie case) out of the run.
      setFakeHomeMarkers(workspaceRoot, ['.config/opencode'])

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
        harnesses: { opencode: 'disabled', [label]: 'enabled' },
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
            headers: { 'X-Workspace-Id': '${WORKSPACE_ID}' },
          },
        },
      })

      // Cohabitation: the pre-existing user file is never blocked
      // or clobbered — the user's own server survives and the managed entries
      // splice in beside it. Stronger than the old whole-file preserve.
      const cohabitResult = runGenerate(workspaceRoot, ['--text'])

      expect(cohabitResult.status).toBe(0)
      expect(cohabitResult.stdout).toMatch(
        ownedEntryLine('written', artifactPath, 'docs'),
      )
      expect(cohabitResult.stdout).toMatch(
        ownedEntryLine('written', artifactPath, 'search'),
      )
      const cohabited = JSON.parse(realFs.readFileSync(fullPath, 'utf8'))

      expect(cohabited.mcpServers.user).toEqual({
        command: 'node',
        args: ['user.js'],
      })
      expect(cohabited.mcpServers.docs).toBeDefined()

      const cohabitList = JSON.parse(
        runAgentplan(workspaceRoot, ['list', '--json']).stdout,
      )

      expect(cohabitList.mcp).toMatchObject({
        desiredHarnesses: [label],
        materializedHarnesses: [label],
      })
      const cohabitDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

      expect(cohabitDoctorResult.status).toBe(0)
      expect(cohabitDoctorResult.stderr).not.toContain(artifactPath)

      // Birth: with the file gone, the next run creates it carrying only the
      // managed entries — the disabled server (and its secret) never lands.
      realFs.unlinkSync(fullPath)
      const createdResult = runGenerate(workspaceRoot, ['--text'])

      expect(createdResult.status).toBe(0)
      expect(createdResult.stdout).toMatch(
        ownedEntryLine('written', artifactPath, 'docs'),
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
            headers: { 'X-Workspace-Id': '${WORKSPACE_ID}' },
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

      // Ownership is claimed per entry; no whole-file record or mcp section.
      const createdRecord = ownedEntryLockRecord(createdLock, label)

      expect(createdRecord?.path).toBe(artifactPath)
      expect(Object.keys(createdRecord?.entries ?? {}).sort()).toEqual([
        'docs',
        'search',
      ])
      expect(mcpLockEntries(createdLock)).toEqual([])
      expect(createdLock.mcp).toBeUndefined()

      const settledResult = runGenerate(workspaceRoot, ['--text'])

      expect(settledResult.status).toBe(0)
      // Nothing changed on any surface, so the settled run collapses to one
      // line instead of showing the entries as unchanged rows.
      expect(settledResult.stdout).toContain('No changes.')
      expect(settledResult.stdout).not.toContain('Managed MCP entries:')
      expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)

      // Config moves on: docs changes and search is dropped. Owned-entry
      // surfaces have no whole-file staleness projection, so list and doctor
      // stay quiet until the regenerate lands the update and the removal.
      writeWorkspaceMcpConfig(workspaceRoot, {
        harnesses: { opencode: 'disabled', [label]: 'enabled' },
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
        desiredHarnesses: [label],
        materializedHarnesses: [label],
      })
      expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)
      const updateResult = runGenerate(workspaceRoot, ['--text'])

      expect(updateResult.status).toBe(0)
      expect(updateResult.stdout).toMatch(
        ownedEntryLine('written', artifactPath, 'docs'),
      )
      expect(updateResult.stdout).toMatch(
        ownedEntryLine('removed', artifactPath, 'search'),
      )
      const updatedContent = realFs.readFileSync(fullPath, 'utf8')

      expect(JSON.parse(updatedContent).mcpServers.docs.args).toEqual([
        'new-docs-server.js',
      ])
      expect(JSON.parse(updatedContent).mcpServers.search).toBeUndefined()

      // Drift: the user edits INSIDE the managed entry. Doctor warns (the
      // entry is theirs now, a warning not an error) and a regenerate declines
      // it, leaving the edit intact.
      const drifted = updatedContent.replace('"node"', '"USER-EDITED"')

      realFs.writeFileSync(fullPath, drifted)
      const driftDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

      expect(driftDoctorResult.status).toBe(0)
      expect(driftDoctorResult.stderr).toContain(
        `managed MCP entry ${artifactPath} :: docs was edited and is now preserved as yours`,
      )
      const driftGenerateResult = runGenerate(workspaceRoot, ['--text'])

      expect(driftGenerateResult.status).toBe(0)
      expect(realFs.readFileSync(fullPath, 'utf8')).toBe(drifted)

      realFs.unlinkSync(fullPath)
      const recoveryResult = runGenerate(workspaceRoot, ['--text'])

      expect(recoveryResult.status).toBe(0)
      expect(recoveryResult.stdout).toMatch(
        ownedEntryLine('written', artifactPath, 'docs'),
      )
      expect(
        JSON.parse(realFs.readFileSync(fullPath, 'utf8')).mcpServers.docs,
      ).toEqual({ command: 'node', args: ['new-docs-server.js'] })

      // Disable the target: the managed entry is spliced OUT, and the file is
      // never deleted, so the nested
      // directory is not pruned either.
      writeWorkspaceMcpConfig(workspaceRoot, {
        harnesses: { [label]: 'disabled' },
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
        ownedEntryLine('removed', artifactPath, 'docs'),
      )
      expect(realFs.existsSync(fullPath)).toBe(true)
      expect(
        JSON.parse(realFs.readFileSync(fullPath, 'utf8')).mcpServers,
      ).toBeUndefined()

      // OAuth runtime: the oauth block configures runtime token acquisition
      // and never lands in the emitted entry.
      writeWorkspaceMcpConfig(workspaceRoot, {
        harnesses: { opencode: 'disabled', [label]: 'enabled' },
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
        ownedEntryLine('written', artifactPath, 'auth'),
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

  expect(dryRunOutput).toMatchObject({
    dryRun: true,
    noOp: false,
    agentsMd: 'planned',
    bridgeArtifacts: [],
  })
  // Canonical instructions are planned independently of MCP. No MCP operation
  // exists and the preview writes no output or ownership files.
  expect(dryRunOutput.ownedEntryArtifacts).toEqual([])
  expect(realFs.existsSync(realPath.join(workspaceRoot, 'AGENTS.md'))).toBe(
    false,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(false)
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.cursor/mcp.json')),
  ).toBe(false)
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
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.cursor/mcp.json')),
  ).toBe(false)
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
    'claude-code': 'enabled',
    opencode: 'disabled',
  })

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  // The first generate writes AGENTS.md, copies it to CLAUDE.md, and links the
  // Claude skills bridge: each change appears under the right section.
  expect(result.stdout).toContain('AGENTS.md updated')
  expect(result.stdout).toContain('Bridges:')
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
  expect(settledResult.stdout).not.toContain('Bridges:')

  // The JSON report carries the unified no-op signal and the per-surface
  // outcomes. Executor verification of unchanged instruction bytes emits no
  // changed harness rows.
  const settledJson = JSON.parse(runGenerate(workspaceRoot, ['--json']).stdout)

  expect(settledJson.noOp).toBe(true)
  expect(settledJson.agentsMd).toBe('unchanged')
  expect(settledJson.bridgeArtifacts).toEqual([])
  expect(settledJson.skillArtifacts).toEqual([])
})

test('generate preserves user content in an existing .cursor/mcp.json across CLI surfaces', () => {
  // The owned-entry replacement for the whole-file "user-owned preserved"
  // contract: the file stays the user's — their setting survives —
  // and the managed entry cohabits beside it, claimed per entry.
  const workspaceRoot = makeTempWorkspace()
  const userCursor = '{"theme":"user"}\n'

  realFs.mkdirSync(realPath.join(workspaceRoot, '.cursor'))
  realFs.writeFileSync(
    realPath.join(workspaceRoot, '.cursor/mcp.json'),
    userCursor,
  )

  const generateResult = runGenerate(workspaceRoot, ['--text'])

  expect(generateResult.status).toBe(0)
  expect(generateResult.stdout).toMatch(/written\s+\.cursor\/mcp\.json :: docs/)
  const onDisk = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  )

  expect(onDisk.theme).toBe('user')
  expect(onDisk.mcpServers.docs).toEqual({
    command: 'node',
    args: ['docs-server.js'],
  })

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  // No whole-file preserve machinery fires; the managed entry (and only it)
  // is claimed.
  expect(listOutput.managedEntries).toEqual(
    expect.arrayContaining([{ file: '.cursor/mcp.json', name: 'docs' }]),
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).not.toContain('.cursor/mcp.json')
  expect(doctorResult.stderr).not.toContain('overwrite')
})

test('generate protects lock-owned .cursor/mcp.json through update drift and recovery', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  const initialLock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  const initialHash = ownedEntryLockRecord(initialLock, 'cursor')?.entries.docs

  writeWorkspaceConfig(workspaceRoot, ['new-docs-server.js'])
  const updateResult = runGenerate(workspaceRoot, ['--text'])
  const updatedCursor = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  )

  const updatedLock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  expect(updateResult.status).toBe(0)
  expect(updateResult.stdout).toMatch(/written\s+\.cursor\/mcp\.json :: docs/)
  expect(updatedCursor.mcpServers.docs).toEqual({
    command: 'node',
    args: ['new-docs-server.js'],
  })
  expect(ownedEntryLockRecord(updatedLock, 'cursor')?.entries.docs).not.toBe(
    initialHash,
  )

  // Drift: the user edits INSIDE the managed entry. Doctor warns (the entry is
  // theirs now, a warning not an error), a regenerate declines it, and the
  // lock hands its ownership back.
  const drifted = realFs
    .readFileSync(realPath.join(workspaceRoot, '.cursor/mcp.json'), 'utf8')
    .replace('"node"', '"USER-EDITED"')

  realFs.writeFileSync(
    realPath.join(workspaceRoot, '.cursor/mcp.json'),
    drifted,
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).toContain(
    'managed MCP entry .cursor/mcp.json :: docs was edited and is now preserved as yours',
  )

  const driftGenerateResult = runGenerate(workspaceRoot, ['--text'])

  expect(driftGenerateResult.status).toBe(0)
  expect(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  ).toBe(drifted)

  const driftLock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  // The declined entry drops out of the lock's claim; ownership is handed back
  // so the drifted entry is never reclaimed silently.
  expect(ownedEntryLockRecord(driftLock, 'cursor')).toBeUndefined()

  realFs.unlinkSync(realPath.join(workspaceRoot, '.cursor/mcp.json'))
  const recoveryResult = runGenerate(workspaceRoot, ['--text'])
  const recoveredCursor = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  )

  expect(recoveryResult.status).toBe(0)
  expect(recoveryResult.stdout).toMatch(/written\s+\.cursor\/mcp\.json :: docs/)
  expect(recoveredCursor.mcpServers.docs).toEqual({
    command: 'node',
    args: ['new-docs-server.js'],
  })
})

test('generate handles disabled server toggles across CLI surfaces', () => {
  const workspaceRoot = makeTempWorkspace()

  expect(runGenerate(workspaceRoot, ['--text']).status).toBe(0)
  const defaultEnabledCursor = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  )

  expect(defaultEnabledCursor.mcpServers.docs).toEqual({
    command: 'node',
    args: ['docs-server.js'],
  })

  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { 'claude-code': 'enabled' },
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
  const disabledCursor = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  )

  expect(disabledResult.status).toBe(0)
  // cursor omits disabled servers, so the toggle splices its entry OUT of the
  // user-owned file (which survives with the emptied container dropped).
  expect(disabledResult.stdout).toMatch(/removed\s+\.cursor\/mcp\.json :: docs/)
  expect(disabledCursor.mcpServers).toBeUndefined()
  expect(disabledCursor).toEqual({})
  expect(JSON.stringify(disabledCursor)).not.toContain(
    'disabled-docs-server.js',
  )
  expect(JSON.stringify(disabledCursor)).not.toContain('inactive-secret')
  // claude-code has nothing to emit (its only server is disabled and omitted),
  // so no .mcp.json is ever born — no empty-map file to launch nothing.
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    false,
  )

  const disabledListResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(disabledListResult.status).toBe(0)
  const disabledList = JSON.parse(disabledListResult.stdout)

  // A disabled server is omitted from every surface that cannot persist
  // disablement; opencode persists it as an owned `{ enabled: false }` entry,
  // so it still materializes there.
  // Order-insensitive: the projection is surfaceId-sorted, so the
  // per-server target arrays are compared as sets (sort before compare).
  const disabledDocs = disabledList.mcp.servers.find(
    (server: { name: string }) => server.name === 'docs',
  )
  expect(disabledDocs).toMatchObject({ name: 'docs', enabled: false })
  expect([...disabledDocs.desiredHarnesses].sort()).toEqual([
    'claude-code',
    'cursor',
    'opencode',
  ])
  expect([...disabledDocs.materializedHarnesses].sort()).toEqual(['opencode'])
  expect([...disabledDocs.omittedHarnesses].sort()).toEqual([
    'claude-code',
    'cursor',
  ])

  const disabledDoctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(disabledDoctorResult.status).toBe(0)
  expect(disabledDoctorResult.stderr).not.toContain('claude-code')

  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { 'claude-code': 'enabled' },
    servers: {
      docs: {
        enabled: true,
        command: 'node',
        args: ['enabled-docs-server.js'],
      },
    },
  })
  const reenabledResult = runGenerate(workspaceRoot, ['--text'])
  const reenabledCursor = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  )

  const reenabledListResult = runAgentplan(workspaceRoot, ['list', '--json'])
  const reenabledList = JSON.parse(reenabledListResult.stdout)

  expect(reenabledResult.status).toBe(0)
  expect(reenabledResult.stdout).toMatch(
    /written\s+\.cursor\/mcp\.json :: docs/,
  )
  expect(reenabledCursor.mcpServers.docs).toEqual({
    command: 'node',
    args: ['enabled-docs-server.js'],
  })
  expect(reenabledListResult.status).toBe(0)
  // Order-insensitive: sort before compare.
  const reenabledDocs = reenabledList.mcp.servers.find(
    (server: { name: string }) => server.name === 'docs',
  )
  expect(reenabledDocs).toMatchObject({ name: 'docs', enabled: true })
  expect([...reenabledDocs.materializedHarnesses].sort()).toEqual([
    'claude-code',
    'cursor',
    'opencode',
  ])
  expect(reenabledDocs.omittedHarnesses).toEqual([])
})

test('MCP artifact lock list and verify state stay consistent across surfaces', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { 'claude-code': 'enabled' },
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
  const cursorPath = realPath.join(workspaceRoot, '.cursor/mcp.json')
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  const cursorText = realFs.readFileSync(cursorPath, 'utf8')
  const lockText = realFs.readFileSync(lockPath, 'utf8')
  const cursorConfig = JSON.parse(cursorText)
  const lock = JSON.parse(lockText)

  expect(cursorConfig.mcpServers.docs).toEqual({
    command: 'node',
    args: ['docs-server.js'],
  })
  // cursor omits disabled servers, so the archived server never lands.
  expect(cursorConfig.mcpServers.archived).toBeUndefined()
  expect(cursorText).not.toContain('inactive-secret')
  expect(realFs.existsSync(realPath.join(workspaceRoot, '.mcp.json'))).toBe(
    true,
  )
  // MCP ownership lives in the unified ledger; there is no separate mcp section.
  expect(lock.mcp).toBeUndefined()

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  // Order-insensitive: sort before compare.
  expect([...listOutput.mcp.materializedHarnesses].sort()).toEqual([
    'claude-code',
    'cursor',
    'opencode',
  ])
  // Order-insensitive: sort the per-server target arrays before
  // compare (the projection is surfaceId-sorted).
  const archivedRow = listOutput.mcp.servers.find(
    (server: { name: string }) => server.name === 'archived',
  )
  expect(archivedRow).toMatchObject({ name: 'archived', enabled: false })
  // opencode persists the disabled stub as an owned entry.
  expect([...archivedRow.materializedHarnesses].sort()).toEqual(['opencode'])
  expect([...archivedRow.omittedHarnesses].sort()).toEqual([
    'claude-code',
    'cursor',
  ])
  const docsRow = listOutput.mcp.servers.find(
    (server: { name: string }) => server.name === 'docs',
  )
  expect(docsRow).toMatchObject({ name: 'docs', enabled: true })
  expect([...docsRow.materializedHarnesses].sort()).toEqual([
    'claude-code',
    'cursor',
    'opencode',
  ])
  expect(docsRow.omittedHarnesses).toEqual([])
  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
  expect(doctorResult.stderr).not.toContain('claude-code')

  const repeatResult = runGenerate(workspaceRoot, ['--text'])

  expect(repeatResult.status).toBe(0)
  // The settled run changes nothing, so it collapses to a single line.
  expect(repeatResult.stdout).toContain('No changes.')
  expect(repeatResult.stdout).not.toContain('Managed MCP entries:')
  expect(realFs.readFileSync(cursorPath, 'utf8')).toBe(cursorText)
  const settledLockText = realFs.readFileSync(lockPath, 'utf8')

  // Unchanged entries stay claimed in the per-entry ledger record.
  const settledRecord = ownedEntryLockRecord(
    JSON.parse(settledLockText),
    'cursor',
  )

  expect(settledRecord?.path).toBe('.cursor/mcp.json')
  expect(settledRecord?.entries.docs).toMatch(/^[a-f0-9]{64}$/)
  const secondRepeatResult = runGenerate(workspaceRoot, ['--text'])

  expect(secondRepeatResult.status).toBe(0)
  expect(realFs.readFileSync(cursorPath, 'utf8')).toBe(cursorText)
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
    harnesses: { cursor: 'disabled', 'claude-code': 'enabled' },
    servers: {
      docs: { command: 'node', args: ['docs-server.js'] },
    },
  })
  const removalResult = runGenerate(workspaceRoot, ['--text'])

  expect(removalResult.status).toBe(0)
  // Disabling cursor splices its managed entry OUT; the user-owned file itself
  // is never deleted.
  expect(removalResult.stdout).toMatch(/removed\s+\.cursor\/mcp\.json :: docs/)
  expect(realFs.existsSync(cursorPath)).toBe(true)
  expect(
    JSON.parse(realFs.readFileSync(cursorPath, 'utf8')).mcpServers,
  ).toBeUndefined()
  // The user's wholesale rewrite of .mcp.json removed the managed docs entry;
  // an absent entry may be re-claimed, so the regenerate splices it back in
  // BESIDE the user's own server (cohabitation), which survives verbatim.
  const mcpAfterRemoval = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, '.mcp.json'), 'utf8'),
  )

  expect(mcpAfterRemoval.mcpServers.user).toEqual({
    command: 'node',
    args: ['user.js'],
  })
  expect(mcpAfterRemoval.mcpServers.docs).toEqual({
    command: 'node',
    args: ['docs-server.js'],
  })
})

test('generate materializes MCP for multiple harnesses without schema leakage', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { 'claude-code': 'enabled', junie: 'enabled' },
    servers: {
      docs: { command: 'node', args: ['docs-server.js'] },
    },
  })

  const generateResult = runGenerate(workspaceRoot, ['--json'])

  expect(generateResult.status).toBe(0)
  const generateOutput = JSON.parse(generateResult.stdout)

  expect(generateOutput.ownedEntryArtifacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        state: 'written',
        artifactPath: '.cursor/mcp.json :: docs',
      }),
      expect.objectContaining({
        state: 'written',
        artifactPath: '.mcp.json :: docs',
      }),
      expect.objectContaining({
        state: 'written',
        artifactPath: '.junie/mcp/mcp.json :: docs',
      }),
    ]),
  )

  const cursorConfig = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  )

  expect(cursorConfig).toEqual({
    mcpServers: {
      docs: { command: 'node', args: ['docs-server.js'] },
    },
  })
  expect(cursorConfig).not.toHaveProperty('$schema')
  expect(cursorConfig).not.toHaveProperty('mcp')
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

  expect(listOutput.managedEntries).toEqual(
    expect.arrayContaining([
      { file: '.cursor/mcp.json', name: 'docs' },
      { file: '.mcp.json', name: 'docs' },
      { file: '.junie/mcp/mcp.json', name: 'docs' },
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
  expect(opencodeConfig.mcp.servers.filesystem).toMatchObject({
    command: [
      'npx',
      '-y',
      '@modelcontextprotocol/server-filesystem',
      '/tmp/path with spaces',
    ],
    cwd: 'tools/mcp',
    environment: { FILESYSTEM_TOKEN: '${FILESYSTEM_TOKEN}' },
    timeout: { startup: 10000, catalog: 10000, execution: 10000 },
    disabled: false,
  })
  expect(opencodeConfig.mcp.servers.filesystem).not.toHaveProperty('env')
  expect(opencodeConfig.mcp.servers.nodeScript.command).toEqual([
    'node',
    'scripts/mcp/docs.js',
    '--scope',
    'support tickets',
  ])
  expect(opencodeConfig.mcp.servers.bunDev.command).toEqual([
    'bunx',
    'tsx',
    'scripts/mcp/dev.ts',
  ])
  expect(opencodeConfig.mcp.servers.dotnetTool.command).toEqual([
    'dnx',
    'mcp-server-package',
    '--option',
    'value with spaces',
  ])
  expect(opencodeConfig.mcp.servers.noArgs.command).toEqual(['node'])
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
          'X-Workspace-Id': '${WORKSPACE_ID}',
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
  expect(opencodeConfig.mcp.servers.plain).toMatchObject({
    url: 'https://mcp.example.com/plain',
    disabled: false,
  })
  expect(opencodeConfig.mcp.servers.tokenHeader).toMatchObject({
    url: 'https://mcp.example.com/authenticated',
    headers: {
      Authorization: 'Bearer ${MCP_REMOTE_TOKEN}',
      'X-Workspace-Id': '${WORKSPACE_ID}',
    },
    oauth: false,
    disabled: false,
  })
  expect(opencodeConfig.mcp.servers.oauthObject).toMatchObject({
    url: 'https://mcp.example.com/oauth',
    oauth: {
      scope: 'docs:read',
    },
    timeout: { startup: 15000, catalog: 15000, execution: 15000 },
    disabled: false,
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
  expect(opencodeText).toContain('agentplan-disabled-secret-value')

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
  expect(initialResult.stdout).toMatch(/written\s+\.cursor\/mcp\.json :: docs/)
  expect(initialResult.stdout).toMatch(
    /written\s+\.cursor\/mcp\.json :: search/,
  )

  writeWorkspaceMcpConfig(workspaceRoot, {
    servers: {
      docs: {
        command: 'node',
        args: ['docs-server.js'],
      },
    },
  })
  const removedServerResult = runGenerate(workspaceRoot, ['--text'])
  const cursorAfterServerRemoval = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.cursor/mcp.json'),
      'utf8',
    ),
  )

  expect(removedServerResult.status).toBe(0)
  // Dropping the search server splices only ITS entry out; docs stays.
  expect(removedServerResult.stdout).toMatch(
    /removed\s+\.cursor\/mcp\.json :: search/,
  )
  expect(cursorAfterServerRemoval.mcpServers.docs).toBeDefined()
  expect(cursorAfterServerRemoval.mcpServers.search).toBeUndefined()

  const listAfterServerRemoval = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listAfterServerRemoval.status).toBe(0)
  const serverRemovalList = JSON.parse(listAfterServerRemoval.stdout)

  // Order-insensitive: sort before compare.
  expect([...serverRemovalList.mcp.materializedHarnesses].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  expect(serverRemovalList.mcp.servers).toHaveLength(1)
  const removalDocs = serverRemovalList.mcp.servers[0]
  expect(removalDocs).toMatchObject({ name: 'docs' })
  // Order-insensitive: sort before compare.
  expect([...removalDocs.materializedHarnesses].sort()).toEqual([
    'cursor',
    'opencode',
  ])
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)

  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { cursor: 'disabled' },
    servers: {
      docs: {
        command: 'node',
        args: ['docs-server.js'],
      },
    },
  })
  const disabledHarnessResult = runGenerate(workspaceRoot, ['--text'])

  expect(disabledHarnessResult.status).toBe(0)
  // Disabling cursor splices its managed entry OUT; the file itself survives
  // (the file is never deleted).
  expect(disabledHarnessResult.stdout).toMatch(
    /removed\s+\.cursor\/mcp\.json :: docs/,
  )
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.cursor/mcp.json')),
  ).toBe(true)
  expect(
    JSON.parse(
      realFs.readFileSync(
        realPath.join(workspaceRoot, '.cursor/mcp.json'),
        'utf8',
      ),
    ).mcpServers,
  ).toBeUndefined()

  const listAfterTargetRemoval = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listAfterTargetRemoval.status).toBe(0)
  const targetRemovalList = JSON.parse(listAfterTargetRemoval.stdout)

  // cursor is disabled; opencode (detected) still manages docs via entries.
  expect(targetRemovalList.mcp.materializedHarnesses).toEqual(['opencode'])
  expect(targetRemovalList.managedEntries).not.toContainEqual(
    expect.objectContaining({ file: '.cursor/mcp.json' }),
  )

  const verifyAfterTargetRemoval = runAgentplan(workspaceRoot, ['doctor'])

  expect(verifyAfterTargetRemoval.status).toBe(0)
  expect(verifyAfterTargetRemoval.stderr).not.toContain('MCP')

  writeWorkspaceMcpConfig(workspaceRoot, { servers: {} })
  const noMcpResult = runGenerate(workspaceRoot, ['--text'])

  // The first zero-servers run still has work: the docs entry agentplan owned
  // inside opencode.json is spliced out (the file itself stays).
  expect(noMcpResult.status).toBe(0)
  expect(noMcpResult.stdout).toMatch(/removed\s+opencode\.json :: docs/)

  // The follow-up run is settled: nothing left to remove anywhere. The emptied
  // user-owned files stay behind (never deleted).
  const settledResult = runGenerate(workspaceRoot, ['--text'])

  expect(settledResult.status).toBe(0)
  expect(settledResult.stdout).toContain('No changes.')
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.cursor/mcp.json')),
  ).toBe(true)
  expect(runAgentplan(workspaceRoot, ['doctor']).status).toBe(0)
})

test('generate never deletes lock-listed artifacts outside the workspace root', () => {
  // The lock arrives from disk and can carry any path, e.g. via a pulled
  // branch. An entry whose path escapes the root must be dropped on read and
  // never unlinked, even when its hash matches.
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
        schemaVersion: 2,
        instructions: { sources: [] },
        artifacts: [
          {
            id: 'mcp:retired',
            path: '../victim.json',
            kind: 'file',
            contentHash: victimHash,
          },
        ],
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

  // A directory sits where the cursor artifact file would go, blocking the
  // write. The owned-entry executor declines the whole operation (a squatter
  // is the user's) rather than clobber it: reported as a preserved entry.
  realFs.mkdirSync(realPath.join(workspaceRoot, '.cursor'))
  realFs.mkdirSync(realPath.join(workspaceRoot, '.cursor/mcp.json'))

  const generateResult = runGenerate(workspaceRoot, ['--text'])

  expect(generateResult.status).toBe(0)
  expect(generateResult.stdout).toMatch(
    /preserved\s+\.cursor\/mcp\.json :: docs/,
  )
  expect(
    realFs
      .statSync(realPath.join(workspaceRoot, '.cursor/mcp.json'))
      .isDirectory(),
  ).toBe(true)

  const lock = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, 'agentplan.lock.json'),
      'utf8',
    ),
  )

  // A declined entry is never claimed: no per-entry record, no whole-file one.
  expect(ownedEntryLockRecord(lock, 'cursor')).toBeUndefined()
  expect(mcpLockEntries(lock)).toEqual([])

  const listResult = runAgentplan(workspaceRoot, ['list', '--json'])

  expect(listResult.status).toBe(0)
  const listOutput = JSON.parse(listResult.stdout)

  expect(listOutput.managedEntries).not.toContainEqual(
    expect.objectContaining({ file: '.cursor/mcp.json' }),
  )

  const doctorResult = runAgentplan(workspaceRoot, ['doctor'])

  expect(doctorResult.status).toBe(0)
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
 * given root `harnesses` gate. Keeps instruction/MCP/skill surfaces empty so a
 * custom-agent run is exercised in isolation.
 */
function writeWorkspaceCustomAgentsConfig(
  workspaceRoot: string,
  harnesses: Record<string, 'enabled' | 'disabled'>,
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
        harnesses,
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

  // claude-code enabled via explicit gate so the agent has a real target.
  writeWorkspaceCustomAgentsConfig(workspaceRoot, { 'claude-code': 'enabled' })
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

  writeWorkspaceCustomAgentsConfig(workspaceRoot, { 'claude-code': 'enabled' })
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

  writeWorkspaceCustomAgentsConfig(workspaceRoot, { 'claude-code': 'enabled' })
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

test('LIVE: a readonly agent materializes safely for Claude and Cursor', () => {
  const workspaceRoot = makeTempWorkspace()

  // Claude and Cursor each have an enforced read-only representation, so the
  // shared agent definition must materialize for both without a reader conflict.
  setFakeHomeMarkers(workspaceRoot, ['.config/opencode', '.cursor'])
  writeWorkspaceCustomAgentsConfig(workspaceRoot, {
    'claude-code': 'enabled',
    cursor: 'enabled',
  })
  writeCustomAgent(
    workspaceRoot,
    'scout',
    'name: scout\ndescription: recon\nreadonly: true',
  )

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  const claudeFile = realPath.join(workspaceRoot, '.claude/agents/scout.md')

  expect(realFs.existsSync(claudeFile)).toBe(true)
  expect(realFs.readFileSync(claudeFile, 'utf8')).toContain(
    'tools: Read, Grep, Glob',
  )
  // cursor documents readonly, so its own file carries the restriction.
  const cursorFile = realPath.join(workspaceRoot, '.cursor/agents/scout.md')

  expect(realFs.existsSync(cursorFile)).toBe(true)
  expect(realFs.readFileSync(cursorFile, 'utf8')).toContain('readonly: true')
})

test('LIVE: a clean agent generates per-harness files and the second run is a no-op', () => {
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceCustomAgentsConfig(workspaceRoot, {
    'claude-code': 'enabled',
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
 * claude-code is the one harness owning all four surface kinds, so a single gate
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
        harnesses: { opencode: 'disabled', 'claude-code': 'enabled' },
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

  expect(doctorResult.status, doctorResult.stderr).toBe(0)
  expect(
    runAgentplan(workspaceRoot, ['skills', 'list', '--text']).stdout,
  ).toContain('Skills status: synced')
})

test('LIVE: a secret in a custom agent never leaks into lock, list, or doctor', () => {
  // Secret-safety extended to the customAgents surface: custom agents carry no
  // secrets by design, but a future field could, so the invariant must hold that
  // a secret-like frontmatter value never surfaces in the lock ledger or the
  // list/doctor projections (which carry only ownership proof and drift state).
  const secret = 'agentplan-custom-agent-frontmatter-secret'
  const workspaceRoot = makeTempWorkspace()

  writeWorkspaceCustomAgentsConfig(workspaceRoot, { 'claude-code': 'enabled' })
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

test('a first generate without a config writes only the starter config and its schema', () => {
  const workspaceRoot = makeBareWorkspace()
  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain(
    'Created agentplan.jsonc and its schema. Nothing else was generated.',
  )
  expect(realFs.readdirSync(workspaceRoot).sort()).toEqual(
    expect.arrayContaining(['agentplan.jsonc', 'agentplan.schema.json']),
  )

  for (const output of [
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
    '.junie',
    '.agents',
    'agentplan.lock.json',
  ]) {
    expect(realFs.existsSync(realPath.join(workspaceRoot, output))).toBe(false)
  }

  // The second run generates from the config the person now owns.
  const second = runGenerate(workspaceRoot, ['--text'])

  expect(second.status).toBe(0)
  expect(second.stdout).not.toContain('Created agentplan.jsonc')
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'agentplan.lock.json')),
  ).toBe(true)
})

test('a first generate next to a hand-written AGENTS.md leaves every agent file untouched', () => {
  const workspaceRoot = makeBareWorkspace()
  const teamRules = '# Team rules\n\nAlways run tests.\n'

  realFs.writeFileSync(realPath.join(workspaceRoot, 'AGENTS.md'), teamRules)

  const result = runGenerate(workspaceRoot, ['--text'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain('rename it (for example to rules.md)')
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, 'AGENTS.md'), 'utf8'),
  ).toBe(teamRules)

  for (const bridge of ['CLAUDE.md', 'GEMINI.md', '.junie/guidelines.md']) {
    expect(realFs.existsSync(realPath.join(workspaceRoot, bridge))).toBe(false)
  }
})

test('a first generate with --json reports the starter files it wrote, or on a dry run would write', () => {
  const workspaceRoot = makeBareWorkspace()
  const files = [
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    realPath.join(workspaceRoot, 'agentplan.schema.json'),
  ]

  const preview = runGenerate(workspaceRoot, ['--dry-run', '--json'])

  expect(JSON.parse(preview.stdout)).toEqual({
    configPath: files[0],
    starter: true,
    dryRun: true,
    files,
  })
  expect(realFs.existsSync(files[0])).toBe(false)

  const written = runGenerate(workspaceRoot, ['--json'])

  expect(JSON.parse(written.stdout)).toEqual({
    configPath: files[0],
    starter: true,
    dryRun: false,
    files,
  })
  expect(realFs.existsSync(files[1])).toBe(true)
})

test('a first generate for a config in another folder tells you to rerun with its path', () => {
  const workspaceRoot = makeBareWorkspace()
  const result = childProcess.spawnSync(
    process.execPath,
    [cliPath, 'generate', '--config', 'my plans/agentplan.jsonc', '--text'],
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

  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(
    "then run agentplan generate --config 'my plans/agentplan.jsonc' again",
  )
})

test('a first generate for a config in a parent folder names it, since discovery would pick a nearer one', () => {
  const workspaceRoot = makeBareWorkspace()
  const child = realPath.join(workspaceRoot, 'child')

  realFs.mkdirSync(child)
  realFs.writeFileSync(realPath.join(child, 'agentplan.jsonc'), '{}\n')

  const result = childProcess.spawnSync(
    process.execPath,
    [cliPath, 'generate', '--config', '../agentplan.jsonc', '--text'],
    {
      cwd: child,
      encoding: 'utf8',
      env: {
        ...process.env,
        NO_COLOR: '1',
        HOME: fakeHomePath(workspaceRoot),
      },
    },
  )

  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(
    'then run agentplan generate --config ../agentplan.jsonc again',
  )
})

test('a first generate with a custom config name points the schema and the next command at that name', () => {
  const workspaceRoot = makeBareWorkspace()
  const result = childProcess.spawnSync(
    process.execPath,
    [cliPath, 'generate', '--config', 'personal.jsonc', '--text'],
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

  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(
    'then run agentplan generate --config personal.jsonc again',
  )
  expect(
    realFs.readFileSync(realPath.join(workspaceRoot, 'personal.jsonc'), 'utf8'),
  ).toContain('"$schema": "./personal.schema.json"')
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, 'personal.schema.json')),
  ).toBe(true)
})

test('a first generate for a config named with a leading dash prints a next command that works', () => {
  const workspaceRoot = makeBareWorkspace()
  const run = (args: string[]) =>
    childProcess.spawnSync(process.execPath, [cliPath, ...args, '--text'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        NO_COLOR: '1',
        HOME: fakeHomePath(workspaceRoot),
      },
    })

  const starter = run(['generate', '--config=-team.jsonc'])

  expect(starter.status, starter.stderr).toBe(0)
  expect(starter.stdout).toContain(
    'then run agentplan generate --config ./-team.jsonc again',
  )

  const next = run(['generate', '--config', './-team.jsonc', '--dry-run'])

  expect(next.status, next.stderr).toBe(0)
})

test('a dry run without a config says it would create one and writes nothing', () => {
  const workspaceRoot = makeBareWorkspace()
  const result = runGenerate(workspaceRoot, ['--dry-run', '--text'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain(
    'Would create agentplan.jsonc and its schema. No files were written.',
  )
  expect(realFs.readdirSync(workspaceRoot)).not.toContain('agentplan.jsonc')
  expect(realFs.readdirSync(workspaceRoot)).not.toContain(
    'agentplan.schema.json',
  )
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
    'ownedEntries',
    'schemaVersion',
    'sources',
    'verdict',
  ])
  expect(report.schemaVersion).toBe(2)
  expect(Array.isArray(report.sources)).toBe(true)
  expect(Array.isArray(report.artifacts)).toBe(true)
  expect(Array.isArray(report.diagnostics)).toBe(true)
  // opencode is the marker harness: the live inventory reports it detected.
  expect(
    report.harnesses.find((entry: { id: string }) => entry.id === 'opencode'),
  ).toMatchObject({ detected: true, enabled: true, reason: 'detected' })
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

test('doctor --json reports a 1.x config with an unknown key as one finding instead of crashing', () => {
  const workspaceRoot = makeTempWorkspace()

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify({ sources: { instructions: [] }, namespaces: {} })}\n`,
  )

  const result = runAgentplan(workspaceRoot, ['doctor', '--json'])

  expect(result.status).toBe(1)
  expect(result.stderr).toBe('')

  const report = JSON.parse(result.stdout)
  const unknownKeys = report.diagnostics.filter(
    (diagnostic: { code: string }) => diagnostic.code === 'config-unknown-key',
  )

  expect(unknownKeys).toHaveLength(1)
  expect(report.verdict.ok).toBe(false)
})

test('doctor --json reports malformed config JSON as one finding instead of crashing', () => {
  const workspaceRoot = makeTempWorkspace()

  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    '{"sources": ',
  )

  const result = runAgentplan(workspaceRoot, ['doctor', '--json'])

  expect(result.status).toBe(1)
  expect(result.stderr).toBe('')
  expect(
    JSON.parse(result.stdout).diagnostics.map(
      (diagnostic: { code: string }) => diagnostic.code,
    ),
  ).toContain('config-malformed-jsonc')
})

test('doctor --json still emits one JSON object when the config went invalid after a valid lock', () => {
  const workspaceRoot = makeTempWorkspace()

  // A valid generate first, so a lock exists on disk and records the Claude
  // Code bridge.
  writeWorkspaceMcpConfig(workspaceRoot, {
    harnesses: { 'claude-code': 'enabled' },
    docs: { command: 'node', args: ['docs-server.js'] },
  })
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
    'ownedEntries',
    'reportError',
    'schemaVersion',
    'sources',
    'verdict',
  ])
  // The full dry-run could not run, so the failure is surfaced as structured
  // data instead of an exception with empty stdout.
  expect(typeof report.reportError).toBe('string')
  expect(report.reportError).toContain('invalid MCP config')
  // Facts derivable from the parsed lock still populate the report: every
  // harness, with the bridges the `artifacts` ledger records as written. The
  // gate verdict needs the config, so it is absent.
  expect(report.schemaVersion).toBe(2)
  expect(Array.isArray(report.sources)).toBe(true)
  expect(report.harnesses).toHaveLength(HARNESS_IDS.length)
  expect(
    report.harnesses.find(
      (entry: { id: string }) => entry.id === 'claude-code',
    ),
  ).toEqual({
    id: 'claude-code',
    label: 'Claude Code',
    detected: false,
    bridge: 'written',
    homeInstructions: null,
  })
  expect(
    report.harnesses.find((entry: { id: string }) => entry.id === 'gemini'),
  ).toMatchObject({ bridge: 'not-written' })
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
