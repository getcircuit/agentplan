import fs from 'node:fs'
import path from 'node:path'
import { vol } from 'memfs'
import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('node:fs', async () => {
  const { fs: memfs } = await import('memfs')

  return {
    default: memfs,
    ...memfs,
  }
})

vi.mock('node:os', () => ({
  default: { homedir: () => '/home/agent' },
  homedir: () => '/home/agent',
}))

beforeEach(() => {
  vol.reset()
  fs.mkdirSync('/workspace', { recursive: true })
  // `.cursor` is the marker that detection-defaults the `cursor` MCP surface, so
  // tests exercising its owned-entry MCP lifecycle can omit an explicit harnesses
  // gate. `.config/opencode` still marks opencode as a detected native harness.
  // Every MCP surface (opencode, claude-code, codex, cursor, junie, gemini,
  // copilot) owns its entries inside a user-owned file rather than the whole
  // file now.
  fs.mkdirSync('/home/agent/.cursor', { recursive: true })
  fs.mkdirSync('/home/agent/.config/opencode', { recursive: true })
})

import { generate } from './generate.ts'
import { buildDoctorReport, doctor } from './doctor.ts'
import { cleanWorkspace } from './clean.ts'
import {
  createAgentplanWorkspace,
  executeGenerateResult,
  writeJson,
  writeText,
} from '#test/utils/agentplan-fixtures.ts'

function runVerify(configPath: string) {
  const result = doctor({ configPath })
  const status = result.diagnostics.some((d) => d.severity === 'error') ? 1 : 0
  // Tests substring-match against the full visible diagnostic prose: summary,
  // detail, and source all reach the user, so the assertion surface mirrors
  // that. Tests that want stable contract matching should grep `d.code`.
  const messages = result.diagnostics.map((d) =>
    [d.summary, d.detail || '', d.source || ''].filter(Boolean).join(' '),
  )

  return { status, messages, diagnostics: result.diagnostics }
}

function generateToFs(configPath: string): void {
  executeGenerateResult(configPath, generate({ configPath }))
}

test('doctor reports only managed Antigravity credentials in a tracked file and redacts their values', () => {
  const configPath = '/home/agent/agentplan.jsonc'
  const mcpPath = '.gemini/config/mcp_config.json'
  const remote = {
    url: 'https://example.org/mcp',
    headers: { Authorization: 'synthetic-credential' },
  }
  writeJson({
    filePath: configPath,
    data: {
      sources: { instructions: [] },
      harnesses: { antigravity: 'enabled' },
      mcp: { managed: remote },
    },
  })
  writeJson({
    filePath: path.join('/home/agent', mcpPath),
    data: { mcpServers: { mine: remote } },
  })
  generateToFs(configPath)

  const untracked = doctor({ configPath, gitTracks: () => false })
  expect(
    untracked.diagnostics.some(
      (d) => d.code === 'mcp-owned-entry-secret-literal',
    ),
  ).toBe(false)

  const tracked = doctor({
    configPath,
    gitTracks: (_, file) => file === mcpPath,
  })
  const findings = tracked.diagnostics.filter(
    (d) => d.code === 'mcp-owned-entry-secret-literal',
  )
  expect(findings).toHaveLength(1)
  expect(findings[0]).toMatchObject({
    source: mcpPath,
    severity: 'error',
    summary: expect.stringContaining('managed.headers.Authorization'),
    fix: { text: expect.stringContaining('Do not commit literal credentials') },
  })
  expect(JSON.stringify(tracked.diagnostics)).not.toContain(
    'synthetic-credential',
  )
})

test('doctor passes after a clean generate', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  generateToFs(configPath)

  const { status } = runVerify(configPath)

  expect(status).toBe(0)
})

test('doctor warns about a hand-written instruction bridge until it is replaced', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      harnesses: { 'claude-code': 'enabled' },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  writeText({ filePath: '/workspace/CLAUDE.md', text: '# My notes\n' })
  generateToFs(configPath)

  const before = runVerify(configPath)

  expect(before.status).toBe(0)
  expect(before.diagnostics.map((d) => d.code)).toContain('bridge-unowned')

  fs.rmSync('/workspace/CLAUDE.md')
  generateToFs(configPath)

  expect(runVerify(configPath).diagnostics.map((d) => d.code)).not.toContain(
    'bridge-unowned',
  )
})

