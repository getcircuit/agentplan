import { CANONICAL_AGENTS_FILENAME } from './contract.ts'
import { defineHarness } from './define-agent.ts'
import { mapVscodeServersEntry } from './vscode-servers.ts'
import {
  activeFields,
  field,
  invocation,
  literal,
} from '../custom-agents/trait-bindings.ts'

/** VS Code's workspace MCP container is `servers`, not `mcpServers`. */
const VSCODE_MCP_CONTAINER_KEY = 'servers'

/**
 * VS Code stores enablement outside `.vscode/mcp.json`, so disabled servers have
 * no truthful in-file representation and are omitted.
 */
export const harness = defineHarness({
  // Copilot reads root AGENTS.md and `.agents/skills` natively, so neither
  // instruction nor skills needs a bridge.
  id: 'copilot',
  label: 'GitHub Copilot',
  detection: {
    globalConfigPaths: ['.copilot'],
  },
  surfaces: {
    instructions: [
      {
        path: CANONICAL_AGENTS_FILENAME,
        homePath: '.copilot/copilot-instructions.md',
      },
    ],
    configs: [
      {
        path: '.vscode/mcp.json',
        format: 'json',
        mcp: {
          containerKey: VSCODE_MCP_CONTAINER_KEY,
          mapServer: mapVscodeServersEntry,
          secrets: {
            // VS Code expands ${input:id} and ${env:VAR}; bare forms stay literal.
            pattern: /\$\{(input:[A-Za-z0-9_-]+|env:[A-Za-z_][A-Za-z0-9_]*)\}/,
            example: '${env:TOKEN}',
          },
        },
      },
      {
        path: '.vscode/settings.json',
        format: 'json',
        settingsTarget: true,
      },
    ],
    customAgents: [
      {
        directory: '.github/agents',
        suffix: '.agent.md',
        traits: {
          name: field('name'),
          description: field('description'),
          launchable: invocation('copilot --agent=<name>'),
          readonly: activeFields(literal('tools', 'read, search')),
        },
      },
    ],
    // No harnessFiles declaration: `.github` is shared repository infrastructure.
  },
})
