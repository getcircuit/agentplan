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
import { list } from './list.ts'
import { doctor } from './doctor.ts'
import {
  createAgentplanWorkspace,
  executeGenerateResult,
} from '#test/utils/agentplan-fixtures.ts'

const documentedLocalExample = {
  mcp: {
    docs: {
      command: 'node',
      args: ['scripts/mcp/docs-server.js'],
    },
  },
}

const documentedRemoteExample = {
  mcp: {
    github: {
      url: 'https://api.githubcopilot.com/mcp/',
      headers: {
        Authorization: 'Bearer ${GITHUB_TOKEN}',
      },
    },
  },
}

const documentedDisabledExample = {
  mcp: {
    github: {
      enabled: false,
    },
  },
}

const documentedMultiTargetExample = {
  targets: {
    claudeCode: 'enabled',
    junie: 'enabled',
  },
  mcp: {
    docs: {
      command: 'node',
      args: ['scripts/mcp/docs-server.js'],
    },
  },
}

const documentedCodexExample = {
  targets: {
    opencode: 'disabled',
    codex: 'enabled',
  },
  mcp: {
    'local-docs': {
      command: 'node',
      args: ['scripts/mcp/local-docs.js'],
      cwd: '.',
      env: {
        DOCS_TOKEN: '${DOCS_TOKEN}',
      },
      timeoutMs: 5000,
    },
    github: {
      url: 'https://api.githubcopilot.com/mcp/',
      headers: {
        'X-Acme-Workspace': '${WORKSPACE_ID}',
      },
      oauth: {
        scopes: ['repo'],
        resource: 'https://api.githubcopilot.com',
      },
    },
    'disabled-upstream': {
      enabled: false,
    },
  },
}

const documentedCursorExample = {
  targets: {
    opencode: 'disabled',
    cursor: 'enabled',
  },
  mcp: {
    'local-docs': {
      command: 'node',
      args: ['scripts/mcp/local-docs.js'],
      env: {
        DOCS_TOKEN: '${DOCS_TOKEN}',
      },
    },
    search: {
      url: 'https://mcp.example.com/search',
      headers: {
        'X-Acme-Workspace': '${WORKSPACE_ID}',
      },
    },
    'disabled-upstream': {
      enabled: false,
    },
  },
}

const documentedJunieExample = {
  targets: {
    opencode: 'disabled',
    junie: 'enabled',
  },
  mcp: {
    'local-docs': {
      command: 'node',
      args: ['scripts/mcp/local-docs.js'],
      env: {
        DOCS_TOKEN: '${DOCS_TOKEN}',
      },
    },
    search: {
      url: 'https://mcp.example.com/search',
      headers: {
        'X-Acme-Workspace': '${WORKSPACE_ID}',
      },
    },
    'disabled-upstream': {
      enabled: false,
    },
  },
}

const documentedGeminiExample = {
  targets: {
    opencode: 'disabled',
    gemini: 'enabled',
  },
  mcp: {
    'local-docs': {
      command: 'node',
      args: ['scripts/mcp/local-docs.js'],
      env: {
        DOCS_TOKEN: '${DOCS_TOKEN}',
      },
    },
    search: {
      url: 'https://mcp.example.com/search',
      headers: {
        'X-Acme-Workspace': '${WORKSPACE_ID}',
      },
    },
    'disabled-upstream': {
      enabled: false,
    },
  },
}

function generateExample(userConfig: Record<string, unknown>) {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      targets: {},
      skills: {},
      ...userConfig,
    },
  })

  const result = generate({ configPath })

  executeGenerateResult(configPath, result)

  return { configPath, result }
}

test('documented local MCP example materializes to opencode command arrays', () => {
  // opencode owns its server entries inside opencode.json (design-04): generate
  // creates the file through the owned-entry path, splicing in the managed `mcp`
  // container plus opencode's `$schema` birth scaffolding. The per-server value is
  // byte-identical to what the old whole-file renderer emitted, so the documented
  // command-array shape still holds.
  const { configPath } = generateExample(documentedLocalExample)

  const opencode = JSON.parse(
    fs.readFileSync('/workspace/opencode.json', 'utf8'),
  )

  expect(opencode).toEqual({
    $schema: 'https://opencode.ai/config.json',
    mcp: {
      docs: {
        type: 'local',
        command: ['node', 'scripts/mcp/docs-server.js'],
        enabled: true,
      },
    },
  })
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
    ),
  ).toEqual([])
})

test('documented remote MCP example preserves headers in opencode output', () => {
  const { configPath } = generateExample(documentedRemoteExample)

  const opencode = JSON.parse(
    fs.readFileSync('/workspace/opencode.json', 'utf8'),
  )

  expect(opencode.mcp.github).toEqual({
    type: 'remote',
    url: 'https://api.githubcopilot.com/mcp/',
    headers: {
      Authorization: 'Bearer ${GITHUB_TOKEN}',
    },
    enabled: true,
  })
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
    ),
  ).toEqual([])
})