test('array extends passes doctor and resolves inherited config from both bases', () => {
  // `extends` accepts a list of base configs merged in order. Doctor must accept
  // the array shape and resolve harnesses/sources from every base, not just one.
  writeJson({
    data: { sources: { instructions: ['a.md'] } },
    filePath: '/workspace/.workspace/a.json',
  })
  writeJson({
    data: {
      sources: { instructions: ['b.md'] },
      harnesses: { 'claude-code': 'enabled' },
    },
    filePath: '/workspace/.workspace/b.json',
  })
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      extends: ['.workspace/a.json', '.workspace/b.json'],
      sources: { instructions: ['user.md'] },
    },
    sourceFiles: {
      'a.md': '# A',
      'b.md': '# B',
      'user.md': '# User',
    },
  })

  generateToFs(configPath)

  // Instructions from both bases plus the user config all reach the lock, in
  // merge order, proving array extends resolves every base.
  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  const paths = lock.instructions.sources.map((s: { path: string }) => s.path)

  expect(paths).toEqual(['a.md', 'b.md', 'user.md'])

  // The array shape is valid and the per-harness gate from base b resolves, so
  // doctor reports no errors.
  const { status, messages } = runVerify(configPath)

  expect(messages.join('\n')).not.toContain('must be a string')
  expect(status).toBe(0)
})

test('doctor reports invalid inherited targeted instructions as config errors', () => {
  writeJson({
    data: {
      sources: {
        instructions: [{ include: 'claude.md', harnesses: ['claude-code'] }],
      },
    },
    filePath: '/workspace/base.json',
  })
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      extends: 'base.json',
    },
    sourceFiles: { 'claude.md': '# Claude' },
  })

  generateToFs(configPath)
  writeJson({
    data: {
      sources: {
        instructions: [{ include: 'claude.md', harnesses: ['codex'] }],
      },
    },
    filePath: '/workspace/base.json',
  })

  const { diagnostics } = runVerify(configPath)

  expect(
    diagnostics.some((d) => d.code === 'config-shape-sources-instructions'),
  ).toBe(true)
  expect(diagnostics.some((d) => d.code === 'mcp-config-invalid')).toBe(false)
})

test('doctor reports one diagnostic for one malformed targeted user entry', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      sources: {
        instructions: [{ include: 'codex.md', harnesses: ['codex'] }],
      },
    },
  })

  const { diagnostics } = runVerify(configPath)

  expect(
    diagnostics.filter((d) => d.code === 'config-shape-sources-instructions'),
  ).toHaveLength(1)
})

test('doctor surfaces no-instruction-sources when AGENTS.md would be empty', () => {
  // The user-facing motivation for routing the warning through verify is so
  // `agentplan doctor` reports the same misconfiguration as `agentplan
  // generate`, instead of staying silent and leaving the operator to wonder
  // why their AGENTS.md is empty.
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)

  const { diagnostics } = runVerify(configPath)
  const warning = diagnostics.find(
    (diagnostic) => diagnostic.code === 'no-instruction-sources',
  )

  expect(warning?.severity).toBe('warning')
  expect(warning?.summary).toContain('AGENTS.md will be empty')
})

test('doctor surfaces no-instruction-sources when configured patterns match nothing', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['missing.md'] },
    },
  })

  generateToFs(configPath)

  const { diagnostics } = runVerify(configPath)
  const warning = diagnostics.find(
    (diagnostic) => diagnostic.code === 'no-instruction-sources',
  )

  expect(warning?.severity).toBe('warning')
  expect(warning?.detail).toContain('matched no files')
})

