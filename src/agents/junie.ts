import { defineHarness } from './define-agent.ts'
import { MCP_SERVERS_CONTAINER_KEY, mapMcpServersEntry } from './mcp-servers.ts'
import { field, unsupported } from '../custom-agents/trait-bindings.ts'

// Junie reads the common mcpServers JSON shape: local command/args/env and
// remote url/headers. Remote servers that require OAuth use the same
// url/headers entry; Junie completes authorization interactively at runtime via
// its `/mcp` Authorize action, so there is no OAuth config field to map and
// OAuth servers are not rejected. See docs/harnesses.md.

/**
 * The per-server value Junie writes under `mcpServers.<name>` in its project
 * `.junie/mcp/mcp.json`, or `undefined` to OMIT the server. Junie's MCP
 * Installation Assistant writes servers into the same file, so agentplan owns
 * only its own server entries via the owned-entry planner, not the
 * whole file. Junie omits the remote transport `type` (like Cursor), so no
 * options are passed. A disabled server maps to `undefined` (omitted): Junie has
 * no in-file disabled stub.
 */
export const harness = defineHarness({
  id: 'junie',
  label: 'Junie',
  detection: {
    globalConfigPaths: ['.junie'],
  },
  surfaces: {
    instructions: [
      {
        path: '.junie/guidelines.md',
        ambient: false,
        homePath: '.junie/AGENTS.md',
      },
    ],
    skills: [{ path: '.junie/skills' }],
    configs: [
      {
        path: '.junie/mcp/mcp.json',
        format: 'json',
        mcp: {
          containerKey: MCP_SERVERS_CONTAINER_KEY,
          mapServer: (server) => mapMcpServersEntry(server, {}),
          secrets: {
            // Junie expands $VAR in env and ${env:VAR} in remote headers.
            pattern:
              /\$\{env:[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/,
            example: '${env:TOKEN}',
          },
        },
      },
    ],
    customAgents: [
      {
        directory: '.junie/agents',
        traits: {
          name: field('name'),
          description: field('description'),
          launchable: unsupported(),
          readonly: unsupported(),
        },
      },
    ],
    harnessFiles: [{ root: '.junie' }],
  },
})
