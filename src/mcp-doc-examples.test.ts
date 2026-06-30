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
  expect(list({ configPath })?.mcp.materializedTargets).toEqual(['opencode'])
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
  const { configPath } = generateExample(documentedDisabledExample)

  const opencode = JSON.parse(
    fs.readFileSync('/workspace/opencode.json', 'utf8'),
  )

  expect(opencode.mcp.github).toEqual({ enabled: false })
  expect(list({ configPath })?.mcp.servers).toContainEqual(
    expect.objectContaining({
      enabled: false,
      materializedTargets: ['opencode'],
      name: 'github',
    }),
  )
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
    ),
  ).toEqual([])
})

test('documented multi-target MCP example materializes supported targets', () => {
  const { configPath, result } = generateExample(documentedMultiTargetExample)

  expect(result.mcpPlan.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ targetId: 'opencode', status: 'write' }),
      expect.objectContaining({
        targetId: 'claudeCode',
        status: 'write',
        reason: 'target-enabled',
      }),
      expect.objectContaining({
        targetId: 'junie',
        status: 'write',
        reason: 'target-enabled',
      }),
    ]),
  )
  expect(fs.existsSync('/workspace/opencode.json')).toBe(true)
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
  expect(list({ configPath })?.mcp.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        artifactState: 'managed-in-sync',
        targetId: 'opencode',
      }),
      expect.objectContaining({
        artifactState: 'managed-in-sync',
        targetId: 'claudeCode',
      }),
      expect.objectContaining({
        artifactState: 'managed-in-sync',
        targetId: 'junie',
      }),
    ]),
  )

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
  expect(list({ configPath })?.mcp).toMatchObject({
    desiredTargets: ['codex'],
    materializedTargets: ['codex'],
    skippedUserOwnedArtifacts: [],
    staleManagedArtifacts: [],
  })
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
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
  expect(list({ configPath })?.mcp.servers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'disabled-upstream',
        enabled: false,
        omittedTargets: ['gemini'],
      }),
      expect.objectContaining({
        name: 'local-docs',
        materializedTargets: ['gemini'],
      }),
    ]),
  )
  expect(
    doctor({ configPath }).diagnostics.filter(
      (diagnostic) => diagnostic.code !== 'no-instruction-sources',
    ),
  ).toEqual([])
})