test('doctor surfaces no-instruction-sources when matched sources are whitespace-only', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['blank.md'] },
    },
    sourceFiles: { 'blank.md': '   \n' },
  })

  generateToFs(configPath)

  const { diagnostics } = runVerify(configPath)
  const warning = diagnostics.find(
    (diagnostic) => diagnostic.code === 'no-instruction-sources',
  )

  expect(warning?.severity).toBe('warning')
  expect(warning?.detail).toContain('whitespace-only')
})

test('doctor stays silent on no-instruction-sources when at least one matched source has content', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['blank.md', 'real.md'] },
    },
    sourceFiles: {
      'blank.md': '',
      'real.md': '# Real',
    },
  })

  generateToFs(configPath)

  const { diagnostics } = runVerify(configPath)

  expect(
    diagnostics.find((d) => d.code === 'no-instruction-sources'),
  ).toBeUndefined()
})

test('doctor fails when AGENTS.md is missing', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.unlinkSync('/workspace/AGENTS.md')

  const { status } = runVerify(configPath)

  expect(status).toBe(1)
})

test('generate and doctor both reject a config with an unknown key', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.writeFileSync(
    configPath,
    JSON.stringify({ sources: { instructions: [] }, unknownKey: true }),
  )

  expect(() => generate({ configPath })).toThrow(
    /agentplan config has unknown key: unknownKey/,
  )

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain('unknown key: unknownKey')
})

test('generate and doctor reject a key typo in a settings or harness-file entry, naming the entry', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: {
        instructions: [],
        settings: [{ from: 'a.json', to: '.claude/settings.json', key: ['x'] }],
        harnessFiles: [{ from: 'b.md', to: '.claude/b.md', form: 'c.md' }],
      },
    }),
  )

  expect(() => generate({ configPath })).toThrow(
    /sources\.settings\[0\] has unknown key: key/,
  )

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain(
    'sources.settings[0] has unknown key: key',
  )
  expect(messages.join('\n')).toContain(
    'sources.harnessFiles[0] has unknown key: form',
  )

  fs.writeFileSync(
    path.join(path.dirname(configPath), 'base.json'),
    JSON.stringify({
      sources: {
        settings: [{ from: 'a.json', to: '.claude/settings.json', key: ['x'] }],
      },
    }),
  )
  fs.writeFileSync(
    configPath,
    JSON.stringify({ extends: './base.json', sources: { instructions: [] } }),
  )

  expect(() => generate({ configPath })).toThrow(
    /sources\.settings\[0\] has unknown key: key/,
  )
})

test('doctor accepts an empty mcp config key', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      mcp: {},
    } as Record<string, unknown>,
  })

  generateToFs(configPath)

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(0)
  expect(messages.join('\n')).not.toContain('unknown key')
})

test('doctor rejects the 1.x root targets key and names harnesses as its replacement', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.writeFileSync(
    configPath,
    JSON.stringify({ targets: { 'claude-code': 'enabled' } }),
  )

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain(
    'agentplan config has unknown key: targets. agentplan 2.0 renamed it to "harnesses"',
  )
  expect(messages.join('\n').split('unknown key: targets')).toHaveLength(2)
})

test('doctor warns when lock is missing', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.unlinkSync('/workspace/agentplan.lock.json')

  const { messages } = runVerify(configPath)

  expect(messages.join('\n')).toContain('lock')
})

test('doctor fails when a recorded AGENTS.md was replaced by hand', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.writeFileSync('/workspace/AGENTS.md', '# Not generated\nCustom content')

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain('drifted managed artifact AGENTS.md')
})

test('doctor reports invalid MCP config with path-aware errors', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: {},
      },
    },
  })

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain(
    'mcp.docs: an enabled server needs either command (local) or url (remote)',
  )
})

test('doctor reports missing managed MCP artifacts', () => {
  // Cursor owns its `docs` entry inside a user-owned .cursor/mcp.json:
  // once the file is deleted outright, doctor cannot read the
  // entry back at all (file-unreadable), the same shape a missing whole file
  // takes for any owned-entry surface.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  fs.unlinkSync('/workspace/.cursor/mcp.json')

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(0)
  expect(messages.join('\n')).toContain(
    'cannot read managed MCP entry .cursor/mcp.json :: docs: its file is missing or does not parse',
  )
})

