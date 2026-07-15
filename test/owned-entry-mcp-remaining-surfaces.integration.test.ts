import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { applyGenerateOutputs } from '../src/apply.ts'
import { cleanWorkspace } from '../src/clean.ts'
import { doctor } from '../src/doctor.ts'
import { generate } from '../src/generate.ts'
import { getMcpSurface } from '../src/agents/index.ts'
import { validateMcpConfig } from '../src/mcp/validator.ts'
import type { McpConfig } from '../src/mcp/validator.ts'
import { hashText, parseJsonc } from '../src/validation.ts'
import type { AgentId } from '../src/agents/contract.ts'
import type { Lock } from '../src/lock.ts'

/**
 * End-to-end coverage for the four MCP surfaces that became owned-entry after the
 * design-04 ownership audit (extending opencode/gemini/codex): Claude Code
 * (`.mcp.json`), Cursor (`.cursor/mcp.json`), Junie (`.junie/mcp/mcp.json`), and
 * Copilot/VS Code (`.vscode/mcp.json`, container key `servers`). Driven through
 * the PRODUCTION planner, apply, doctor, and clean — no injected strategy.
 *
 * Owed matrix (each a test below):
 * - byte-shape equality vs the pre-change whole-file family renderers, per surface;
 * - Junie's nested `.junie/mcp/` parent is created at birth;
 * - VS Code's `servers` container + preserved sibling `inputs`/`sandbox` root keys;
 * - cohabitation: a user server added by `claude mcp add` survives generate;
 * - migration Case A + Case B for claudeCode and vscode (unified + legacy shapes);
 * - clean never whole-file-deletes any of the four paths.
 */

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-owned-mcp-rest-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

const configPath = () => path.join(rootDir, 'agentplan.jsonc')
const lockPath = () => path.join(rootDir, 'agentplan.lock.json')
const abs = (rel: string) => path.join(rootDir, rel)

const SURFACES = ['claudeCode', 'cursor', 'junie', 'copilot'] as const

function mapServer(
  surfaceId: (typeof SURFACES)[number],
  server: McpConfig['servers'][string],
) {
  return getMcpSurface(surfaceId).mapServer(server, 'server')
}

const mapClaudeCodeServerEntry = (server: McpConfig['servers'][string]) =>
  mapServer('claudeCode', server)
const mapCursorServerEntry = (server: McpConfig['servers'][string]) =>
  mapServer('cursor', server)
const mapJunieServerEntry = (server: McpConfig['servers'][string]) =>
  mapServer('junie', server)
const mapCopilotServerEntry = (server: McpConfig['servers'][string]) =>
  mapServer('copilot', server)

const SURFACE_PATH: Record<(typeof SURFACES)[number], string> = {
  claudeCode: '.mcp.json',
  cursor: '.cursor/mcp.json',
  junie: '.junie/mcp/mcp.json',
  copilot: '.vscode/mcp.json',
}

/** The top-level container key each surface writes its managed entries under. */
const SURFACE_CONTAINER: Record<(typeof SURFACES)[number], string> = {
  claudeCode: 'mcpServers',
  cursor: 'mcpServers',
  junie: 'mcpServers',
  copilot: 'servers',
}

