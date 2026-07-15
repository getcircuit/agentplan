import { CANONICAL_AGENTS_FILENAME } from './contract.ts'
import { defineAgent } from './define-agent.ts'
import {
  field,
  filename,
  unsupported,
} from '../custom-agents/trait-bindings.ts'

export const agent = defineAgent({
  // Pi coding agent (global config `~/.pi/agent`, override
  // `PI_CODING_AGENT_DIR`; Pi research section 5). Pi auto-loads the canonical
  // root AGENTS.md natively (concatenated; Pi research section 1), so it
  // declares only the ambient instruction surface with no bridge. Pi reads
  // `.agents/skills` directly (Pi research section 2), so no skills bridge.
  // Pi has no core MCP support: MCP reaches Pi only through extensions (the
  // `pi-subagents` `mcp:` tool prefix; Pi research section 3), so Pi declares
  // no MCP surface and materializes no artifacts in v1.
  id: 'pi',
  label: 'Pi',
  detection: {
    globalConfigPaths: ['.pi/agent'],
  },
  surfaces: {
    instructions: [{ path: CANONICAL_AGENTS_FILENAME }],
    customAgents: [
      {
        // Pi's native subagent file and portable-trait bindings are available
        // only when the subagent extension is installed in Pi's home directory.
        directory: '.pi/agents',
        traits: {
          name: filename(),
          description: field('description'),
          surface: unsupported(),
          readonly: unsupported(),
        },
        extension: {
          homeEnvVar: 'PI_CODING_AGENT_DIR',
          defaultHomeRelative: '.pi/agent',
          homePaths: ['extensions/subagent/agents'],
        },
      },
    ],
    nativeFiles: [{ root: '.pi' }],
  },
})