test('doctor reports drifted managed MCP artifacts', () => {
  // A whole-file rewrite that replaces .cursor/mcp.json's content entirely
  // removes the managed `docs` entry from the file: same "absent" owned-entry
  // diagnostic as an outright deletion, since the entry doctor tracks is the
  // per-server value, not the file's bytes.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  writeText({
    filePath: '/workspace/.cursor/mcp.json',
    text: '{"theme":"manual"}\n',
  })

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(0)
  expect(messages.join('\n')).toContain(
    'managed MCP entry .cursor/mcp.json :: docs is missing from the file',
  )
})

test('doctor warns for a drifted (user-edited) managed cursor entry', () => {
  // Editing the managed entry's VALUE in place (not removing it) is a per-entry
  // DRIFT: agentplan hands ownership back rather than treating the whole file
  // as user-owned, mirroring the existing Codex drift test in this file.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  const edited = fs
    .readFileSync('/workspace/.cursor/mcp.json', 'utf8')
    .replace('"node"', '"USER-EDITED"')
  writeText({ filePath: '/workspace/.cursor/mcp.json', text: edited })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  expect(text).toContain('.cursor/mcp.json :: docs')
  expect(text).toContain('preserved as yours')
  expect(fs.readFileSync('/workspace/.cursor/mcp.json', 'utf8')).toBe(edited)
})

test('doctor stays quiet about an owned MCP entry whose config changed but has not regenerated yet', () => {
  // Owned-entry doctor judges disk-vs-LOCK ("is what we claim to own still
  // intact"), never lock-vs-live-config (per-entry drift means a user edit,
  // not a config edit). The on-disk `docs` entry
  // still matches exactly what the lock recorded, so there is nothing to
  // report even though the config now desires different args; the change only
  // takes effect on the next `agentplan generate`. This replaces the old
  // whole-file "stale managed MCP artifact" check, which doctor no longer runs
  // for any surface (every MCP surface is owned-entries now).
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node', args: ['old.js'] },
      },
    },
  })

  generateToFs(configPath)
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node', args: ['new.js'] },
      },
    },
  })

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(0)
  expect(messages.join('\n')).not.toContain('.cursor/mcp.json')
})

test('doctor reports missing managed MCP artifacts after MCP removal', () => {
  // Removing the server from config entirely does not touch the file or lock
  // by itself (doctor runs before any regenerate); the managed entry is still
  // recorded and still present on disk, so this is doctor's ledger check only
  // — the entry stays intact until `agentplan generate` prunes it.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
    },
  })

  const { status, messages } = runVerify(configPath)

  // No drift: the on-disk entry still matches what the OLD lock recorded, so
  // doctor reports nothing about it (the config's removal is only realized by
  // the next generate, which will splice the entry out).
  expect(status).toBe(0)
  expect(messages.join('\n')).not.toContain('.cursor/mcp.json')
})

test('doctor passes for a managed junie MCP artifact', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      harnesses: { opencode: 'disabled', cursor: 'disabled', junie: 'enabled' },
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(0)
  expect(messages.join('\n')).not.toContain('unsupported MCP target')
  expect(messages.join('\n')).not.toContain('.junie/mcp/mcp.json')
})

test('doctor reports malformed managed cursor artifacts', () => {
  // Cursor is owned-entries: an unparseable .cursor/mcp.json makes
  // every managed entry `file-unreadable`, a warning naming the file (not a
  // whole-file "malformed managed artifact" error), matching the shape the
  // truncated/chmod variants below exercise.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  writeText({ filePath: '/workspace/.cursor/mcp.json', text: '{ not json' })

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(0)
  expect(messages.join('\n')).toContain(
    'cannot read managed MCP entry .cursor/mcp.json :: docs: its file is missing or does not parse',
  )
})

