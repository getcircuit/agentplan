import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { applyGenerateOutputs } from '../src/apply.ts'
import { hashCanonicalValue } from '../src/artifacts/canonical-value.ts'
import { cleanWorkspace } from '../src/clean.ts'
import { doctor } from '../src/doctor.ts'
import {
  buildGenerateReport,
  formatGenerateReportText,
} from '../src/cli/format/generate-report.ts'
import { generate } from '../src/generate.ts'
import { generateWorkspace } from '../src/generate-workspace.ts'
import { list } from '../src/list.ts'
import { getMcpSurface } from '../src/agents/index.ts'
import { mapMcpToMcpServersConfig } from '../src/agents/mcp-servers.ts'
import { validateMcpConfig } from '../src/mcp/validator.ts'
import type { McpConfig } from '../src/mcp/validator.ts'
import { hashText, parseJsonc } from '../src/validation.ts'
import type { HarnessId } from '../src/agents/contract.ts'
import type { Lock } from '../src/lock.ts'

/**
 * True end-to-end coverage for opencode + Gemini owned MCP entries, driven
 * through the PRODUCTION planner: a real `agentplan.jsonc`
 * declares MCP servers and enables both targets, `generate` builds the owned-entry
 * operations via `buildOwnedEntryMcpPlan`, `applyGenerateOutputs` splices real
 * files on disk, and `doctor`/`clean` run against those files through their real
 * entry points. No injected strategy or hand-built operation anywhere: this proves
 * the shipped behavior change, planner included.
 *
 * Each scenario has a test below:
 * - fresh repo birth ($schema for opencode, none for Gemini);
 * - existing user file with settings + comments kept through generate;
 * - cohabitation round-trip (user server survives; managed survives a harness
 *   whole-file rewrite);
 * - per-entry drift declines while a sibling updates;
 * - servers-to-zero removes entries + container handling, file survives;
 * - unparseable file declines the whole surface;
 * - secrets doctor rows (literal errors; env-indirected passes);
 * - crash between file write and lock write orphans the entry at the CLI level
 *   (declined on rerun: squatter protection over crash recovery).
 */

const OPENCODE_SCHEMA = 'https://opencode.ai/config.json'
const opencodeMcp = getMcpSurface('opencode')
const geminiMcp = getMcpSurface('gemini')

function mapOpencodeServerEntry(server: McpConfig['servers'][string]) {
  return opencodeMcp.mapServer(server, 'server')
}

function mapGeminiServerEntry(server: McpConfig['servers'][string]) {
  return geminiMcp.mapServer(server, 'server')
}

function mapMcpToOpencodeConfig(mcp: McpConfig) {
  return {
    mcp: Object.fromEntries(
      Object.entries(mcp.servers).map(([name, server]) => [
        name,
        opencodeMcp.mapServer(server, name),
      ]),
    ),
  }
}

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-owned-mcp-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

const configPath = () => path.join(rootDir, 'agentplan.jsonc')
const opencodePath = () => path.join(rootDir, 'opencode.json')
const geminiPath = () => path.join(rootDir, '.gemini', 'settings.json')
const lockPath = () => path.join(rootDir, 'agentplan.lock.json')

/**
 * Writes a real `agentplan.jsonc` declaring the given MCP servers and explicitly
 * enabling opencode + Gemini (explicit gate beats detection, so the test needs no
 * host markers). `mcp` is the v2 bare server map.
 */
