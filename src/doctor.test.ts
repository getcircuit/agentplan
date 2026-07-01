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
  // Default fake home carries the opencode marker so detection-defaulted MCP
  // targets behave as the historical "opencode default-enabled" tests expect.
  fs.mkdirSync('/home/agent/.config/opencode', { recursive: true })
})

import { generate } from './generate.ts'
import { doctor } from './doctor.ts'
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
    filePath: '/workspace/.acme-workspace/a.json',
  })
  writeJson({
    data: {
      sources: { instructions: ['b.md'] },
      targets: { claudeCode: 'enabled' },
    },
    filePath: '/workspace/.acme-workspace/b.json',
  })
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      extends: ['.acme-workspace/a.json', '.acme-workspace/b.json'],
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

test('doctor fails when AGENTS.md has wrong header', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.writeFileSync('/workspace/AGENTS.md', '# Not generated\nCustom content')

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain('not a generated file')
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
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  fs.unlinkSync('/workspace/opencode.json')

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain(
    'missing managed MCP artifact opencode.json',
  )
})

test('doctor reports diverged managed MCP artifacts', () => {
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
    filePath: '/workspace/opencode.json',
    text: '{"theme":"manual"}\n',
  })

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain(
    'diverged managed MCP artifact opencode.json',
  )
})

test('doctor warns for preserved user-owned MCP artifacts without suggesting overwrite', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  writeText({
    filePath: '/workspace/opencode.json',
    text: '{"theme":"user"}\n',
  })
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
  expect(text).toContain('user-owned MCP artifact preserved: opencode.json')
  expect(text).not.toContain('overwrite')
})

test('doctor reports stale managed MCP artifacts after config changes', () => {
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

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain(
    'stale managed MCP artifact opencode.json',
  )
})

test('doctor reports stale managed MCP artifacts after MCP removal', () => {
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

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain(
    'stale managed MCP artifact opencode.json',
  )
})

test('doctor passes for a managed junie MCP artifact', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      targets: { opencode: 'disabled', junie: 'enabled' },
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

test('doctor reports malformed managed opencode artifacts', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  writeText({ filePath: '/workspace/opencode.json', text: '{ not json' })

  const { status, messages } = runVerify(configPath)

  expect(status).toBe(1)
  expect(messages.join('\n')).toContain(
    'malformed managed MCP artifact opencode.json',
  )
})

test('doctor reports malformed managed Codex TOML artifacts', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      targets: { opencode: 'disabled', codex: 'enabled' },
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  const malformedContent = `[mcp_servers."docs"]
args = [1]
`

  writeText({
    filePath: '/workspace/.codex/config.toml',
    text: malformedContent,
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(1)
  expect(text).toContain('diverged managed MCP artifact .codex/config.toml')
  expect(text).toContain('malformed managed MCP artifact .codex/config.toml')
  expect(text).toContain('line 2: array must contain only strings')
  expect(fs.readFileSync('/workspace/.codex/config.toml', 'utf8')).toBe(
    malformedContent,
  )
})

test('doctor preserves truncated managed opencode artifacts', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  const truncatedContent = '{ "mcp": '

  writeText({ filePath: '/workspace/opencode.json', text: truncatedContent })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(1)
  expect(text).toContain('diverged managed MCP artifact opencode.json')
  expect(text).toContain('malformed managed MCP artifact opencode.json')
  expect(fs.readFileSync('/workspace/opencode.json', 'utf8')).toBe(
    truncatedContent,
  )
})

test('doctor reports unreadable managed opencode artifacts without changing them', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  generateToFs(configPath)
  const originalContent = fs.readFileSync('/workspace/opencode.json', 'utf8')

  fs.chmodSync('/workspace/opencode.json', 0o000)

  const { status, messages } = runVerify(configPath)

  fs.chmodSync('/workspace/opencode.json', 0o644)
  const text = messages.join('\n')

  expect(status).toBe(1)
  expect(text).toContain('diverged managed MCP artifact opencode.json')
  expect(text).toContain('malformed managed MCP artifact opencode.json')
  expect(text).toContain('cannot read:')
  expect(fs.readFileSync('/workspace/opencode.json', 'utf8')).toBe(
    originalContent,
  )
})