test('doctor reports a user-edited managed Codex entry as drifted and preserves it', () => {
  // Codex manages `.codex/config.toml` as owned entries, so a
  // user-edited managed entry is a per-entry DRIFT (preserved as the user's),
  // never a whole-file "malformed managed artifact" error.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      harnesses: { opencode: 'disabled', cursor: 'disabled', codex: 'enabled' },
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)

  // The user edits the managed `docs` entry.
  const edited = fs
    .readFileSync('/workspace/.codex/config.toml', 'utf8')
    .replace('command = "node"', 'command = "USER-EDITED"')
  writeText({ filePath: '/workspace/.codex/config.toml', text: edited })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  // A drift is a warning (the file is the user's), not an error.
  expect(status).toBe(0)
  expect(text).toContain('.codex/config.toml :: docs')
  // The user's edit is left exactly as found.
  expect(fs.readFileSync('/workspace/.codex/config.toml', 'utf8')).toBe(edited)
})

test('doctor preserves truncated managed cursor artifacts', () => {
  // A truncated (incomplete) JSON file is just as unparseable as garbage text:
  // every managed entry reports file-unreadable, and the file itself is left
  // exactly as found — doctor never rewrites what it cannot prove it owns.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  const truncatedContent = '{ "mcpServers": '

  writeText({
    filePath: '/workspace/.cursor/mcp.json',
    text: truncatedContent,
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  expect(text).toContain(
    'cannot read managed MCP entry .cursor/mcp.json :: docs: its file is missing or does not parse',
  )
  expect(fs.readFileSync('/workspace/.cursor/mcp.json', 'utf8')).toBe(
    truncatedContent,
  )
})

test('doctor reports unreadable managed cursor artifacts without changing them', () => {
  // A file agentplan cannot even open (permission-denied) hits the same
  // file-unreadable owned-entry state as unparseable JSON: doctor fails
  // closed, reports it, and never touches the file.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  const originalContent = fs.readFileSync('/workspace/.cursor/mcp.json', 'utf8')

  fs.chmodSync('/workspace/.cursor/mcp.json', 0o000)

  const { status, messages } = runVerify(configPath)

  fs.chmodSync('/workspace/.cursor/mcp.json', 0o644)
  const text = messages.join('\n')

  expect(status).toBe(0)
  expect(text).toContain(
    'cannot read managed MCP entry .cursor/mcp.json :: docs: its file is missing or does not parse',
  )
  expect(fs.readFileSync('/workspace/.cursor/mcp.json', 'utf8')).toBe(
    originalContent,
  )
})

test('doctor does not judge the content of user-owned cursor artifacts', () => {
  // Mirrors the .codex/config.toml case below: with cursor as an owned-entry
  // surface, doctor only judges .cursor/mcp.json when the lock
  // carries an `mcp-entries:cursor` record. Here the file exists (hand-written
  // by the user before this config ever declared MCP servers) but no such
  // record does, so doctor leaves it entirely alone — no error, no drift, no
  // whole-file preservation message.
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  const userContent = `${JSON.stringify({ custom: 'user-owned' }, null, 2)}\n`

  writeText({ filePath: '/workspace/.cursor/mcp.json', text: userContent })
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  // No cursor-related judgement at all: the file is plainly the user's.
  expect(text).not.toContain('.cursor/mcp.json')
  expect(text).not.toContain('malformed')
  expect(text).not.toContain('overwrite')
  expect(fs.readFileSync('/workspace/.cursor/mcp.json', 'utf8')).toBe(
    userContent,
  )
})

test('doctor does not judge a user-owned .codex/config.toml with no owned-entry lock record', () => {
  // With Codex as an owned-entry surface, doctor only judges
  // `.codex/config.toml` when the lock carries an `mcp-entries:codex` record.
  // Here the file exists but no such record does (config edited without a
  // regenerate), so doctor leaves the file entirely alone — no error, no drift,
  // no whole-file preservation message.
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  const userContent = `[mcp_servers."docs"]
enabled = false
url = "https://mcp.example.com"
`

  fs.mkdirSync('/workspace/.codex', { recursive: true })
  writeText({
    filePath: '/workspace/.codex/config.toml',
    text: userContent,
  })
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      harnesses: { opencode: 'disabled', cursor: 'disabled', codex: 'enabled' },
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  // No codex-related judgement at all: the file is plainly the user's.
  expect(text).not.toContain('.codex/config.toml')
  expect(text).not.toContain('malformed')
  expect(text).not.toContain('overwrite')
  expect(fs.readFileSync('/workspace/.codex/config.toml', 'utf8')).toBe(
    userContent,
  )
})

test('doctor does not judge the content of user-owned mcpServers artifacts', () => {
  // Claude Code is owned-entries too: with no `mcp-entries:claude-code`
  // lock record, doctor leaves a hand-written .mcp.json entirely alone, the
  // same shape as the cursor and Codex user-owned cases above.
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  writeText({
    filePath: '/workspace/.mcp.json',
    text: '{"mcpServers":{"docs":{"args":[1]}}}\n',
  })
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      harnesses: {
        opencode: 'disabled',
        cursor: 'disabled',
        'claude-code': 'enabled',
      },
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  // No cursor-related judgement at all: the file is plainly the user's.
  expect(text).not.toContain('.mcp.json')
  // No lock record means the file is the user's; its content is not
  // Agentplan's to validate.
  expect(text).not.toContain('malformed')
})

test('doctor accepts valid user-owned local mcpServers command shapes', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  writeText({
    filePath: '/workspace/.mcp.json',
    text: `${JSON.stringify(
      {
        mcpServers: {
          docs: {
            command: 'node',
            args: ['scripts/mcp/docs.js', '--scope', 'support tickets'],
            env: { DOCS_TOKEN: '${DOCS_TOKEN}' },
          },
          filesystem: {
            command: 'npx',
            args: [
              '-y',
              '@modelcontextprotocol/server-filesystem',
              '/tmp/path with spaces',
            ],
          },
          noArgs: {
            command: 'node',
          },
        },
      },
      null,
      2,
    )}\n`,
  })
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      harnesses: {
        opencode: 'disabled',
        cursor: 'disabled',
        'claude-code': 'enabled',
      },
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  expect(text).not.toContain('malformed user-owned MCP artifact .mcp.json')
})

test('doctor accepts valid user-owned remote mcpServers URL and header shapes', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  writeText({
    filePath: '/workspace/.mcp.json',
    text: `${JSON.stringify(
      {
        mcpServers: {
          authenticated: {
            url: 'https://mcp.example.com/authenticated',
            headers: {
              Authorization: 'Bearer ${MCP_REMOTE_TOKEN}',
              'X-Workspace-Id': '${WORKSPACE_ID}',
            },
          },
          plain: {
            url: 'https://mcp.example.com/plain',
          },
        },
      },
      null,
      2,
    )}\n`,
  })
  writeJson({
    filePath: configPath,
    data: {
      $schema: './agentplan.schema.json',
      harnesses: {
        opencode: 'disabled',
        cursor: 'disabled',
        'claude-code': 'enabled',
      },
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  expect(text).not.toContain('malformed user-owned MCP artifact .mcp.json')
})

test.each(['enabled', 'disabled'])(
  'a claim at another path leaves the %s Claude skills link alone',
  (preference) => {
    const { configPath } = createAgentplanWorkspace({
      userConfig: {
        sources: { instructions: [] },
        harnesses: { 'claude-code': preference },
      },
    })
    const link = '/workspace/.claude/skills'
    const linkTarget = '../my-skills'
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync(linkTarget, link)
    generateToFs(configPath)

    const lockPath = '/workspace/agentplan.lock.json'
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
    lock.artifacts.push({
      id: 'skills-bridge:claude-code',
      kind: 'symlink',
      path: '.other/skills',
      linkTarget,
    })
    writeJson({ filePath: lockPath, data: lock })

    if (preference === 'enabled') {
      expect(runVerify(configPath).diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'bridge-skills-occupied',
          source: '.claude/skills',
        }),
      )
    }
    const result = generate({ configPath })
    expect(
      result.diagnostics.some((d) => d.code === 'bridge-skills-occupied'),
    ).toBe(preference === 'enabled')
    executeGenerateResult(configPath, result)
    expect(fs.readlinkSync(link)).toBe(linkTarget)
  },
)

test('doctor reports a skills folder occupying the bridge path instead of calling it missing', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      harnesses: { 'claude-code': 'enabled' },
    },
  })

  fs.mkdirSync('/workspace/.claude/skills/installed-skill', { recursive: true })

  const { diagnostics: diags } = runVerify(configPath)
  const codes = diags
    .filter((d) => d.source === '.claude/skills')
    .map((d) => d.code)

  expect(codes).toContain('bridge-skills-occupied')
  expect(codes).not.toContain('bridge-skills-missing')
})