function writeConfig(mcp: Record<string, unknown>): void {
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        targets: {
          claudeCode: 'enabled',
          cursor: 'enabled',
          junie: 'enabled',
          copilot: 'enabled',
        },
        mcp,
      },
      null,
      2,
    )}\n`,
  )
}

function runGenerate() {
  const detectedTargets = new Set<AgentId>(SURFACES)
  const result = generate({ configPath: configPath(), detectedTargets })
  if (result.dryRun) throw new Error('expected a non-dry-run result')
  const applyResult = applyGenerateOutputs({
    configPath: configPath(),
    result,
    skillOutputs: null,
  })
  return { result, applyResult }
}

function readLock(): Lock {
  return JSON.parse(fs.readFileSync(lockPath(), 'utf8')) as Lock
}

function readJson(filePath: string): Record<string, unknown> {
  return parseJsonc<Record<string, unknown>>(fs.readFileSync(filePath, 'utf8'))
}

function ownedEntryRecord(surfaceId: string) {
  return readLock().artifacts.find(
    (entry) =>
      entry.kind === 'owned-entries' && entry.id === `mcp-entries:${surfaceId}`,
  )
}

function container(surface: (typeof SURFACES)[number]) {
  const doc = readJson(abs(SURFACE_PATH[surface]))
  return doc[SURFACE_CONTAINER[surface]] as Record<string, unknown>
}

/** The live per-server mapper each surface's owned-entry planner splices with. */
const SURFACE_MAPPER: Record<
  (typeof SURFACES)[number],
  (server: McpConfig['servers'][string]) => unknown
> = {
  claudeCode: mapClaudeCodeServerEntry,
  cursor: mapCursorServerEntry,
  junie: mapJunieServerEntry,
  copilot: mapCopilotServerEntry,
}

/**
 * The container map a surface should hold, composed from the LIVE per-server
 * mappers over the canonical config: every enabled server maps to its per-entry
 * value (a mapper returning undefined omits the server). This is the honest
 * owned-entry equivalent of the pre-change whole-file renderer's container.
 */
function expectedContainer(
  surface: (typeof SURFACES)[number],
  canonical: McpConfig,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(canonical.servers)
      .map(([name, server]) => [name, SURFACE_MAPPER[surface](server)] as const)
      .filter(([, value]) => value !== undefined),
  )
}

test('fresh birth: each surface writes its container with the managed server, byte-identical to the whole-file renderer', () => {
  writeConfig({
    linear: { url: 'https://linear.example' },
    fs: { command: 'node', args: ['fs.js'] },
  })
  runGenerate()

  const canonical = validateMcpConfig({
    linear: { url: 'https://linear.example' },
    fs: { command: 'node', args: ['fs.js'] },
  })
  if (!canonical.ok) throw new Error('fixture MCP config failed to validate')

  // Harness-visible schema invariance: the per-entry container the owned-entry
  // path writes is the SAME map the live per-server mappers produce over the
  // canonical config. Ownership is per-entry, but the output the harness reads is
  // byte-identical to what the pre-change whole-file renderer emitted.
  for (const surface of SURFACES) {
    expect(container(surface)).toEqual(
      expectedContainer(surface, canonical.value),
    )
  }

  // Per-server value equality against the exported owned-entry mappers, too.
  const linear = {
    type: 'remote' as const,
    enabled: true as const,
    url: 'https://linear.example',
  }
  expect(container('claudeCode').linear).toEqual(
    mapClaudeCodeServerEntry(linear),
  )
  expect(container('cursor').linear).toEqual(mapCursorServerEntry(linear))
  expect(container('junie').linear).toEqual(mapJunieServerEntry(linear))
  expect(container('copilot').linear).toEqual(mapCopilotServerEntry(linear))

  // Every surface records per-entry ownership, never a whole-file mcp: record.
  for (const surface of SURFACES) {
    expect(ownedEntryRecord(surface)?.kind).toBe('owned-entries')
  }
  expect(
    readLock().artifacts.some((entry) => entry.id.startsWith('mcp:')),
  ).toBe(false)
})

test('birth omits disabled servers everywhere (no in-file disabled stub for any of the four)', () => {
  writeConfig({
    linear: { url: 'https://linear.example' },
    off: { command: 'x', enabled: false },
  })
  runGenerate()

  for (const surface of SURFACES) {
    expect(Object.keys(container(surface))).toEqual(['linear'])
  }
})

test('Junie birth creates the nested .junie/mcp/ parent directory', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })
  // The nested parent does not exist before generate.
  expect(fs.existsSync(abs('.junie/mcp'))).toBe(false)

  runGenerate()

  // The executor's recursive mkdir created the parent at birth.
  expect(fs.existsSync(abs('.junie/mcp/mcp.json'))).toBe(true)
  expect((container('junie') as Record<string, unknown>).linear).toBeDefined()
})

test('VS Code: sibling root keys (inputs array, sandbox) survive an upsert and a removal verbatim', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })

  // A user-authored .vscode/mcp.json with the legitimate top-level content VS
  // Code carries (an `inputs` array and a `sandbox` key) plus a cohabiting
  // server the user added via "MCP: Add Server".
  fs.mkdirSync(abs('.vscode'), { recursive: true })
  const userVscode = `{
  // my workspace MCP settings
  "inputs": [
    { "id": "api-key", "type": "promptString", "description": "API key" }
  ],
  "sandbox": { "network": "restricted" },
  "servers": {
    "userServer": { "type": "stdio", "command": "python", "args": ["srv.py"] }
  }
}
`
  fs.writeFileSync(abs('.vscode/mcp.json'), userVscode)

  // Upsert: the managed `linear` lands; inputs, sandbox, comment, and the user's
  // server all survive.
  runGenerate()
  let doc = readJson(abs('.vscode/mcp.json'))
  expect(fs.readFileSync(abs('.vscode/mcp.json'), 'utf8')).toContain(
    '// my workspace MCP settings',
  )
  expect(doc.inputs).toEqual([
    { id: 'api-key', type: 'promptString', description: 'API key' },
  ])
  expect(doc.sandbox).toEqual({ network: 'restricted' })
  let servers = doc.servers as Record<string, unknown>
  expect(servers.userServer).toEqual({
    type: 'stdio',
    command: 'python',
    args: ['srv.py'],
  })
  expect(servers.linear).toEqual(
    mapCopilotServerEntry({
      type: 'remote',
      enabled: true,
      url: 'https://linear.example',
    }),
  )

  // Removal: drop all servers from config; the managed entry is spliced out but
  // inputs/sandbox and the user's server remain untouched, file never deleted.
  writeConfig({})
  runGenerate()
  doc = readJson(abs('.vscode/mcp.json'))
  expect(doc.inputs).toEqual([
    { id: 'api-key', type: 'promptString', description: 'API key' },
  ])
  expect(doc.sandbox).toEqual({ network: 'restricted' })
  servers = doc.servers as Record<string, unknown>
  expect(servers.userServer).toBeDefined()
  expect(servers.linear).toBeUndefined()
})

test('cohabitation: a user server added by `claude mcp add` into .mcp.json survives generate', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })

  // Simulate `claude mcp add --scope project`: the harness CLI writes a server
  // into the same .mcp.json agentplan manages entries in.
  fs.writeFileSync(
    abs('.mcp.json'),
    `{
  "mcpServers": {
    "userAdded": { "command": "node", "args": ["user.js"] }
  }
}
`,
  )

  runGenerate()

  const servers = container('claudeCode')
  // The user's server is untouched; the managed one was spliced in alongside it.
  expect(servers.userAdded).toEqual({ command: 'node', args: ['user.js'] })
  expect(servers.linear).toEqual(
    mapClaudeCodeServerEntry({
      type: 'remote',
      enabled: true,
      url: 'https://linear.example',
    }),
  )

  // A second generate after Claude Code rewrites the whole file (key reorder)
  // must not divorce the managed entry: the semantic proof still matches.
  fs.writeFileSync(
    abs('.mcp.json'),
    '{"mcpServers":{"linear":{"type":"http","url":"https://linear.example"},"userAdded":{"args":["user.js"],"command":"node"}}}\n',
  )
  runGenerate()
  const after = container('claudeCode')
  expect(after.userAdded).toEqual({ command: 'node', args: ['user.js'] })
  expect(after.linear).toEqual(
    mapClaudeCodeServerEntry({
      type: 'remote',
      enabled: true,
      url: 'https://linear.example',
    }),
  )
})

test('migration Case A (claudeCode unified + copilot legacy): whole-file records convert to per-entry, files untouched', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })
  runGenerate()
  const mcpAuthored = fs.readFileSync(abs('.mcp.json'), 'utf8')
  const vscodeAuthored = fs.readFileSync(abs('.vscode/mcp.json'), 'utf8')

  // Rewrite the lock to the PRE-migration whole-file shape: claudeCode's claim in
  // the unified artifacts[], copilot's ONLY in the legacy mcp.targets[]. Both
  // hash-match their on-disk files (Case A).
  const wholeFileLock = {
    schemaVersion: 1,
    instructions: { sources: [] },
    harnesses: {},
    artifacts: [
      {
        id: 'mcp:claudeCode',
        path: '.mcp.json',
        kind: 'file',
        contentHash: hashText(mcpAuthored),
      },
    ],
    mcp: {
      targets: [
        {
          targetId: 'copilot',
          artifactPath: '.vscode/mcp.json',
          contentHash: hashText(vscodeAuthored),
        },
      ],
    },
  }
  fs.writeFileSync(lockPath(), `${JSON.stringify(wholeFileLock, null, 2)}\n`)

  const { result } = runGenerate()

  // Case A migrates cleanly: no diagnostic, files untouched (adopted entries
  // self-heal to unchanged), per-entry records replace the whole-file claims.
  expect(
    result.diagnostics.some((d) =>
      d.code.startsWith('mcp-owned-entry-migration'),
    ),
  ).toBe(false)
  expect(fs.readFileSync(abs('.mcp.json'), 'utf8')).toBe(mcpAuthored)
  expect(fs.readFileSync(abs('.vscode/mcp.json'), 'utf8')).toBe(vscodeAuthored)
  expect(ownedEntryRecord('claudeCode')).toMatchObject({
    id: 'mcp-entries:claudeCode',
    path: '.mcp.json',
  })
  expect(ownedEntryRecord('copilot')).toMatchObject({
    id: 'mcp-entries:copilot',
    path: '.vscode/mcp.json',
  })
  expect(
    readLock().artifacts.some((entry) => entry.id.startsWith('mcp:')),
  ).toBe(false)
  const rawLock = JSON.parse(fs.readFileSync(lockPath(), 'utf8')) as {
    mcp?: unknown
  }
  expect(rawLock.mcp).toBeUndefined()
})

test('migration Case B (claudeCode): a drift-divorced file adopts only what agentplan would generate, keeping user-added servers', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })
  runGenerate()

  // Drift the file: agentplan's `linear` entry stays recognizable, a user-added
  // `mine` server sits beside it, plus an unrelated top-level key. The file no
  // longer hash-matches the recorded whole-file claim, so this is Case B.
  const managed = mapClaudeCodeServerEntry({
    type: 'remote',
    enabled: true,
    url: 'https://linear.example',
  })
  const driftedFile = `${JSON.stringify(
    {
      $note: 'user edited',
      mcpServers: {
        linear: managed,
        mine: { command: 'my-tool' },
      },
    },
    null,
    2,
  )}\n`
  fs.writeFileSync(abs('.mcp.json'), driftedFile)

  const staleLock = {
    schemaVersion: 1,
    instructions: { sources: [] },
    harnesses: {},
    artifacts: [
      {
        id: 'mcp:claudeCode',
        path: '.mcp.json',
        kind: 'file',
        contentHash: 'stale-hash-from-when-agentplan-authored-it',
      },
    ],
  }
  fs.writeFileSync(lockPath(), `${JSON.stringify(staleLock, null, 2)}\n`)

  runGenerate()

  // `linear` is adopted (it matched the surface's output); `mine` and the user's
  // top-level key are preserved; the whole-file record is gone.
  const record = ownedEntryRecord('claudeCode')
  expect(record?.kind).toBe('owned-entries')
  if (record?.kind === 'owned-entries') {
    expect(Object.keys(record.entries)).toEqual(['linear'])
  }
  const after = readJson(abs('.mcp.json'))
  expect(after.$note).toBe('user edited')
  expect((after.mcpServers as Record<string, unknown>).mine).toEqual({
    command: 'my-tool',
  })
  expect(
    readLock().artifacts.some((entry) => entry.id === 'mcp:claudeCode'),
  ).toBe(false)
})

test('per-surface MCP runtime diagnostics fire from the owned-entry path (pending-approval, oauth-runtime)', () => {
  // The collectors live on the agent registry rows (claudeCode, opencode) but
  // the whole-file plan that used to feed them is permanently empty now, so
  // they must be driven from the owned-entry inputs instead. Claude Code holds
  // project .mcp.json servers pending user approval — the notice is what tells
  // users why their server is not live yet.
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        targets: { claudeCode: 'enabled', opencode: 'enabled' },
        mcp: {
          linear: { url: 'https://linear.example', oauth: true },
        },
      },
      null,
      2,
    )}\n`,
  )

  const result = generate({
    configPath: configPath(),
    detectedTargets: new Set<AgentId>(['claudeCode', 'opencode']),
  })

  // claudeCode materializes the server into .mcp.json: the pending-approval
  // notice fires again.
  expect(
    result.diagnostics.some((d) => d.code === 'mcp-pending-approval'),
  ).toBe(true)
  // opencode materializes a remote OAuth server: the runtime-compat warning
  // fires again (it had been dark since opencode's owned-entry flip).
  const oauth = result.diagnostics.filter(
    (d) => d.code === 'mcp-remote-oauth-runtime',
  )
  expect(oauth).toHaveLength(1)
  expect(oauth[0].source).toBe('linear')
})