function writeConfig(mcp: Record<string, unknown>): void {
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        harnesses: { opencode: 'enabled', gemini: 'enabled' },
        mcp,
      },
      null,
      2,
    )}\n`,
  )
}

/**
 * Runs the full generate → apply cycle against the real temp dir, exactly as the
 * CLI does. Both targets are passed as detected too, belt-and-suspenders with the
 * explicit gate, and to keep the whole-file default-enable comparison honest.
 */
function runGenerate() {
  const detectedHarnesses = new Set<HarnessId>(['opencode', 'gemini'])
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
  // These files are JSONC: a user file may carry comments the splice preserves.
  return parseJsonc<Record<string, unknown>>(fs.readFileSync(filePath, 'utf8'))
}

function ownedEntryRecord(surfaceId: string) {
  return readLock().artifacts.find(
    (entry) =>
      entry.kind === 'owned-entries' && entry.id === `mcp-entries:${surfaceId}`,
  )
}

test('fresh repo birth: opencode.json gets $schema + mcp entries; .gemini/settings.json gets only mcpServers', () => {
  writeConfig({
    linear: { url: 'https://linear.example' },
    fs: { command: 'node', args: ['fs.js'] },
  })

  runGenerate()

  // opencode.json is born user-owned with $schema (birth scaffolding) and the
  // managed servers under `mcp`, each byte-identical to the whole-file mapper.
  const opencode = readJson(opencodePath())
  expect(opencode.$schema).toBe(OPENCODE_SCHEMA)
  expect(opencode.mcp).toEqual({
    servers: {
      fs: mapOpencodeServerEntry({
        type: 'local',
        enabled: true,
        command: 'node',
        args: ['fs.js'],
      }),
      linear: mapOpencodeServerEntry({
        type: 'remote',
        enabled: true,
        url: 'https://linear.example',
      }),
    },
  })

  // Gemini's settings.json is born with mcpServers and NO $schema scaffolding.
  const gemini = readJson(geminiPath())
  expect(gemini.$schema).toBeUndefined()
  expect(gemini.mcpServers).toEqual({
    fs: mapGeminiServerEntry({
      type: 'local',
      enabled: true,
      command: 'node',
      args: ['fs.js'],
    }),
    linear: mapGeminiServerEntry({
      type: 'remote',
      enabled: true,
      url: 'https://linear.example',
    }),
  })

  // The lock claims per-entry ownership under mcp-entries: ids, never a whole-file
  // mcp: record for these two surfaces.
  const opencodeRecord = ownedEntryRecord('opencode')
  expect(opencodeRecord?.kind).toBe('owned-entries')
  expect(
    readLock().artifacts.some(
      (entry) => entry.id === 'mcp:opencode' || entry.id === 'mcp:gemini',
    ),
  ).toBe(false)

  // Harness-visible schema invariance: the per-entry container the owned-entry
  // path writes is byte-for-byte the SAME map the OLD whole-file renderers
  // produced for the same servers. The ownership model changed; the output the
  // harness reads did not. Built through the real validator so the server shapes
  // match production, then compared to the pre-increment renderers.
  const canonical = validateMcpConfig({
    linear: { url: 'https://linear.example' },
    fs: { command: 'node', args: ['fs.js'] },
  })
  if (!canonical.ok) throw new Error('fixture MCP config failed to validate')
  expect(opencode.mcp).toEqual({
    servers: mapMcpToOpencodeConfig(canonical.value).mcp,
  })
  expect(gemini.mcpServers).toEqual(
    mapMcpToMcpServersConfig(canonical.value, { remoteTransportType: 'http' })
      .mcpServers,
  )
})

test('existing user file with settings and comments keeps both through generate', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })

  // A user-authored opencode.json: comment, unrelated settings, and their own
  // cohabiting MCP server next to where the managed one will land.
  fs.writeFileSync(
    opencodePath(),
    `{
  // my personal opencode config
  "theme": "tokyonight",
  "permission": { "edit": "ask" },
  "mcp": {
    "myLocalTool": { "type": "local", "command": ["node", "tool.js"], "enabled": true }
  }
}
`,
  )

  runGenerate()

  const onDisk = fs.readFileSync(opencodePath(), 'utf8')
  // The comment survives verbatim (comments outside managed entries are kept).
  expect(onDisk).toContain('// my personal opencode config')

  const opencode = readJson(opencodePath())
  expect(opencode.theme).toBe('tokyonight')
  expect(opencode.permission).toEqual({ edit: 'ask' })
  const mcp = opencode.mcp as Record<string, unknown>
  // The user's cohabiting server is untouched; the managed one was added.
  expect(mcp.myLocalTool).toEqual({
    type: 'local',
    command: ['node', 'tool.js'],
    enabled: true,
  })
  expect((mcp.servers as Record<string, unknown>).linear).toEqual(
    mapOpencodeServerEntry({
      type: 'remote',
      enabled: true,
      url: 'https://linear.example',
    }),
  )
})

test('cohabitation round-trip: user server survives generate, managed servers survive a harness whole-file rewrite', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })

  // Gemini file the user created with `gemini mcp add` plus their own server.
  fs.mkdirSync(path.dirname(geminiPath()), { recursive: true })
  fs.writeFileSync(
    geminiPath(),
    `{
  "theme": "GitHub",
  "mcpServers": {
    "userServer": { "command": "python", "args": ["srv.py"] }
  }
}
`,
  )

  runGenerate()

  let gemini = readJson(geminiPath())
  let servers = gemini.mcpServers as Record<string, unknown>
  expect(servers.userServer).toEqual({ command: 'python', args: ['srv.py'] })
  expect(servers.linear).toEqual(
    mapGeminiServerEntry({
      type: 'remote',
      enabled: true,
      url: 'https://linear.example',
    }),
  )

  // Gemini itself rewrites the whole file: keys reordered, comments would be
  // gone, indentation changed. The managed entry's VALUE is unchanged.
  fs.writeFileSync(
    geminiPath(),
    '{"mcpServers":{"linear":{"url":"https://linear.example","type":"http"},"userServer":{"args":["srv.py"],"command":"python"}},"theme":"GitHub"}\n',
  )

  // A second generate must NOT divorce the managed entry despite the rewrite:
  // the semantic proof matches, so it stays managed and nothing is clobbered.
  runGenerate()
  gemini = readJson(geminiPath())
  servers = gemini.mcpServers as Record<string, unknown>
  expect(servers.userServer).toEqual({ command: 'python', args: ['srv.py'] })
  expect(servers.linear).toEqual(
    mapGeminiServerEntry({
      type: 'remote',
      enabled: true,
      url: 'https://linear.example',
    }),
  )

  // doctor (default production resolver) reports the managed entry intact.
  const report = doctor({ configPath: configPath() })
  expect(report.diagnostics.some((d) => d.code === 'owned-entry-drifted')).toBe(
    false,
  )
})

test('per-entry drift: doctor flags the edited entry, then generate declines it while the untouched sibling updates', () => {
  writeConfig({
    linear: { url: 'https://linear.v1' },
    notion: { url: 'https://notion.v1' },
  })
  runGenerate()

  // The user edits INSIDE the managed `linear` entry (drift), leaving `notion`
  // exactly as agentplan wrote it.
  const afterFirst = readJson(opencodePath())
  const mcp1 = (
    afterFirst.mcp as { servers: Record<string, Record<string, unknown>> }
  ).servers
  mcp1.linear.url = 'https://linear.USER-EDITED'
  fs.writeFileSync(opencodePath(), `${JSON.stringify(afterFirst, null, 2)}\n`)

  // BEFORE regenerating, doctor sees the on-disk linear no longer hashing to the
  // lock: it is drifted (preserved as the user's), and notion is still managed.
  const preReport = doctor({ configPath: configPath() })
  const drift = preReport.diagnostics.filter(
    (d) => d.code === 'owned-entry-drifted',
  )
  expect(drift).toHaveLength(1)
  expect(drift[0].source).toBe('opencode.json')
  expect(drift[0].summary).toContain('linear')

  // Now the config bumps notion only (linear stays v1 in config). A regenerate
  // declines the drifted linear (leaves the user's edit) and, because notion
  // changed, updates the untouched sibling.
  writeConfig({
    linear: { url: 'https://linear.v1' },
    notion: { url: 'https://notion.v2' },
  })
  runGenerate()

  const opencode = readJson(opencodePath())
  const mcp = (
    opencode.mcp as { servers: Record<string, Record<string, unknown>> }
  ).servers
  // linear drifted: declined, left exactly as the user edited it.
  expect(mcp.linear.url).toBe('https://linear.USER-EDITED')
  // notion was still ours: it updated to v2.
  expect(mcp.notion.url).toBe('https://notion.v2')

  // The declined linear dropped out of the lock's claim (ownership handed back);
  // notion is still claimed.
  const record = ownedEntryRecord('opencode')
  expect(record?.kind).toBe('owned-entries')
  if (record?.kind === 'owned-entries') {
    expect('linear' in record.entries).toBe(false)
    expect('notion' in record.entries).toBe(true)
  }
})

test('servers to zero removes managed entries, drops the emptied container, and never deletes the file', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })
  runGenerate()
  expect(fs.existsSync(opencodePath())).toBe(true)

  // The config loses all servers. The surface stays enabled (explicit gate), so
  // it must remove its previously-claimed entry, leaving the file behind.
  writeConfig({})
  runGenerate()

  expect(fs.existsSync(opencodePath())).toBe(true)
  const opencode = readJson(opencodePath())
  // $schema (birth scaffolding) is preserved; the emptied `mcp` container is
  // dropped because nothing (no comment) remained inside it.
  expect(opencode.$schema).toBe(OPENCODE_SCHEMA)
  expect(opencode.mcp).toBeUndefined()
  // The lock no longer claims any entry for the surface.
  expect(ownedEntryRecord('opencode')).toBeUndefined()
})

test('unparseable existing file declines the whole surface, touching nothing', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })

  const garbage = '{ this is not : valid json at all ]['
  fs.writeFileSync(opencodePath(), garbage)

  runGenerate()

  // The file is left exactly as found (fail closed) and no entry is claimed.
  expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(garbage)
  expect(ownedEntryRecord('opencode')).toBeUndefined()
})

test('a 1.x lock moves every owned V1 server, edits included, and explains V2 name conflicts', () => {
  writeConfig({
    moved: { command: 'node', args: ['server.js'], enabled: false },
    edited: { command: 'node' },
    taken: { command: 'node' },
    user: { command: 'node' },
  })
  const old = { type: 'local', enabled: true, command: ['node'] }
  const edited = { ...old, command: ['node', 'user-edit.js'] }
  const taken = { type: 'local', command: ['node', 'user-v2.js'] }
  const timeout = { startup: 2000 }
  fs.writeFileSync(
    opencodePath(),
    JSON.stringify({
      mcp: {
        moved: old,
        edited,
        taken: old,
        user: old,
        timeout,
        servers: { taken },
      },
    }),
  )
  const hash = hashCanonicalValue(old)
  fs.writeFileSync(
    lockPath(),
    JSON.stringify({
      schemaVersion: 1,
      artifacts: [
        {
          id: 'mcp-entries:opencode',
          path: 'opencode.json',
          kind: 'owned-entries',
          entries: { moved: hash, edited: hash, taken: hash },
        },
      ],
    }),
  )

  const conflict = expect.objectContaining({
    code: 'owned-entry-location-conflict',
    summary: expect.stringContaining('opencode.json :: taken'),
  })
  const before = fs.readFileSync(opencodePath(), 'utf8')
  const report = doctor({ configPath: configPath() })
  expect(report.diagnostics).toContainEqual(conflict)
  expect(report.diagnostics).not.toContainEqual(
    expect.objectContaining({
      code: 'owned-entry-drifted',
      summary: expect.stringContaining('opencode.json :: taken'),
    }),
  )
  expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(before)
  const generated = generateWorkspace({ configPath: configPath() })
  if (!generated.ok) throw new Error('expected generate to succeed')
  expect(generated.report.diagnostics).toContainEqual(conflict)

  // The 1.x takeover overwrites the user's edit to `edited`. `taken` exists in
  // both locations, so neither copy is moved, and `user` was never owned.
  expect(readJson(opencodePath()).mcp).toEqual({
    taken: old,
    user: old,
    timeout,
    servers: {
      edited: { type: 'local', command: ['node'], disabled: false },
      moved: { type: 'local', command: ['node', 'server.js'], disabled: true },
      taken,
    },
  })
  expect(ownedEntryRecord('opencode')).toMatchObject({
    entries: { edited: expect.any(String), moved: expect.any(String) },
  })
  const migrated = fs.readFileSync(opencodePath(), 'utf8')
  const lockAfterGenerate = fs.readFileSync(lockPath(), 'utf8')
  expect(ownedEntryRecord('opencode')).not.toHaveProperty('entries.taken')
  expect(
    doctor({ configPath: configPath() }).diagnostics.filter(
      (diagnostic) => diagnostic.code === 'owned-entry-location-conflict',
    ),
  ).toEqual([conflict])
  expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(migrated)
  expect(fs.readFileSync(lockPath(), 'utf8')).toBe(lockAfterGenerate)

  runGenerate()
  expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(migrated)
})

test('leaves a V1 server named servers untouched when its name overlaps the V2 map', () => {
  writeConfig({ docs: { command: 'node' } })
  const original = '{"mcp":{"servers":{"type":"local","command":["node"]}}}\n'
  fs.writeFileSync(opencodePath(), original)

  runGenerate()

  expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(original)
  expect(ownedEntryRecord('opencode')).toBeUndefined()
})

test('a linked MCP file is left alone, and the warning names the link and its target', () => {
  fs.mkdirSync(path.join(rootDir, 'dotfiles'))
  const linked = path.join(rootDir, 'dotfiles', 'opencode.json')
  fs.writeFileSync(linked, '{}\n')
  fs.symlinkSync(path.join('dotfiles', 'opencode.json'), opencodePath())
  writeConfig({ docs: { command: 'node' } })

  const generated = generateWorkspace({ configPath: configPath() })
  if (!generated.ok) throw new Error('expected generate to succeed')

  expect(generated.report.diagnostics).toContainEqual(
    expect.objectContaining({
      code: 'mcp-owned-entry-write-declined',
      source: 'opencode.json',
      detail: expect.stringContaining(
        `"opencode.json" is a link to "${path.join('dotfiles', 'opencode.json')}"`,
      ),
    }),
  )
  expect(fs.readFileSync(linked, 'utf8')).toBe('{}\n')
})

test.each([null, [], 'invalid', { servers: false }])(
  'preserves malformed MCP containers and the last known proof (%j)',
  (mcp) => {
    writeConfig({ docs: { command: 'node' } })
    runGenerate()
    const proof = ownedEntryRecord('opencode')
    expect(proof).toBeDefined()
    const malformed = JSON.stringify({ mcp })
    fs.writeFileSync(opencodePath(), malformed)

    const generated = generateWorkspace({ configPath: configPath() })
    if (!generated.ok) throw new Error('expected generate to succeed')
    expect(generated.report.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'mcp-owned-entry-write-declined',
        source: 'opencode.json',
      }),
    )
    expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(malformed)
    expect(ownedEntryRecord('opencode')).toEqual(proof)
    expect(doctor({ configPath: configPath() }).diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'owned-entry-unreadable',
        source: 'opencode.json',
      }),
    )
    cleanWorkspace({ configPath: configPath() })
    expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(malformed)
    expect(ownedEntryRecord('opencode')).toEqual(proof)
  },
)

test('moves an owned V1 server without deleting its annotations or the neighboring server comment', () => {
  writeConfig({ docs: { command: 'node' } })
  const value = { type: 'local', enabled: true, command: ['node'] }
  fs.writeFileSync(
    opencodePath(),
    `{
  "mcp": {
    "custom": {"type":"local","command":["manual"]}, // custom note
    "docs": {
      // launch note
      "type": "local", "enabled": true, "command": ["node"]
    }
  }
}\n`,
  )
  fs.writeFileSync(
    lockPath(),
    JSON.stringify({
      schemaVersion: 1,
      artifacts: [
        {
          id: 'mcp-entries:opencode',
          path: 'opencode.json',
          kind: 'owned-entries',
          entries: { docs: hashCanonicalValue(value) },
        },
      ],
    }),
  )

  runGenerate()

  expect(readJson(opencodePath())).toHaveProperty(
    'mcp.servers.docs.disabled',
    false,
  )
  expect(readJson(opencodePath())).not.toHaveProperty('mcp.docs')
  const text = fs.readFileSync(opencodePath(), 'utf8')
  expect(text).toMatch(/"custom":.*\/\/ custom note/)
  expect(text).toContain('// launch note')

  cleanWorkspace({ configPath: configPath() })
  const cleaned = fs.readFileSync(opencodePath(), 'utf8')
  expect(cleaned).toMatch(/"custom":.*\/\/ custom note/)
  expect(cleaned).toContain('// launch note')
  expect(readJson(opencodePath())).not.toHaveProperty('mcp.servers.docs')
})

test('clean on a per-entry lock splices opencode entries out and keeps the user file', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })

  // A user setting alongside the managed server, so clean has something to keep.
  fs.writeFileSync(opencodePath(), `{\n  "theme": "dark"\n}\n`)
  runGenerate()

  const result = cleanWorkspace({ configPath: configPath() })
  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // The file survives; the managed entry was spliced out, the user theme kept.
  expect(fs.existsSync(opencodePath())).toBe(true)
  const opencode = readJson(opencodePath())
  expect(opencode.theme).toBe('dark')
  expect(opencode.mcp).toBeUndefined()
})

test('clean NEVER whole-file-deletes an owned-entry surface file from a forged whole-file record, dry-run and real', () => {
  // The never-delete regression guard: a hash-matching whole-file record over
  // a user-owned file must never route that file into a whole-file removal.
  writeConfig({ linear: { url: 'https://linear.example' } })
  runGenerate()
  const opencodeAuthored = fs.readFileSync(opencodePath(), 'utf8')

  const staleLockText = `${JSON.stringify(
    {
      schemaVersion: 2,
      instructions: { sources: [] },
      artifacts: [
        {
          id: 'mcp:opencode',
          path: 'opencode.json',
          kind: 'file',
          contentHash: hashText(opencodeAuthored),
        },
      ],
    },
    null,
    2,
  )}\n`

  for (const dryRun of [true, false]) {
    fs.writeFileSync(lockPath(), staleLockText)

    const result = cleanWorkspace({ configPath: configPath(), dryRun })
    expect(result.status).toBe('cleaned')
    if (result.status !== 'cleaned') continue

    // The file is never planned as a whole-file removal and survives untouched.
    expect(result.artifacts.some((r) => r.path === 'opencode.json')).toBe(false)
    expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(opencodeAuthored)
  }
})

test('clean preserves an owned-entry file when its whole-file record does not hash-match (Case B degrade-to-preserve, no config)', () => {
  // A drift-divorced file (does NOT hash-match) under a whole-file record. clean
  // must PRESERVE it — keep the file, never delete it, retain the lock.
  writeConfig({ linear: { url: 'https://linear.example' } })
  const userFile = `{\n  "theme": "dark",\n  "mcp": { "mine": { "type": "local", "command": "x" } }\n}\n`
  fs.writeFileSync(opencodePath(), userFile)

  const staleLock: Lock = {
    schemaVersion: 2,
    instructions: { sources: [] },
    artifacts: [
      {
        id: 'mcp:opencode',
        path: 'opencode.json',
        kind: 'file',
        contentHash: 'a-hash-that-does-not-match-the-user-file',
      },
    ],
  }

  for (const dryRun of [true, false]) {
    fs.writeFileSync(lockPath(), `${JSON.stringify(staleLock, null, 2)}\n`)

    const result = cleanWorkspace({ configPath: configPath(), dryRun })
    expect(result.status).toBe('cleaned')
    if (result.status !== 'cleaned') continue

    // The file is never planned as a whole-file removal and survives untouched.
    expect(result.artifacts.some((r) => r.path === 'opencode.json')).toBe(false)
    if (!dryRun) {
      expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(userFile)
    }
    // The lock is retained (the preserved whole-file claim keeps a live claim).
    expect(result.meta.state).toBe('retained')
    expect(fs.existsSync(lockPath())).toBe(true)
  }
})

test('clean NEVER whole-file-deletes opencode.json from a MALFORMED-id record at that path, even when the hash matches (invariant by path)', () => {
  // FIX A: the invariant is enforced by PATH, not id-recognition. A file record
  // whose id is renamed/malformed (`mcp:opencode-old`) is NOT recognized by
  // any planner, so it reaches clean's removal pipeline — but its PATH is
  // opencode.json, so the path-level denylist must still refuse the whole-file
  // unlink. Without the path filter, a hash match would DELETE the user's file.
  writeConfig({ linear: { url: 'https://linear.example' } })
  runGenerate()
  const authored = fs.readFileSync(opencodePath(), 'utf8')

  const malformedLock: Lock = {
    schemaVersion: 2,
    instructions: { sources: [] },
    artifacts: [
      {
        id: 'mcp:opencode-old',
        path: 'opencode.json',
        kind: 'file',
        contentHash: hashText(authored),
      },
    ],
  }

  for (const dryRun of [true, false]) {
    fs.writeFileSync(lockPath(), `${JSON.stringify(malformedLock, null, 2)}\n`)

    const result = cleanWorkspace({ configPath: configPath(), dryRun })
    expect(result.status).toBe('cleaned')
    if (result.status !== 'cleaned') continue

    // Never planned as a whole-file removal, and the file survives on a real run.
    expect(result.artifacts.some((r) => r.path === 'opencode.json')).toBe(false)
    if (!dryRun) {
      expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(authored)
    }
    // The preserved claim retains the lock.
    expect(result.meta.state).toBe('retained')
    expect(fs.existsSync(lockPath())).toBe(true)
  }
})

test('generate NEVER whole-file-deletes opencode.json from a MALFORMED-id record at that path, even when the hash matches (invariant by path)', () => {
  // The generate-side mirror of the clean invariant above: a forged whole-file
  // record (`mcp:opencode-old`) over opencode.json carries no ownership generate
  // acts on, so no removal is planned and the claim is dropped from the lock.
  writeConfig({ linear: { url: 'https://linear.example' } })
  runGenerate()
  const authored = fs.readFileSync(opencodePath(), 'utf8')

  const injectMalformedClaim = () => {
    const lock = readLock()
    lock.artifacts = [
      {
        id: 'mcp:opencode-old',
        path: 'opencode.json',
        kind: 'file',
        contentHash: hashText(authored),
      },
      ...lock.artifacts,
    ]
    fs.writeFileSync(lockPath(), `${JSON.stringify(lock, null, 2)}\n`)
  }

  // Dry run: the claim never becomes a removal operation.
  injectMalformedClaim()
  const detectedHarnesses = new Set<HarnessId>(['opencode', 'gemini'])
  const dryRun = generate({
    configPath: configPath(),
    detectedHarnesses,
    dryRun: true,
  })
  const mcpSurfacePlan = dryRun.surfacePlans.find(
    (plan) => plan.surfaceId === 'mcp',
  )

  expect(
    mcpSurfacePlan?.operations.removals.some(
      (removal) => removal.rootRelativePath === 'opencode.json',
    ),
  ).toBe(false)

  // Real run: generate completes (no path-collision crash), the file survives
  // byte-identical, and the rebuilt lock drops the orphaned claim while keeping
  // the live per-entry record.
  injectMalformedClaim()
  runGenerate()

  expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(authored)
  const lockAfter = readLock()
  expect(
    lockAfter.artifacts.some((entry) => entry.id === 'mcp:opencode-old'),
  ).toBe(false)
  expect(ownedEntryRecord('opencode')?.kind).toBe('owned-entries')
})

test('generate preserves opencode.json from a malformed-id claim even when the surface is gated OFF (the silent-delete hole)', () => {
  // The disabled-gate flavor: with opencode disabled and no live mcp-entries
  // record, no owned-entry operation touches opencode.json, and a forged
  // whole-file claim over it must not delete the user's file either.
  const userFile = `${JSON.stringify(
    {
      $schema: OPENCODE_SCHEMA,
      theme: 'mine',
      mcp: {
        linear: {
          type: 'remote',
          url: 'https://linear.example',
          enabled: true,
        },
      },
    },
    null,
    2,
  )}\n`
  fs.writeFileSync(opencodePath(), userFile)
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        harnesses: { opencode: 'disabled', gemini: 'enabled' },
        mcp: { linear: { url: 'https://linear.example' } },
      },
      null,
      2,
    )}\n`,
  )

  const malformedLock: Lock = {
    schemaVersion: 2,
    instructions: { sources: [] },
    artifacts: [
      {
        id: 'mcp:opencode-old',
        path: 'opencode.json',
        kind: 'file',
        contentHash: hashText(userFile),
      },
    ],
  }
  fs.writeFileSync(lockPath(), `${JSON.stringify(malformedLock, null, 2)}\n`)

  const detectedHarnesses = new Set<HarnessId>(['gemini'])
  const result = generate({ configPath: configPath(), detectedHarnesses })
  if (result.dryRun) throw new Error('expected a non-dry-run result')
  applyGenerateOutputs({ configPath: configPath(), result, skillOutputs: null })

  // The user's file survives byte-identical; the orphaned claim is dropped from
  // the rebuilt lock.
  expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(userFile)
  expect(
    readLock().artifacts.some((entry) => entry.id === 'mcp:opencode-old'),
  ).toBe(false)
})