test('doctor reports owned artifacts from every surface through one ledger', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      harnesses: { 'claude-code': 'enabled' },
    },
  })

  generateToFs(configPath)

  // A removed bridge symlink and an edited instruction copy are different
  // surfaces and proof kinds; both are judged by the same ledger check.
  fs.unlinkSync('/workspace/.claude/skills')
  fs.writeFileSync(
    '/workspace/CLAUDE.md',
    `${fs.readFileSync('/workspace/CLAUDE.md', 'utf8')}\nedited\n`,
  )

  const { status, diagnostics: diags } = runVerify(configPath)

  expect(status).toBe(1)
  expect(
    diags.find(
      (d) =>
        d.code === 'owned-artifact-missing' && d.source === '.claude/skills',
    ),
  ).toBeDefined()
  expect(
    diags.find(
      (d) => d.code === 'owned-artifact-drifted' && d.source === 'CLAUDE.md',
    ),
  ).toBeDefined()
})

test('doctor fails on a lock a newer agentplan wrote and points at an upgrade', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  writeJson({
    filePath: '/workspace/agentplan.lock.json',
    data: { ...lock, schemaVersion: 99 },
  })

  const { status, diagnostics: diags } = runVerify(configPath)

  expect(status).toBe(1)
  expect(diags.find((d) => d.code === 'lock-schema-version')).toMatchObject({
    severity: 'error',
    summary:
      'agentplan.lock.json has schemaVersion 99 from a newer agentplan (this version writes 2)',
    fix: { kind: 'run', command: 'agentplan update' },
  })
})

