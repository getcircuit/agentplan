import { defineHarness } from './define-agent.ts'
import { notice } from '../diagnostics.ts'
import {
  activeFields,
  field,
  invocation,
  literal,
} from '../custom-agents/trait-bindings.ts'
import { MCP_SERVERS_CONTAINER_KEY, mapMcpServersEntry } from './mcp-servers.ts'
import type { HarnessMcpDiagnosticInput } from './mcp-diagnostics.ts'

// Claude Code's project `.mcp.json` tags remote HTTP entries with
// `type: "http"` (verified against https://code.claude.com/docs/en/mcp on
// 2026-06-10). Cursor and Junie omit the field, so the transport type is opted
// in here rather than baked into the shared family mapper.

/**
 * The per-server value Claude Code writes under `mcpServers.<name>` in its
 * project `.mcp.json`, or `undefined` to OMIT the server. Claude Code owns only
 * its server entries inside the user-owned `.mcp.json` (`claude mcp add --scope
 * project` writes into the same file), driven by the owned-entry planner,
 * not the whole file.
 *
 * A disabled server maps to `undefined` (omitted): `.mcp.json` has no in-file
 * disabled stub.
 */
/**
 * Emits one info-level hint when Claude Code's `.mcp.json` will contain at
 * least one server. Claude Code shows project MCP servers as pending approval
 * on first use; this surfaces the one-time reminder so users know to approve
 * them or whitelist them up front.
 */
function collectClaudeCodeMcpDiagnostics(input: HarnessMcpDiagnosticInput) {
  if (input.servers.length === 0) return []
  return [
    notice(
      'mcp-pending-approval',
      'Claude shows project .mcp.json servers as pending approval on first use; approve in Claude, or whitelist via enabledMcpjsonServers in settings.json.',
    ),
  ]
}

/**
 * Claude Code expands `${VAR}` and `${VAR:-default}` anywhere in a `.mcp.json`
 * string value (code.claude.com/docs/en/mcp). It does NOT expand `$VAR` (no
 * braces) or `{env:VAR}`, so those stay literals and must not pass the gate here.
 */
export const harness = defineHarness({
  id: 'claude-code',
  label: 'Claude Code',
  detection: {
    globalConfigPaths: ['.claude', '.claude.json'],
    expectFirstPath: true,
  },
  surfaces: {
    instructions: [{ path: 'CLAUDE.md', homePath: '.claude/CLAUDE.md' }],
    skills: [{ path: '.claude/skills' }],
    configs: [
      {
        path: '.mcp.json',
        format: 'json',
        mcp: {
          containerKey: MCP_SERVERS_CONTAINER_KEY,
          mapServer: (server) =>
            mapMcpServersEntry(server, { remoteTransportType: 'http' }),
          diagnostics: collectClaudeCodeMcpDiagnostics,
          secrets: {
            // Claude expands ${VAR} and ${VAR:-default}; $VAR stays literal.
            pattern: /\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}/,
            example: '${TOKEN}',
          },
        },
      },
      {
        path: '.claude/settings.json',
        format: 'json',
        settingsTarget: true,
      },
    ],
    customAgents: [
      {
        directory: '.claude/agents',
        traits: {
          name: field('name'),
          description: field('description'),
          launchable: invocation('claude --agent <name>'),
          readonly: activeFields(literal('tools', 'Read, Grep, Glob')),
        },
      },
    ],
    harnessFiles: [{ root: '.claude' }],
  },
})