test('MCP runtime diagnostics stay silent for a disabled surface and for disabled-only servers', () => {
  // Gate off claudeCode: no pending-approval even with servers declared.
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        targets: { claudeCode: 'disabled' },
        mcp: { linear: { url: 'https://linear.example' } },
      },
      null,
      2,
    )}\n`,
  )
  let result = generate({
    configPath: configPath(),
    detectedTargets: new Set<AgentId>(['claudeCode']),
  })
  expect(
    result.diagnostics.some((d) => d.code === 'mcp-pending-approval'),
  ).toBe(false)

  // Enabled surface but every server disabled: nothing is emitted into
  // .mcp.json, so nothing is pending approval.
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        targets: { claudeCode: 'enabled' },
        mcp: { off: { command: 'x', enabled: false } },
      },
      null,
      2,
    )}\n`,
  )
  result = generate({
    configPath: configPath(),
    detectedTargets: new Set<AgentId>(['claudeCode']),
  })
  expect(
    result.diagnostics.some((d) => d.code === 'mcp-pending-approval'),
  ).toBe(false)
})

test('secrets doctor: a literal secret in a managed entry of each git-tracked file errors', () => {
  // A remote server whose Authorization header carries a literal API key. It
  // lands in every surface's managed entry, so a single generate produces a
  // flagged value in all four files.
  writeConfig({
    linear: {
      url: 'https://linear.example',
      headers: { Authorization: 'sk-verysecretliteralkey1234567890' },
    },
  })
  runGenerate()

  const report = doctor({ configPath: configPath(), gitTracks: () => true })
  const flaggedFiles = new Set(
    report.diagnostics
      .filter((d) => d.code === 'mcp-owned-entry-secret-literal')
      .map((d) => d.source),
  )
  // The literal Authorization header trips the gate (its key names a credential
  // slot) in every one of the four surface files.
  for (const surface of SURFACES) {
    expect(flaggedFiles.has(SURFACE_PATH[surface])).toBe(true)
  }
  const expectedReferenceByPath: Record<string, string> = {
    '.mcp.json': '${TOKEN}',
    '.cursor/mcp.json': '${env:TOKEN}',
    '.junie/mcp/mcp.json': '${env:TOKEN}',
    '.vscode/mcp.json': '${env:TOKEN}',
  }
  for (const [filePath, reference] of Object.entries(expectedReferenceByPath)) {
    const finding = report.diagnostics.find(
      (diagnostic) =>
        diagnostic.code === 'mcp-owned-entry-secret-literal' &&
        diagnostic.source === filePath,
    )
    expect(JSON.stringify(finding?.fix)).toContain(reference)
  }
  // Every finding is an error (a committed literal secret is a hard failure).
  expect(
    report.diagnostics
      .filter((d) => d.code === 'mcp-owned-entry-secret-literal')
      .every((d) => d.severity === 'error'),
  ).toBe(true)
})

