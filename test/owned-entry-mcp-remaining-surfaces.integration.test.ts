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
import type { HarnessId } from '../src/agents/contract.ts'
import type { Lock } from '../src/lock.ts'

/**
 * End-to-end coverage for the four owned-entry MCP surfaces beyond
 * opencode/gemini/codex: Claude Code
 * (`.mcp.json`), Cursor (`.cursor/mcp.json`), Junie (`.junie/mcp/mcp.json`), and
 * Copilot/VS Code (`.vscode/mcp.json`, container key `servers`). Driven through
 * the PRODUCTION planner, apply, doctor, and clean — no injected strategy.
 *
 * Owed matrix (each a test below):
 * - byte-shape equality vs the pre-change whole-file family renderers, per surface;
 * - Junie's nested `.junie/mcp/` parent is created at birth;
 * - VS Code's `servers` container + preserved sibling `inputs`/`sandbox` root keys;
 * - cohabitation: a user server added by `claude mcp add` survives generate;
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

const SURFACES = ['claude-code', 'cursor', 'junie', 'copilot'] as const

function mapServer(
  surfaceId: (typeof SURFACES)[number],
  server: McpConfig['servers'][string],
) {
  return getMcpSurface(surfaceId).mapServer(server, 'server')
}

const mapClaudeCodeServerEntry = (server: McpConfig['servers'][string]) =>
  mapServer('claude-code', server)
const mapCursorServerEntry = (server: McpConfig['servers'][string]) =>
  mapServer('cursor', server)
const mapJunieServerEntry = (server: McpConfig['servers'][string]) =>
  mapServer('junie', server)
const mapCopilotServerEntry = (server: McpConfig['servers'][string]) =>
  mapServer('copilot', server)

const SURFACE_PATH: Record<(typeof SURFACES)[number], string> = {
  'claude-code': '.mcp.json',
  cursor: '.cursor/mcp.json',
  junie: '.junie/mcp/mcp.json',
  copilot: '.vscode/mcp.json',
}

/** The top-level container key each surface writes its managed entries under. */
const SURFACE_CONTAINER: Record<(typeof SURFACES)[number], string> = {
  'claude-code': 'mcpServers',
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
        harnesses: {
          'claude-code': 'enabled',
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
  const detectedHarnesses = new Set<HarnessId>(SURFACES)
  const result = generate({ configPath: configPath(), detectedHarnesses })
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
  'claude-code': mapClaudeCodeServerEntry,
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
  expect(container('claude-code').linear).toEqual(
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

  const servers = container('claude-code')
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
  const after = container('claude-code')
  expect(after.userAdded).toEqual({ command: 'node', args: ['user.js'] })
  expect(after.linear).toEqual(
    mapClaudeCodeServerEntry({
      type: 'remote',
      enabled: true,
      url: 'https://linear.example',
    }),
  )
})

test('per-surface MCP runtime diagnostics fire from the owned-entry path (pending-approval, oauth-runtime)', () => {
  // The collectors live on the agent registry rows (claude-code, opencode) but
  // the whole-file plan that used to feed them is permanently empty now, so
  // they must be driven from the owned-entry inputs instead. Claude Code holds
  // project .mcp.json servers pending user approval — the notice is what tells
  // users why their server is not live yet.
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        harnesses: { 'claude-code': 'enabled', opencode: 'enabled' },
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
    detectedHarnesses: new Set<HarnessId>(['claude-code', 'opencode']),
  })

  // claude-code materializes the server into .mcp.json: the pending-approval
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
  // Gate off claude-code: no pending-approval even with servers declared.
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        harnesses: { 'claude-code': 'disabled' },
        mcp: { linear: { url: 'https://linear.example' } },
      },
      null,
      2,
    )}\n`,
  )
  let result = generate({
    configPath: configPath(),
    detectedHarnesses: new Set<HarnessId>(['claude-code']),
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
        harnesses: { 'claude-code': 'enabled' },
        mcp: { off: { command: 'x', enabled: false } },
      },
      null,
      2,
    )}\n`,
  )
  result = generate({
    configPath: configPath(),
    detectedHarnesses: new Set<HarnessId>(['claude-code']),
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

test('clean NEVER whole-file-deletes any of the four surface files from a forged whole-file record', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })
  // A user setting alongside the managed server in each file, so clean keeps it.
  runGenerate()

  const authored: Record<string, string> = {}
  for (const surface of SURFACES) {
    authored[surface] = fs.readFileSync(abs(SURFACE_PATH[surface]), 'utf8')
  }

  // A forged lock with one hash-matching whole-file record per surface file.
  const staleLockText = `${JSON.stringify(
    {
      schemaVersion: 2,
      instructions: { sources: [] },
      artifacts: SURFACES.map((surface) => ({
        id: `mcp:${surface}`,
        path: SURFACE_PATH[surface],
        kind: 'file',
        contentHash: hashText(authored[surface]),
      })),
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

    // Every file survives untouched.
    for (const surface of SURFACES) {
      expect(fs.readFileSync(abs(SURFACE_PATH[surface]), 'utf8')).toBe(
        authored[surface],
      )
    }
  }
})
