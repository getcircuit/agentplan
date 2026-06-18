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
  // silently honoring a stale gate.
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