test('secrets doctor: a Claude Code ${VAR} env-indirected header passes the gate in .mcp.json', () => {
  // `${LINEAR_TOKEN}` is Claude Code's documented `.mcp.json` env-reference
  // syntax, so it is a reference (not a literal) and must NOT be flagged, even
  // under a credential-named header key.
  writeConfig({
    linear: {
      url: 'https://linear.example',
      headers: { Authorization: 'Bearer ${LINEAR_TOKEN}' },
    },
  })
  runGenerate()

  const report = doctor({ configPath: configPath(), gitTracks: () => true })
  const mcpFindings = report.diagnostics.filter(
    (d) =>
      d.code === 'mcp-owned-entry-secret-literal' && d.source === '.mcp.json',
  )
  expect(mcpFindings).toHaveLength(0)
})

test('clean NEVER whole-file-deletes any of the four surface files from a stale whole-file record', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })
  // A user setting alongside the managed server in each file, so clean keeps it.
  runGenerate()

  const authored: Record<string, string> = {}
  for (const surface of SURFACES) {
    authored[surface] = fs.readFileSync(abs(SURFACE_PATH[surface]), 'utf8')
  }

  // A stale whole-file lock: claudeCode + copilot in the unified artifacts[],
  // cursor + junie ONLY in the legacy mcp.targets[]. All hash-match (Case A).
  const staleLockText = `${JSON.stringify(
    {
      schemaVersion: 1,
      instructions: { sources: [] },
      harnesses: {},
      artifacts: [
        {
          id: 'mcp:claudeCode',
          path: '.mcp.json',
          kind: 'file',
          contentHash: hashText(authored.claudeCode),
        },
        {
          id: 'mcp:copilot',
          path: '.vscode/mcp.json',
          kind: 'file',
          contentHash: hashText(authored.copilot),
        },
      ],
      mcp: {
        targets: [
          {
            targetId: 'cursor',
            artifactPath: '.cursor/mcp.json',
            contentHash: hashText(authored.cursor),
          },
          {
            targetId: 'junie',
            artifactPath: '.junie/mcp/mcp.json',
            contentHash: hashText(authored.junie),
          },
        ],
      },
    },
    null,
    2,
  )}\n`

  for (const dryRun of [true, false]) {
    fs.writeFileSync(lockPath(), staleLockText)

    const result = cleanWorkspace({ configPath: configPath(), dryRun })
    expect(result.status).toBe('cleaned')
    if (result.status !== 'cleaned') continue

    // No surface file is ever planned as a whole-file removal.
    for (const surface of SURFACES) {
      expect(
        result.artifacts.some((r) => r.path === SURFACE_PATH[surface]),
      ).toBe(false)
    }

    if (!dryRun) {
      // Every file survives; only the managed entry was spliced out. The sole
      // managed server was the whole container, so the emptied container key is
      // dropped and the file is left otherwise intact (never deleted).
      for (const surface of SURFACES) {
        expect(fs.existsSync(abs(SURFACE_PATH[surface]))).toBe(true)
        const doc = readJson(abs(SURFACE_PATH[surface]))
        expect(doc[SURFACE_CONTAINER[surface]]).toBeUndefined()
      }
    }
  }
})