test('documented disabled MCP example emits pure opencode disabled stubs', () => {
  // opencode persists disablement, so a disabled server maps to `{ enabled: false }`
  // and is upserted into the owned `mcp` container (design-04) exactly as the old
  // whole-file renderer wrote it. The list projection now reflects only whole-file
  // targets, so opencode's per-entry materialization no longer surfaces there.
  const { configPath } = generateExample(documentedDisabledExample)

  const opencode = JSON.parse(
    fs.readFileSync('/workspace/opencode.json', 'utf8'),
  )

  expect(opencode.mcp.github).toEqual({ enabled: false })
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
    ),
  ).toEqual([])
})

test('documented multi-target MCP example materializes supported targets', () => {
  const { configPath, result } = generateExample(documentedMultiTargetExample)

  // Every MCP surface is owned-entries now (design-04): the whole-file plan is
  // empty and claudeCode/junie materialize through the owned-entry path, just
  // like opencode. The enabled gates and per-file operations carry the plan.
  expect(result.mcpPlan.targets).toEqual([])
  expect(result.enabledTargets.has('claudeCode')).toBe(true)
  expect(result.enabledTargets.has('junie')).toBe(true)
  const mcpSurfacePlan = result.surfacePlans.find(
    (plan) => plan.surfaceId === 'mcp',
  )
  for (const ledgerId of [
    'mcp-entries:claudeCode',
    'mcp-entries:junie',
    'mcp-entries:opencode',
  ]) {
    expect(mcpSurfacePlan?.ownedEntryOperations).toContainEqual(
      expect.objectContaining({
        ledgerId,
        desiredEntries: [
          expect.objectContaining({ name: 'docs', removed: false }),
        ],
      }),
    )
  }
  // opencode.json is still created, now via the owned-entry path: it carries the
  // opencode `$schema` and the managed `mcp` container with the documented server.
  expect(
    JSON.parse(fs.readFileSync('/workspace/opencode.json', 'utf8')),
  ).toEqual({
    $schema: 'https://opencode.ai/config.json',
    mcp: {
      docs: {
        type: 'local',
        command: ['node', 'scripts/mcp/docs-server.js'],
        enabled: true,
      },
    },
  })
  expect(JSON.parse(fs.readFileSync('/workspace/.mcp.json', 'utf8'))).toEqual({
    mcpServers: {
      docs: { command: 'node', args: ['scripts/mcp/docs-server.js'] },
    },
  })
  expect(
    JSON.parse(fs.readFileSync('/workspace/.junie/mcp/mcp.json', 'utf8')),
  ).toEqual({
    mcpServers: {
      docs: { command: 'node', args: ['scripts/mcp/docs-server.js'] },
    },
  })
  // The list projection: no whole-file target rows exist; the three enabled
  // owned-entry surfaces appear as desired/materialized targets and their
  // managed server entries as per-file rows.
  const listed = list({ configPath })
  expect(listed?.mcp.targets).toEqual([])
  expect(listed?.mcp.materializedTargets).toEqual(
    expect.arrayContaining(['claudeCode', 'junie', 'opencode']),
  )
  expect(listed?.managedEntries).toEqual([
    { file: '.junie/mcp/mcp.json', name: 'docs' },
    { file: '.mcp.json', name: 'docs' },
    { file: 'opencode.json', name: 'docs' },
  ])

  const verification = doctor({ configPath })

  expect(
    verification.diagnostics.filter((d) => d.severity === 'error'),
  ).toEqual([])
  expect(
    verification.diagnostics
      .filter((d) => d.severity === 'warning')
      .filter((d) => d.code !== 'no-instruction-sources'),
  ).toEqual([])
})

test('Claude Code materializes a remote server as a type http entry', () => {
  const { configPath } = generateExample({
    targets: { opencode: 'disabled', claudeCode: 'enabled' },
    mcp: {
      figma: {
        url: 'https://mcp.figma.com/mcp',
        headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
      },
    },
  })

  expect(JSON.parse(fs.readFileSync('/workspace/.mcp.json', 'utf8'))).toEqual({
    mcpServers: {
      figma: {
        type: 'http',
        url: 'https://mcp.figma.com/mcp',
        headers: { Authorization: 'Bearer ${FIGMA_TOKEN}' },
      },
    },
  })
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
    ),
  ).toEqual([])
})

