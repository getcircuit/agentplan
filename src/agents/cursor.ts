import { CANONICAL_AGENTS_FILENAME } from './contract.ts'
import { defineAgent } from './define-agent.ts'
import { MCP_SERVERS_CONTAINER_KEY, mapMcpServersEntry } from './mcp-servers.ts'
import { field, unsupported } from '../custom-agents/trait-bindings.ts'

// Cursor reads the common mcpServers JSON shape. Remote servers that require
// OAuth use the same url/headers entry; Cursor completes authorization at
// runtime via dynamic OAuth registration (the "Add to Cursor"/login flow), so
// like Junie we write them as plain url/headers rather than rejecting them.
// Cursor's optional static `auth` object (CLIENT_ID/CLIENT_SECRET) is a separate
// advanced path the canonical model does not map.

/**
 * The per-server value Cursor writes under `mcpServers.<name>` in its project
 * `.cursor/mcp.json`, or `undefined` to OMIT the server. Cursor's UI writes
 * project-scope servers into the same `.cursor/mcp.json`, so agentplan owns only
 * its own server entries via the owned-entry planner (design-04), not the whole
 * file. Cursor omits the remote transport `type` (unlike Claude Code), so no
 * options are passed. A disabled server maps to `undefined` (omitted): Cursor
 * has no in-file disabled stub.
 */
export const agent = defineAgent({
  id: 'cursor',
  label: 'Cursor',
  detection: {
    globalConfigPaths: ['.cursor'],
  },
  surfaces: {
    instructions: [{ path: CANONICAL_AGENTS_FILENAME }],
    configs: [
      {
        path: '.cursor/mcp.json',
        format: 'json',
        mcp: {
          containerKey: MCP_SERVERS_CONTAINER_KEY,
          mapServer: (server) => mapMcpServersEntry(server, {}),
          secrets: {
            // Cursor expands only ${env:VAR}; ${VAR} and $VAR stay literal.
            pattern: /\$\{env:[A-Za-z_][A-Za-z0-9_]*\}/,
            example: '${env:TOKEN}',
          },
        },
      },
    ],
    customAgents: [
      {
        // Cursor's native subagent file and portable-trait bindings. Cursor also
        // reads Claude Code and Codex custom-agent directories.
        directory: '.cursor/agents',
        traits: {
          name: field('name'),
          description: field('description'),
          surface: unsupported(),
          readonly: field('readonly'),
        },
        reads: ['claudeCode', 'codex'],
      },
    ],
    nativeFiles: [{ root: '.cursor' }],
  },
})