test.each([
  ['artifacts that are not an array', { artifacts: 'bad' }],
  ['no schemaVersion', { schemaVersion: undefined }],
  ['a non-numeric schemaVersion', { schemaVersion: '2' }],
])(
  'doctor fails on a lock with %s, as every other command does',
  (_label, change) => {
    const { configPath } = createAgentplanWorkspace()

    generateToFs(configPath)

    const lock = JSON.parse(
      fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
    )

    writeJson({
      filePath: '/workspace/agentplan.lock.json',
      data: { ...lock, ...change },
    })

    const { status, diagnostics: diags } = runVerify(configPath)

    expect(status).toBe(1)
    expect(
      diags.filter((d) => d.code.startsWith('lock-')).map((d) => d.code),
    ).toEqual(['lock-unreadable'])
    expect(
      cleanWorkspace({ configPath: '/workspace/agentplan.jsonc' }).status,
    ).toBe('lock-unreadable')
  },
)

test('doctor names a 1.x lock, ignores its records and points at generate without failing', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  // A record for a file that is gone would be a missing managed artifact
  // under a lock this version wrote.
  writeJson({
    filePath: '/workspace/agentplan.lock.json',
    data: {
      ...lock,
      schemaVersion: 1,
      harnesses: {},
      artifacts: [
        ...lock.artifacts,
        {
          id: 'custom-agent:claude-code:gone',
          path: '.claude/agents/gone.md',
          kind: 'file',
          contentHash: 'abc',
        },
      ],
    },
  })

  const { status, diagnostics: diags } = runVerify(configPath)
  const finding = diags.find((d) => d.code === 'lock-schema-version')

  expect(status).toBe(0)
  expect(diags.map((d) => d.code)).not.toContain('owned-artifact-missing')
  expect(buildDoctorReport(configPath, diags).artifacts).toEqual([])
  expect(finding).toMatchObject({
    severity: 'warning',
    summary:
      'agentplan.lock.json has schemaVersion 1 from an older agentplan (this version writes 2); ignoring its ownership records until agentplan generate rewrites it',
    detail: expect.stringContaining(
      'generate takes over every file, link, skill package, MCP entry and settings key the agentplan 1.x lock records',
    ),
    fix: { kind: 'run', command: 'agentplan generate' },
  })
})