test('clean keeps an unparseable owned-entry file that has a whole-file record and retains the lock', () => {
  // A whole-file record over an owned-entry path is preserved by path, so clean
  // keeps the file and retains the lock even when the file does not parse.
  writeConfig({ linear: { url: 'https://linear.example' } })
  fs.mkdirSync(path.dirname(geminiPath()), { recursive: true })
  const badOpencode = '{ "mcp": { not valid\n'
  const badGemini = '{ "mcpServers": broken ]\n'
  fs.writeFileSync(opencodePath(), badOpencode)
  fs.writeFileSync(geminiPath(), badGemini)

  const lock = {
    schemaVersion: 2,
    instructions: { sources: [] },
    artifacts: [
      {
        id: 'mcp:opencode',
        path: 'opencode.json',
        kind: 'file',
        contentHash: hashText(badOpencode),
      },
    ],
  }

  for (const dryRun of [true, false]) {
    fs.writeFileSync(lockPath(), `${JSON.stringify(lock, null, 2)}\n`)

    const result = cleanWorkspace({ configPath: configPath(), dryRun })
    expect(result.status).toBe('cleaned')
    if (result.status !== 'cleaned') continue

    expect(result.artifacts.some((r) => r.path === 'opencode.json')).toBe(false)
    expect(
      result.artifacts.some((r) => r.path === '.gemini/settings.json'),
    ).toBe(false)
    if (!dryRun) {
      expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(badOpencode)
      expect(fs.readFileSync(geminiPath(), 'utf8')).toBe(badGemini)
    }
    expect(result.meta.state).toBe('retained')
    expect(fs.existsSync(lockPath())).toBe(true)
  }
})