test('doctor does not judge the content of user-owned opencode artifacts', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  const userContent = `${JSON.stringify(
    {
      $schema: 'https://opencode.ai/config.json',
      mcp: { docs: { command: [] } },
    },
    null,
    2,
  )}\n`

  writeText({ filePath: '/workspace/opencode.json', text: userContent })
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
  expect(text).toContain('user-owned MCP artifact preserved: opencode.json')
  // The file has no lock record, so Agentplan does not own it and must not
  // judge its content: that produced false "malformed" warnings for valid
  // hand-written configs that merely differ from the managed output subset.
  expect(text).not.toContain('malformed')
  expect(text).not.toContain('overwrite')
  expect(fs.readFileSync('/workspace/opencode.json', 'utf8')).toBe(userContent)
})

test('doctor does not judge the content of user-owned Codex TOML artifacts', () => {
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
      targets: { opencode: 'disabled', codex: 'enabled' },
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  expect(text).toContain(
    'user-owned MCP artifact preserved: .codex/config.toml',
  )
  // A hand-written Codex config legitimately contains shapes the managed
  // subset parser rejects (unquoted table keys, other Codex settings). With
  // no lock record, the file is not Agentplan's to validate.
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
      targets: { opencode: 'disabled', claudeCode: 'enabled' },
      mcp: {
        docs: { command: 'node' },
      },
    },
  })

  const { status, messages } = runVerify(configPath)
  const text = messages.join('\n')

  expect(status).toBe(0)
  expect(text).toContain('user-owned MCP artifact preserved: .mcp.json')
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
      targets: { opencode: 'disabled', claudeCode: 'enabled' },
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
              'X-Acme-Workspace': '${WORKSPACE_ID}',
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
      targets: { opencode: 'disabled', claudeCode: 'enabled' },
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
  // Generate so opencode.json is written with a real content hash in the lock.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      mcp: { docs: { command: 'node' } },
    },
  })

  generateToFs(configPath)

  // Read the generated opencode.json and its lock entry.
  const staleContent = fs.readFileSync('/workspace/opencode.json', 'utf8')
  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  // Simulate relocation: replace the unified mcp: ledger entry with a legacy
  // mcp.targets[] entry pointing to 'old-opencode.json'. The generator's
  // splitMcpOwnership will classify it as orphaned because the surface
  // registry says the current path is 'opencode.json', not 'old-opencode.json'.
  const mcpEntry = (
    lock.artifacts as Array<{ id: string; contentHash?: string }>
  ).find((entry) => entry.id === 'mcp:opencode')

  const recordedHash = mcpEntry?.contentHash
  const relocatedLock = {
    ...lock,
    artifacts: (lock.artifacts as Array<{ id: string }>).filter(
      (entry) => entry.id !== 'mcp:opencode',
    ),
    mcp: {
      targets: [
        {
          targetId: 'opencode',
          artifactPath: 'old-opencode.json',
          contentHash: recordedHash,
        },
      ],
    },
  }

  writeJson({ filePath: '/workspace/agentplan.lock.json', data: relocatedLock })

  // Put the stale file at the old path with matching content.
  writeText({ filePath: '/workspace/old-opencode.json', text: staleContent })

  const { status, diagnostics: diags } = runVerify(configPath)

  // Doctor must warn (not error) about the stale orphaned artifact.
  expect(status).toBe(0)
  const finding = diags.find((d) => d.code === 'mcp-stale-orphaned-artifact')

  expect(finding).toBeDefined()
  expect(finding?.severity).toBe('warning')
  expect(finding?.source).toBe('old-opencode.json')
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

  const mcpEntry = (
    lock.artifacts as Array<{ id: string; contentHash?: string }>
  ).find((entry) => entry.id === 'mcp:opencode')

  const relocatedLock = {
    ...lock,
    artifacts: (lock.artifacts as Array<{ id: string }>).filter(
      (entry) => entry.id !== 'mcp:opencode',
    ),
    mcp: {
      targets: [
        {
          targetId: 'opencode',
          artifactPath: 'old-opencode.json',
          contentHash: mcpEntry?.contentHash,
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

  const mcpEntry = (
    lock.artifacts as Array<{ id: string; contentHash?: string }>
  ).find((entry) => entry.id === 'mcp:opencode')

  const relocatedLock = {
    ...lock,
    artifacts: (lock.artifacts as Array<{ id: string }>).filter(
      (entry) => entry.id !== 'mcp:opencode',
    ),
    mcp: {
      targets: [
        {
          targetId: 'opencode',
          artifactPath: 'old-opencode.json',
          contentHash: mcpEntry?.contentHash,
        },
      ],
    },
  }

  writeJson({ filePath: '/workspace/agentplan.lock.json', data: relocatedLock })

  // File exists at the old path but its content differs from the recorded hash;
  // Agentplan no longer owns it, so nothing to report.
  writeText({
    filePath: '/workspace/old-opencode.json',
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
