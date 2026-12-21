import { CANONICAL_AGENTS_FILENAME } from '../contract.ts'
import { defineHarness } from '../define-agent.ts'
import type { McpConfig, McpOAuthConfig } from '../../mcp/validator.ts'
import { field, unsupported } from '../../custom-agents/trait-bindings.ts'
import { omitUndefined } from '../../validation.ts'
import { codexCustomAgentRenderer } from './custom-agent.ts'
import { checkCodexConfig } from './checks.ts'

/** One `[mcp_servers.<name>]` table as Codex reads it from `.codex/config.toml`. */
type CodexMcpEntry = {
  command?: string
  args?: string[]
  url?: string
  cwd?: string
  enabled?: boolean
  startup_timeout_ms?: number
  scopes?: string[]
  oauth_resource?: string
  env?: Record<string, string>
  http_headers?: Record<string, string>
}

const CODEX_MCP_CONTAINER_KEY = 'mcp_servers'
const CODEX_MCP_FIELD_ORDER = [
  'command',
  'args',
  'url',
  'cwd',
  'enabled',
  'startup_timeout_ms',
  'scopes',
  'oauth_resource',
]

export const harness = defineHarness({
  id: 'codex',
  label: 'Codex',
  detection: {
    globalConfigPaths: ['.codex'],
  },
  surfaces: {
    instructions: [
      { path: CANONICAL_AGENTS_FILENAME, homePath: '.codex/AGENTS.md' },
    ],
    configs: [
      {
        path: '.codex/config.toml',
        format: 'toml',
        mcp: {
          containerKey: CODEX_MCP_CONTAINER_KEY,
          disabled: 'map',
          fieldOrder: CODEX_MCP_FIELD_ORDER,
          mapServer: mapCodexServer,
          doctor: checkCodexConfig,
        },
        settingsTarget: true,
      },
    ],
    customAgents: [
      {
        directory: '.codex/agents',
        suffix: '.toml',
        renderer: codexCustomAgentRenderer,
        traits: {
          name: field('name'),
          description: field('description'),
          launchable: unsupported(),
          // Codex reapplies the parent turn's live permission overrides when it
          // spawns a custom agent, so sandbox_mode cannot enforce portable
          // readonly semantics. Skip instead of emitting a broadenable agent.
          readonly: unsupported(),
        },
      },
    ],
    harnessFiles: [{ root: '.codex' }],
  },
})

function mapCodexServer(
  server: McpConfig['servers'][string],
  name: string,
): CodexMcpEntry {
  if (!server.enabled) {
    return { enabled: false }
  }

  if (server.type === 'local') {
    if (!server.command) {
      throw new Error(`enabled local MCP server requires a command: ${name}`)
    }

    return omitUndefined({
      command: server.command,
      args: server.args.length > 0 ? server.args : undefined,
      cwd: server.cwd,
      enabled: true,
      startup_timeout_ms: server.timeoutMs,
      env: server.env,
    })
  }

  if (server.type === 'remote') {
    if (!server.url) {
      throw new Error(`enabled remote MCP server requires a URL: ${name}`)
    }

    return omitUndefined({
      url: server.url,
      enabled: true,
      startup_timeout_ms: server.timeoutMs,
      ...mapCodexOAuth(server.oauth),
      http_headers: server.headers,
    })
  }

  return { enabled: false }
}

// oauth is already parsed and key-checked by the config validator, so this only
// maps the known fields into Codex's TOML names. A boolean oauth is dropped
// silently: it carries no resource or scopes to map, and Codex has no
// equivalent on/off field. See docs/harnesses.md.
function mapCodexOAuth(
  oauth: McpOAuthConfig | undefined,
): Pick<CodexMcpEntry, 'oauth_resource' | 'scopes'> {
  if (oauth === undefined || typeof oauth === 'boolean') {
    return {}
  }

  return omitUndefined({
    oauth_resource: oauth.resource,
    scopes: oauth.scopes,
  })
}