test('clean with a stale whole-file record but the file ABSENT: no crash, no spurious removal', () => {
  // A whole-file record whose file is gone must not crash clean nor plan a
  // removal against a nonexistent file. The point is robustness, no error.
  writeConfig({ linear: { url: 'https://linear.example' } })
  // No opencode.json or .gemini/settings.json on disk.

  const lock = {
    schemaVersion: 2,
    instructions: { sources: [] },
    artifacts: [
      {
        id: 'mcp:opencode',
        path: 'opencode.json',
        kind: 'file',
        contentHash: 'whatever',
      },
    ],
  }

  for (const dryRun of [true, false]) {
    fs.writeFileSync(lockPath(), `${JSON.stringify(lock, null, 2)}\n`)

    const result = cleanWorkspace({ configPath: configPath(), dryRun })
    expect(result.status).toBe('cleaned')
    if (result.status !== 'cleaned') continue

    // No removal row for either owned-entry path (the files never existed).
    expect(result.artifacts.some((r) => r.path === 'opencode.json')).toBe(false)
    expect(
      result.artifacts.some((r) => r.path === '.gemini/settings.json'),
    ).toBe(false)
    // The files are never created.
    expect(fs.existsSync(opencodePath())).toBe(false)
    expect(fs.existsSync(geminiPath())).toBe(false)
  }
})

