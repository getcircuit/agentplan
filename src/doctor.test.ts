import fs from 'node:fs'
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
  // tests exercising its owned-entry MCP lifecycle can omit an explicit targets
  // gate. `.config/opencode` still marks opencode as a detected universal agent.
  // Every MCP surface (opencode, claudeCode, codex, cursor, junie, gemini,
  // copilot) owns its entries inside a user-owned file rather than the whole
  // file now (design-04).
  fs.mkdirSync('/home/agent/.cursor', { recursive: true })
  fs.mkdirSync('/home/agent/.config/opencode', { recursive: true })
})

import { generate } from './generate.ts'
import { doctor } from './doctor.ts'
import { hashText } from './validation.ts'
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

test('array extends passes doctor and resolves inherited config from both bases', () => {
  // `extends` accepts a list of base configs merged in order. Doctor must accept
  // the array shape and resolve targets/sources from every base, not just one.
  writeJson({
    data: { sources: { instructions: ['a.md'] } },
    filePath: '/workspace/.workspace/a.json',
  })
  writeJson({
    data: {
      sources: { instructions: ['b.md'] },
      targets: { claudeCode: 'enabled' },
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

  // The array shape is valid and the per-target gate from base b resolves, so
  // doctor reports no errors.
  const { status, messages } = runVerify(configPath)

  expect(messages.join('\n')).not.toContain('must be a string')
  expect(status).toBe(0)
})

test('doctor reports invalid inherited targeted instructions as config errors', () => {
  writeJson({
    data: {
      sources: {
        instructions: [{ include: 'claude.md', targets: ['claudeCode'] }],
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
        instructions: [{ include: 'claude.md', targets: ['codex'] }],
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

test('unknown config keys do not hide a source-output overlap', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      futureKey: true,
      sources: { instructions: ['AGENTS.md'] },
    },
  })

  const { diagnostics } = runVerify(configPath)

  expect(diagnostics.some((d) => d.code === 'source-output-overlap')).toBe(true)
  expect(diagnostics.some((d) => d.code === 'mcp-config-invalid')).toBe(false)
})

test('doctor reports one diagnostic for one malformed targeted user entry', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      sources: {
        instructions: [{ include: 'codex.md', targets: ['codex'] }],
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

test('doctor fails when config has unknown keys', () => {
  // Generate tolerates an unknown key (it shape-validates but does not reject
  // unknown top-level keys, so a forward/legacy key never bricks generation);
  // doctor is the surface that flags it.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      unknownKey: true,
    } as Record<string, unknown>,
  })

  generateToFs(configPath)

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain('unknown key')
})

test('doctor accepts the forward-compat mcp config key', () => {
  // Newer agentplan versions declare MCP servers under 'mcp' in the shared,
  // per-checkout agentplan.jsonc. Switching back to this version must not
  // hard-fail verify on a key the user cannot regenerate away.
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

test('doctor rejects the v1 root harnesses key as unknown', () => {
  // v2 unifies the bridge gate and the MCP gate under the root "targets" map.
  // The old root "harnesses" gate has no v2 meaning, so it is not in the
  // allowed key set and verify reports it as an unknown key rather than
  // silently honoring a stale gate. Generate tolerates the stale key, so this
  // pre-generates and then doctor flags it.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      harnesses: { claude: true },
    } as Record<string, unknown>,
  })

  generateToFs(configPath)

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain('unknown key: harnesses')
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
  expect(messages.join('\n')).toContain('diverged managed artifact AGENTS.md')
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
  // Cursor owns its `docs` entry inside a user-owned .cursor/mcp.json
  // (design-04): once the file is deleted outright, doctor cannot read the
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

test('doctor reports diverged managed MCP artifacts', () => {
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
  // intact"), never lock-vs-live-config (design-04: "doctor reports drift per
  // entry" means a user edit, not a config edit). The on-disk `docs` entry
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
      targets: { opencode: 'disabled', cursor: 'disabled', junie: 'enabled' },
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
  // Cursor is owned-entries (design-04): an unparseable .cursor/mcp.json makes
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
  // Codex manages `.codex/config.toml` as owned entries (design-04), so a
  // user-edited managed entry is a per-entry DRIFT (preserved as the user's),
  // never a whole-file "malformed managed artifact" error.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      targets: { opencode: 'disabled', cursor: 'disabled', codex: 'enabled' },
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
  // surface (design-04), doctor only judges .cursor/mcp.json when the lock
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
  // With Codex as an owned-entry surface (design-04), doctor only judges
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
      targets: { opencode: 'disabled', cursor: 'disabled', codex: 'enabled' },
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

test('doctor ignores hashless stale MCP lock entries for missing artifacts', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  lock.mcp = {
    targets: [
      {
        targetId: 'opencode',
        artifactPath: 'opencode.json',
      },
    ],
    servers: [],
  }
  writeJson({
    filePath: '/workspace/agentplan.lock.json',
    data: lock,
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  expect(text).not.toContain('missing managed MCP artifact opencode.json')
})

test('doctor does not judge the content of user-owned mcpServers artifacts', () => {
  // Claude Code is owned-entries too (design-04): with no `mcp-entries:claudeCode`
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
      targets: {
        opencode: 'disabled',
        cursor: 'disabled',
        claudeCode: 'enabled',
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
      targets: {
        opencode: 'disabled',
        cursor: 'disabled',
        claudeCode: 'enabled',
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
      targets: {
        opencode: 'disabled',
        cursor: 'disabled',
        claudeCode: 'enabled',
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

test('doctor reports owned artifacts from every surface through one ledger', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      targets: { claudeCode: 'enabled' },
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
      (d) => d.code === 'owned-artifact-diverged' && d.source === 'CLAUDE.md',
    ),
  ).toBeDefined()
})

test('doctor warns when a lock-owned MCP artifact exists at an orphaned (relocated) path', () => {
  // Every registered MCP surface owns entries, not whole files, now
  // (design-04): a legacy `mcp.targets[]` record for one of THEM (e.g.
  // `cursor`) is no longer read as whole-file ownership at all — it is
  // excluded up front by readUnifiedMcpOwnership and instead flows through
  // the owned-entry migration path, which adopts it silently with no
  // "orphaned path" warning (see src/mcp/targets.ts's
  // OWNED_ENTRY_MCP_TARGET_IDS exclusion). The whole-file "relocated path"
  // scenario this test covers can only still arise for a surface id that no
  // longer exists in the registry at all — e.g. one retired in a past
  // agentplan version. That is what this fixture simulates.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: { docs: { command: 'node' } },
    },
  })

  generateToFs(configPath)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  // A legacy mcp.targets[] entry for a surface id no longer in the registry,
  // pointing at the path that surface used to write. splitMcpOwnership
  // classifies any unrecognized surface id as orphaned cleanup.
  const staleContent = '{"mcpServers":{"docs":{"command":"node"}}}\n'
  const relocatedLock = {
    ...lock,
    mcp: {
      targets: [
        {
          targetId: 'retiredSurface',
          artifactPath: 'old-retired-mcp.json',
          contentHash: hashText(staleContent),
        },
      ],
    },
  }

  writeJson({ filePath: '/workspace/agentplan.lock.json', data: relocatedLock })

  // Put the stale file at the old path with matching content.
  writeText({ filePath: '/workspace/old-retired-mcp.json', text: staleContent })

  const { status, diagnostics: diags } = runVerify(configPath)

  // Doctor must warn (not error) about the stale orphaned artifact.
  expect(status).toBe(0)
  const finding = diags.find((d) => d.code === 'mcp-stale-orphaned-artifact')

  expect(finding).toBeDefined()
  expect(finding?.severity).toBe('warning')
  expect(finding?.source).toBe('old-retired-mcp.json')
  expect(finding?.fix).toEqual({ kind: 'run', command: 'agentplan generate' })
})

test('doctor warns (not errors) on a foreign lock schemaVersion, treating it as stale', () => {
  // A lock a newer agentplan wrote (a future schemaVersion bump) must not hard-
  // fail an older checkout's doctor: agentplan.jsonc and its lock are per-checkout
  // state shared across branch switches. Warn and point at regenerate, exit 0,
  // matching the documented round-trip-green policy.
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  writeJson({
    filePath: '/workspace/agentplan.lock.json',
    data: { ...lock, schemaVersion: 2 },
  })

  const { status, diagnostics: diags } = runVerify(configPath)

  expect(status).toBe(0)
  const finding = diags.find((d) => d.code === 'lock-schema-version')

  expect(finding?.severity).toBe('warning')
  expect(finding?.fix).toEqual({ kind: 'run', command: 'agentplan generate' })
})

test('doctor does not report an orphaned MCP artifact whose file is missing', () => {
  // Same retired-surface-id fixture as the positive case above: a real
  // registered surface (cursor) no longer produces this scenario at all
  // (design-04's owned-entry migration adopts it silently instead).
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: { docs: { command: 'node' } },
    },
  })

  generateToFs(configPath)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  const relocatedLock = {
    ...lock,
    mcp: {
      targets: [
        {
          targetId: 'retiredSurface',
          artifactPath: 'old-retired-mcp.json',
          contentHash: hashText('{"mcpServers":{"docs":{"command":"node"}}}\n'),
        },
      ],
    },
  }

  writeJson({ filePath: '/workspace/agentplan.lock.json', data: relocatedLock })

  // The old file does NOT exist on disk; nothing to report.
  const { status, diagnostics: diags } = runVerify(configPath)

  expect(status).toBe(0)
  expect(
    diags.find((d) => d.code === 'mcp-stale-orphaned-artifact'),
  ).toBeUndefined()
})

test('doctor does not report an orphaned MCP artifact whose content has drifted', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: { docs: { command: 'node' } },
    },
  })

  generateToFs(configPath)

  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  const relocatedLock = {
    ...lock,
    mcp: {
      targets: [
        {
          targetId: 'retiredSurface',
          artifactPath: 'old-retired-mcp.json',
          contentHash: hashText('{"mcpServers":{"docs":{"command":"node"}}}\n'),
        },
      ],
    },
  }

  writeJson({ filePath: '/workspace/agentplan.lock.json', data: relocatedLock })

  // File exists at the old path but its content differs from the recorded hash;
  // Agentplan no longer owns it, so nothing to report.
  writeText({
    filePath: '/workspace/old-retired-mcp.json',
    text: '{"user":"edited"}\n',
  })

  const { status, diagnostics: diags } = runVerify(configPath)

  expect(status).toBe(0)
  expect(
    diags.find((d) => d.code === 'mcp-stale-orphaned-artifact'),
  ).toBeUndefined()
})

test('doctor reports stale instruction copies when the config moved on', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      targets: { claudeCode: 'enabled' },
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
          { include: 'claude-overlay.md', targets: ['claudeCode'] },
        ],
      },
      targets: { claudeCode: 'enabled' },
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