test('doctor reports stale instruction copies when the config moved on', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      harnesses: { 'claude-code': 'enabled' },
    },
    sourceFiles: { 'doc.md': '# One' },
  })

  generateToFs(configPath)

  // The source changes after generation: the copy on disk still matches the
  // ledger (not user-edited), but no longer matches what the config produces.
  fs.writeFileSync('/workspace/doc.md', '# Two\n')

  const { status, diagnostics: diags } = runVerify(configPath)

  expect(status).toBe(1)
  expect(
    diags.find(
      (d) => d.code === 'owned-artifact-stale' && d.source === 'CLAUDE.md',
    ),
  ).toBeDefined()
})

test('doctor compares a targeted bridge against its own composition', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      sources: {
        instructions: [
          'base.md',
          { include: 'claude-overlay.md', harnesses: ['claude-code'] },
        ],
      },
      harnesses: { 'claude-code': 'enabled' },
    },
    sourceFiles: {
      'base.md': '# Base',
      'claude-overlay.md': '# Claude only',
    },
  })

  generateToFs(configPath)

  expect(runVerify(configPath)).toMatchObject({ status: 0, diagnostics: [] })

  fs.writeFileSync('/workspace/claude-overlay.md', '# Changed Claude only\n')
  const { diagnostics: diags } = runVerify(configPath)

  expect(
    diags.find(
      (d) => d.code === 'owned-artifact-stale' && d.source === 'CLAUDE.md',
    ),
  ).toBeDefined()
})

test('doctor flags a detected harness whose primary config path has moved', () => {
  // Claude Code declares two config paths: `.claude` (primary dir) and
  // `.claude.json` (secondary settings file). Detection fires on either. Here
  // only the secondary exists, so the harness registers as installed while the
  // primary location agentplan assumes is gone: the adapter's hardcoded path
  // looks stale and doctor warns without failing.
  fs.writeFileSync('/home/agent/.claude.json', '{}')

  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  generateToFs(configPath)

  const { status, diagnostics: diags } = runVerify(configPath)

  const stale = diags.find((d) => d.code === 'harness-config-path-stale')

  expect(stale).toBeDefined()
  expect(stale?.severity).toBe('warning')
  expect(stale?.source).toBe('~/.claude')
  // The fix is a step the user can take, never an edit to agentplan itself.
  expect(stale?.fix).toEqual({
    kind: 'note',
    text: 'Set harnesses.claude-code to "enabled" or "disabled" in agentplan.jsonc so generate does not depend on detection. If Claude Code now keeps its config elsewhere, report the new location at https://github.com/getcircuit/agentplan/issues.',
  })
  // A warning, not an error: the run still succeeds.
  expect(status).toBe(0)
})

test('doctor stays quiet when a detected harness has its primary config path', () => {
  // With the primary `.claude` dir present, Claude Code is detected through the
  // path agentplan assumes, so nothing is stale.
  fs.mkdirSync('/home/agent/.claude', { recursive: true })
  fs.writeFileSync('/home/agent/.claude.json', '{}')

  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  generateToFs(configPath)

  const { diagnostics: diags } = runVerify(configPath)

  expect(
    diags.find((d) => d.code === 'harness-config-path-stale'),
  ).toBeUndefined()
})

test('doctor does not flag a single-config-path harness as stale', () => {
  // A harness with one declared config path is detected exactly when that path
  // exists, so it can never be "detected but primary-path-absent". opencode
  // (the default-detected harness) declares only `.config/opencode`.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  generateToFs(configPath)

  const { diagnostics: diags } = runVerify(configPath)

  expect(
    diags.find((d) => d.code === 'harness-config-path-stale'),
  ).toBeUndefined()
})