test('crash between file write and lock write orphans the entry: rerun declines it (squatter protection over crash recovery), never clobbers the user file', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })
  runGenerate()

  // Simulate the crash: the opencode.json is on disk (as agentplan wrote it), but
  // the lock is truncated so it carries NO owned-entry record for it. On rerun the
  // entry is indistinguishable from a user-authored squatter that coincidentally
  // equals the desired value — agentplan cannot PROVE it wrote it. Provenance-first
  // ownership DECLINES it (the accepted tradeoff: squatter
  // protection over crash recovery). The entry is orphaned — left on disk,
  // unclaimed — rather than silently re-adopted, because adopting a same-value
  // entry with no ledger record could later delete a user's own key.
  const survived = fs.readFileSync(opencodePath(), 'utf8')
  const emptyLock: Lock = {
    schemaVersion: 2,
    instructions: { sources: [] },
    artifacts: [],
  }
  fs.writeFileSync(lockPath(), `${JSON.stringify(emptyLock, null, 2)}\n`)

  const { applyResult } = runGenerate()

  // The re-run declines the entry (no provenance) and never touches the file.
  const opencodeOutcome = applyResult.ownedEntryOutcomes.find(
    (o) => o.rootRelativePath === 'opencode.json',
  )
  expect(opencodeOutcome?.entries).toMatchObject([
    { name: 'linear', result: 'declined' },
  ])
  // The user's file is preserved byte-for-byte: an orphan is never clobbered.
  expect(fs.readFileSync(opencodePath(), 'utf8')).toBe(survived)
  // Nothing is claimed: the outcome-aware lock records no entry for the orphan.
  const record = ownedEntryRecord('opencode')
  expect(record?.kind === 'owned-entries' && 'linear' in record.entries).toBe(
    false,
  )
})

