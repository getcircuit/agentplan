import { CANONICAL_AGENTS_FILENAME } from './contract.ts'
import { defineHarness } from './define-agent.ts'
import type { McpConfig } from '../mcp/validator.ts'
import { migrateOpencodeMcpEntries } from './opencode-mcp-migration.ts'
import {
  activeFields,
  field,
  filename,
  literalMap,
  mappedField,
} from '../custom-agents/trait-bindings.ts'
import type { Diagnostic } from '../diagnostics.ts'
import type { HarnessMcpDiagnosticInput } from './mcp-diagnostics.ts'

type OpencodeLocalMcpEntry = {
  type: 'local'
  command: string[]
  cwd?: string
  environment?: Record<string, string>
  disabled: boolean
  timeout?: OpencodeMcpTimeout
}

type OpencodeRemoteMcpEntry = {
  type: 'remote'
  url: string
  headers?: Record<string, string>
  oauth?: false | { scope: string }
  disabled: boolean
  timeout?: OpencodeMcpTimeout
}

type OpencodeMcpTimeout = {
  startup: number
  catalog: number
  execution: number
}

type OpencodeMcpEntry = OpencodeLocalMcpEntry | OpencodeRemoteMcpEntry

export const harness = defineHarness({
  id: 'opencode',
  label: 'OpenCode',
  detection: {
    globalConfigPaths: ['.config/opencode'],
  },
  surfaces: {
    instructions: [
      {
        path: CANONICAL_AGENTS_FILENAME,
        homePath: '.config/opencode/AGENTS.md',
      },
    ],
    configs: [
      {
        path: 'opencode.json',
        format: 'json',
        mcp: {
          containerKey: 'mcp',
          nestedContainerKeys: ['servers'],
          migrateEntries: migrateOpencodeMcpEntries,
          birth: { schema: 'https://opencode.ai/config.json' },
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
          launchable: mappedField('mode', {
            false: 'subagent',
            true: 'all',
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
    harnessFiles: [{ root: '.opencode' }],
  },
})

/**
 * opencode authorizes remote MCP servers at runtime, and not every MCP
 * provider lists opencode in its supported client set even when the JSON
 * contract matches. Emit one diagnostic per remote server that declares
 * OAuth so the user knows which entry to probe with
 * `opencode mcp list` before relying on the generated config.
 *
 * The predicate is positive: `oauth === true` or an OAuth options object.
 * `oauth === false` is an explicit opt-out and `undefined` is the default
 * (automatic OAuth), neither of which warrants the warning.
 */
function collectOpencodeMcpDiagnostics(
  input: HarnessMcpDiagnosticInput,
): Diagnostic[] {
  const omitted = (input.omittedServers ?? []).map(
    (name): Diagnostic => ({
      severity: 'warning',
      code: 'mcp-opencode-disable-needs-connection',
      summary: 'OpenCode cannot disable this server by name alone',
      detail:
        'Provide its command or URL in agentplan to keep it off in OpenCode. An OpenCode definition from another file may still start.',
      source: name,
    }),
  )
  const oauth = input.servers
    .filter(
      ({ server }) =>
        server.type === 'remote' && hasOAuthDeclared(server.oauth),
    )
    .map(
      ({ name }): Diagnostic => ({
        severity: 'warning',
        code: 'mcp-remote-oauth-runtime',
        summary:
          'Remote OAuth MCP server may need provider-side client support',
        detail:
          'opencode authorizes remote MCP servers at runtime, and provider OAuth compatibility can be client-specific. The generated opencode.json is syntactically valid but the handshake may still fail.',
        source: name,
        fix: {
          kind: 'run',
          command: 'opencode mcp list',
        },
      }),
    )
  return [...omitted, ...oauth]
}

function hasOAuthDeclared(oauth: unknown): boolean {
  if (oauth === true) return true
  if (typeof oauth === 'object' && oauth !== null) return true
  return false
}

// `cwd` passes through unchanged. opencode resolves a relative value against the
// directory opencode was started in, which is not necessarily the Agentplan root
// the canonical field is documented against, so a relative `cwd` lands where the
// user expects only when opencode starts at that root. Rewriting it absolute would
// make the generated file machine-specific, so it is passed through as Codex does.
// See docs/harnesses.md.
function mapOpencodeServerEntry(
  server: McpConfig['servers'][string],
): OpencodeMcpEntry | undefined {
  // OpenCode requires whole milliseconds; agentplan accepts positive numbers.
  const timeoutMs =
    server.timeoutMs === undefined
      ? undefined
      : Math.min(Math.ceil(server.timeoutMs), Number.MAX_SAFE_INTEGER)
  const timeout =
    timeoutMs === undefined
      ? {}
      : {
          timeout: {
            startup: timeoutMs,
            catalog: timeoutMs,
            execution: timeoutMs,
          },
        }

  if (server.type === 'local' && server.command !== undefined) {
    const entry: OpencodeLocalMcpEntry = {
      type: 'local',
      command: [server.command, ...server.args],
      disabled: !server.enabled,
      ...timeout,
    }

    if (server.cwd !== undefined) {
      entry.cwd = server.cwd
    }

    if (server.env) {
      entry.environment = server.env
    }

    return entry
  }

  if (server.type === 'remote' && server.url !== undefined) {
    const entry: OpencodeRemoteMcpEntry = {
      type: 'remote',
      url: server.url,
      disabled: !server.enabled,
      ...timeout,
    }

    if (server.headers) {
      entry.headers = server.headers
    }

    if (server.oauth === false) {
      entry.oauth = false
    } else if (
      typeof server.oauth === 'object' &&
      server.oauth.scopes?.length
    ) {
      entry.oauth = { scope: server.oauth.scopes.join(' ') }
    }

    return entry
  }

  return undefined
}
