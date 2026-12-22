import { CANONICAL_AGENTS_FILENAME } from './contract.ts'
import { defineHarness } from './define-agent.ts'
import { MCP_SERVERS_CONTAINER_KEY, mapMcpServersEntry } from './mcp-servers.ts'

/**
 * Antigravity reads project instructions and skills directly. At home it
 * shares Gemini CLI's instruction file and reads its own skills and MCP config.
 */
export const harness = defineHarness({
  id: 'antigravity',
  label: 'Antigravity',
  detection: { globalConfigPaths: ['.gemini/config', '.gemini/antigravity'] },
  surfaces: {
    instructions: [
      { path: CANONICAL_AGENTS_FILENAME, homePath: '.gemini/GEMINI.md' },
    ],
    skills: [{ path: '.gemini/config/skills', homeOnly: true }],
    configs: [
      {
        path: '.gemini/config/mcp_config.json',
        format: 'json',
        mcp: {
          homeOnly: true,
          birth: { treatBlankFileAsNew: true },
          containerKey: MCP_SERVERS_CONTAINER_KEY,
          mapServer: (server) => mapMcpServersEntry(server, {}),
        },
      },
    ],
  },
})