test('documented Codex MCP example materializes TOML with disabled entries', () => {
  const { configPath } = generateExample(documentedCodexExample)

  expect(fs.existsSync('/workspace/opencode.json')).toBe(false)
  expect(fs.readFileSync('/workspace/.codex/config.toml', 'utf8')).toBe(
    `[mcp_servers."disabled-upstream"]
enabled = false

[mcp_servers."github"]
url = "https://api.githubcopilot.com/mcp/"
enabled = true
scopes = ["repo"]
oauth_resource = "https://api.githubcopilot.com"

[mcp_servers."github".http_headers]
X-Acme-Workspace = "\${WORKSPACE_ID}"

[mcp_servers."local-docs"]
command = "node"
args = ["scripts/mcp/local-docs.js"]
cwd = "."
enabled = true
startup_timeout_ms = 5000

[mcp_servers."local-docs".env]
DOCS_TOKEN = "\${DOCS_TOKEN}"
`,
  )
  // Codex manages `.codex/config.toml` as owned entries (design-04): it is not a
  // whole-file artifact, but it IS an owned-entry target, so it appears in the
  // desired/materialized target projections and its servers surface as per-entry
  // `managedEntries` rows.
  const listed = list({ configPath })
  expect(listed?.mcp).toMatchObject({
    desiredTargets: ['codex'],
    materializedTargets: ['codex'],
    skippedUserOwnedArtifacts: [],
    staleManagedArtifacts: [],
  })
  expect(listed?.managedEntries).toEqual([
    { file: '.codex/config.toml', name: 'disabled-upstream' },
    { file: '.codex/config.toml', name: 'github' },
    { file: '.codex/config.toml', name: 'local-docs' },
  ])
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) =>
        diagnostic.code !== 'no-instruction-sources' &&
        // The memfs workspace has no `~/.codex/config.toml`, so it is untrusted;
        // the Codex trust warning is the expected owned-entry behavior here.
        diagnostic.code !== 'codex-project-untrusted',
    ),
  ).toEqual([])
})

test('documented Cursor MCP example materializes common mcpServers JSON', () => {
  const { configPath } = generateExample(documentedCursorExample)

  expect(fs.existsSync('/workspace/opencode.json')).toBe(false)
  expect(
    JSON.parse(fs.readFileSync('/workspace/.cursor/mcp.json', 'utf8')),
  ).toEqual({
    mcpServers: {
      'local-docs': {
        command: 'node',
        args: ['scripts/mcp/local-docs.js'],
        env: {
          DOCS_TOKEN: '${DOCS_TOKEN}',
        },
      },
      search: {
        url: 'https://mcp.example.com/search',
        headers: {
          'X-Acme-Workspace': '${WORKSPACE_ID}',
        },
      },
    },
  })
  expect(list({ configPath })?.mcp.servers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'disabled-upstream',
        enabled: false,
        omittedTargets: ['cursor'],
      }),
      expect.objectContaining({
        name: 'local-docs',
        materializedTargets: ['cursor'],
      }),
    ]),
  )
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
    ),
  ).toEqual([])
})

test('documented Junie MCP example materializes common mcpServers JSON', () => {
  const { configPath } = generateExample(documentedJunieExample)

  expect(fs.existsSync('/workspace/opencode.json')).toBe(false)
  expect(
    JSON.parse(fs.readFileSync('/workspace/.junie/mcp/mcp.json', 'utf8')),
  ).toEqual({
    mcpServers: {
      'local-docs': {
        command: 'node',
        args: ['scripts/mcp/local-docs.js'],
        env: {
          DOCS_TOKEN: '${DOCS_TOKEN}',
        },
      },
      search: {
        url: 'https://mcp.example.com/search',
        headers: {
          'X-Acme-Workspace': '${WORKSPACE_ID}',
        },
      },
    },
  })
  expect(list({ configPath })?.mcp.servers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'disabled-upstream',
        enabled: false,
        omittedTargets: ['junie'],
      }),
      expect.objectContaining({
        name: 'local-docs',
        materializedTargets: ['junie'],
      }),
    ]),
  )
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
    ),
  ).toEqual([])
})

test('documented Gemini MCP example tags remote servers with type http', () => {
  // Gemini owns its server entries inside .gemini/settings.json (design-04):
  // generate creates the file through the owned-entry path, splicing the managed
  // `mcpServers` container. Each entry is byte-identical to what the old whole-file
  // renderer wrote, so the documented url + type shape still holds. Gemini omits
  // disabled servers (enablement lives outside settings.json), so
  // `disabled-upstream` is absent from the file. The opencode owned-entry surface
  // is gated disabled and has no prior record, so no opencode.json is born.
  const { configPath } = generateExample(documentedGeminiExample)

  expect(fs.existsSync('/workspace/opencode.json')).toBe(false)
  expect(
    JSON.parse(fs.readFileSync('/workspace/.gemini/settings.json', 'utf8')),
  ).toEqual({
    mcpServers: {
      'local-docs': {
        command: 'node',
        args: ['scripts/mcp/local-docs.js'],
        env: {
          DOCS_TOKEN: '${DOCS_TOKEN}',
        },
      },
      // Gemini's modern Streamable HTTP remote is url + type, not the
      // deprecated httpUrl.
      search: {
        type: 'http',
        url: 'https://mcp.example.com/search',
        headers: {
          'X-Acme-Workspace': '${WORKSPACE_ID}',
        },
      },
    },
  })
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
    ),
  ).toEqual([])
})