test('secrets doctor: a literal secret in a managed entry of a git-tracked file errors; an env-indirected value passes', () => {
  // A remote server whose headers carry a literal API key AND a good env-indirected
  // one, so a single generate produces both a flagged and a passing value.
  writeConfig({
    linear: {
      url: 'https://linear.example',
      headers: {
        Authorization: 'sk-verysecretliteralkey1234567890',
        'X-Ref': '{env:LINEAR_REF}',
      },
    },
  })
  runGenerate()

  // The file is "git-tracked" per the injected probe; the real git probe is not
  // invoked so the test needs no repo. The literal Authorization header trips the
  // gate (its key names a credential slot); the env-indirected X-Ref passes.
  const report = doctor({ configPath: configPath(), gitTracks: () => true })
  const secretFindings = report.diagnostics.filter(
    (d) => d.code === 'mcp-owned-entry-secret-literal',
  )
  // The literal Authorization header trips the gate in BOTH managed files
  // (opencode.json and .gemini/settings.json each carry the linear server).
  const flaggedFiles = new Set(secretFindings.map((d) => d.source))
  expect(flaggedFiles.has('opencode.json')).toBe(true)
  expect(flaggedFiles.has('.gemini/settings.json')).toBe(true)
  // Every finding is an error (a committed literal secret is a hard
  // failure) and names the offending header path, never the env-indirected one.
  expect(secretFindings.every((d) => d.severity === 'error')).toBe(true)
  expect(
    secretFindings.some((d) => d.summary.includes('headers.Authorization')),
  ).toBe(true)
  expect(secretFindings.some((d) => d.summary.includes('X-Ref'))).toBe(false)
  const expectedReferenceByPath: Record<string, string> = {
    'opencode.json': '{env:TOKEN}',
    '.gemini/settings.json': '${TOKEN}',
  }
  for (const [filePath, reference] of Object.entries(expectedReferenceByPath)) {
    const finding = secretFindings.find(
      (diagnostic) => diagnostic.source === filePath,
    )
    expect(JSON.stringify(finding?.fix)).toContain(reference)
  }

  // A non-git-tracked file is never scanned: the same content passes clean.
  const untrackedReport = doctor({
    configPath: configPath(),
    gitTracks: () => false,
  })
  expect(
    untrackedReport.diagnostics.some(
      (d) => d.code === 'mcp-owned-entry-secret-literal',
    ),
  ).toBe(false)
})

