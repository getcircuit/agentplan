import { defineAgent } from './define-agent.ts'
import type { McpConfig, McpOAuthConfig } from '../mcp/validator.ts'
import {
  activeFields,
  field,
  filename,
  literalMap,
  mappedField,
} from '../custom-agents/trait-bindings.ts'
import type { Diagnostic } from '../diagnostics.ts'
import type { AgentMcpDiagnosticInput } from './mcp-diagnostics.ts'

type OpencodeLocalMcpEntry = {
  type: 'local'
  command?: string[]
  cwd?: string
  environment?: Record<string, string>
  enabled: boolean
  timeout?: number
}

type OpencodeRemoteMcpEntry = {
  type: 'remote'
  url?: string
  headers?: Record<string, string>
  oauth?: McpOAuthConfig
  enabled: boolean
  timeout?: number
}

type OpencodeDisabledMcpEntry = {
  enabled: false
}

type OpencodeMcpEntry =
  | OpencodeDisabledMcpEntry
  | OpencodeLocalMcpEntry
  | OpencodeRemoteMcpEntry

export const agent = defineAgent({
  id: 'opencode',
  label: 'OpenCode',
  detection: {
    globalConfigPaths: ['.config/opencode'],
  },
  surfaces: {
    configs: [
      {
        path: 'opencode.json',
        format: 'json',
        mcp: {
          containerKey: 'mcp',
          birth: { schema: 'https://opencode.ai/config.json' },
          // opencode persists disabled servers as { enabled: false }.
          disabled: 'map',
          mapServer: mapOpencodeServerEntry,
          diagnostics: collectOpencodeMcpDiagnostics,
          secrets: {
            // opencode expands {env:VAR}; $VAR remains literal.
            pattern: /\{env:[A-Za-z_][A-Za-z0-9_]*\}/,
            example: '{env:TOKEN}',
          },
        },
        settingsTarget: true,
      },
    ],
    customAgents: [
      {
        directory: '.opencode/agents',
        traits: {
          name: filename(),
          description: field('description'),
          surface: mappedField('mode', {
            delegate: 'subagent',
            primary: 'all',
          }),
          readonly: activeFields(
            literalMap('permission', {
              '*': 'deny',
              read: 'allow',
              glob: 'allow',
              grep: 'allow',
              list: 'allow',
              lsp: 'allow',
              webfetch: 'allow',
              websearch: 'allow',
              skill: 'allow',
              question: 'allow',
            }),
          ),
        },
      },
    ],
    nativeFiles: [{ root: '.opencode' }],
  },
})

/**
 * opencode authorizes remote MCP servers at runtime, and not every MCP
 * provider lists opencode in its supported client set even when the JSON
 * contract matches. Emit one diagnostic per remote server that declares
 * OAuth so the user knows which entry to probe with
 * `opencode mcp debug <server>` before trusting the materialized config.
 *
 * The predicate is positive: `oauth === true` or an OAuth options object.
 * `oauth === false` is an explicit opt-out and `undefined` is the default
 * (no OAuth), neither of which warrants the warning.
 *
 * `input.servers` is already the set that will emit on opencode's artifact
 * (see AgentMcpDiagnosticInput), so this only narrows by transport + OAuth.
 */
function collectOpencodeMcpDiagnostics(
  input: AgentMcpDiagnosticInput,
): Diagnostic[] {
  return input.servers
    .filter(
      ({ server }) =>
        server.type === 'remote' && hasOAuthDeclared(server.oauth),
    )
    .map(({ name }) => ({
      severity: 'warning' as const,
      code: 'mcp-remote-oauth-runtime',
      summary: 'Remote OAuth MCP server may need provider-side client support',
      detail:
        'opencode authorizes remote MCP servers at runtime, and provider OAuth compatibility can be client-specific. The generated opencode.json is syntactically valid but the handshake may still fail.',
      source: name,
      fix: {
        kind: 'run' as const,
        command: `opencode mcp debug ${name}`,
      },
    }))
}

function hasOAuthDeclared(oauth: McpOAuthConfig | undefined): boolean {
  if (oauth === true) return true
  if (typeof oauth === 'object' && oauth !== null) return true
  return false
}

// `cwd` passes through unchanged. opencode resolves a relative value against the
// directory opencode was started in, which is not necessarily the Agentplan root
// the canonical field is documented against, so a relative `cwd` lands where the
// user expects only when opencode starts at that root. Rewriting it absolute would
// make the generated file machine-specific, so it is passed through as Codex does.
// See docs/output-families.md.
function mapOpencodeServerEntry(
  server: McpConfig['servers'][string],
): OpencodeMcpEntry {
  if (!server.enabled) {
    return { enabled: false }
  }

  if (server.type === 'local') {
    const entry: OpencodeLocalMcpEntry = {
      type: 'local',
      enabled: server.enabled,
    }

    if (server.command) {
      entry.command = [server.command, ...server.args]
    }

    if (server.cwd !== undefined) {
      entry.cwd = server.cwd
    }

    if (server.env) {
      entry.environment = server.env
    }

    if (server.timeoutMs !== undefined) {
      entry.timeout = server.timeoutMs
    }

    return entry
  }

  if (server.type === 'remote') {
    const entry: OpencodeRemoteMcpEntry = {
      type: 'remote',
      enabled: server.enabled,
    }

    if (server.url) {
      entry.url = server.url
    }

    if (server.headers) {
      entry.headers = server.headers
    }

    if (server.oauth !== undefined) {
      entry.oauth = server.oauth
    }

    if (server.timeoutMs !== undefined) {
      entry.timeout = server.timeoutMs
    }

    return entry
  }

  return { enabled: false }
}