test('clean, through its real entry point, splices managed entries out of both files and preserves user content', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })

  // A user setting alongside the managed server, so clean has something to keep.
  fs.writeFileSync(
    opencodePath(),
    `{
  "theme": "dark"
}
`,
  )
  runGenerate()

  // Sanity: the managed entry landed next to the user's theme.
  expect(readJson(opencodePath())).toHaveProperty('mcp.servers.linear')

  const result = cleanWorkspace({ configPath: configPath() })
  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // Both owned-entry files survive; only the managed entries were spliced out.
  expect(fs.existsSync(opencodePath())).toBe(true)
  const opencode = readJson(opencodePath())
  expect(opencode.theme).toBe('dark')
  expect(opencode.mcp).toBeUndefined()

  // Gemini's file survives too (clean removes entries, never the file).
  expect(fs.existsSync(geminiPath())).toBe(true)
})

test('an opencode-only entry change is visible in generate text and JSON output and flips noOp', () => {
  writeConfig({ linear: { url: 'https://linear.v1' } })

  // First full run through the CLI engine entry point (the same path the
  // generate command takes), so the workspace is settled.
  const first = generateWorkspace({ configPath: configPath() })
  expect(first.ok).toBe(true)

  // A settled re-run is a genuine no-op: nothing changed anywhere.
  const settled = generateWorkspace({ configPath: configPath() })
  expect(settled.ok).toBe(true)
  if (!settled.ok) return
  const settledReport = buildGenerateReport(configPath(), settled.report)
  expect(settledReport.noOp).toBe(true)
  expect(formatGenerateReportText(settledReport)).toContain('No changes.')

  // Now ONLY the opencode/Gemini-managed entry changes (same server, new URL):
  // no whole-file MCP artifact, harness file, or skill changes at all.
  writeConfig({ linear: { url: 'https://linear.v2' } })
  const changed = generateWorkspace({ configPath: configPath() })
  expect(changed.ok).toBe(true)
  if (!changed.ok) return
  const changedReport = buildGenerateReport(configPath(), changed.report)

  // noOp flips: the owned-entry outcome IS a change even though every other
  // surface is untouched.
  expect(changedReport.noOp).toBe(false)
  // JSON surface: per-entry rows name the file and entry with the verb.
  expect(changedReport.ownedEntryArtifacts).toContainEqual({
    state: 'written',
    artifactPath: 'opencode.json :: linear',
  })
  // Text surface: the managed-entries section carries the same row.
  const text = formatGenerateReportText(changedReport)
  expect(text).toContain('Managed MCP entries:')
  expect(text).toMatch(/written\s+opencode\.json :: linear/)
  expect(text).not.toContain('No changes.')
  // The dashboard changes summary reports the touched files too.
  expect(changed.report.changes).toContainEqual({
    path: 'opencode.json',
    verb: 'written',
  })
})

test('list projects owned-entry surfaces as desired and materialized targets', () => {
  writeConfig({ linear: { url: 'https://linear.example' } })
  runGenerate()

  const listed = list({ configPath: configPath() })
  expect(listed).not.toBeNull()
  if (!listed) return

  // Both owned-entry surfaces are explicitly enabled and manage the server via
  // entries, so they appear as desired AND materialized targets even though
  // they are absent from the whole-file MCP plan.
  expect(listed.mcp.desiredHarnesses).toEqual(
    expect.arrayContaining(['opencode', 'gemini']),
  )
  expect(listed.mcp.materializedHarnesses).toEqual(
    expect.arrayContaining(['opencode', 'gemini']),
  )
  const linear = listed.mcp.servers.find((server) => server.name === 'linear')
  expect(linear?.materializedHarnesses).toEqual(
    expect.arrayContaining(['opencode', 'gemini']),
  )
})
