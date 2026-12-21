import { CANONICAL_AGENTS_FILENAME } from './contract.ts'
import { defineHarness } from './define-agent.ts'
import {
  field,
  filename,
  unsupported,
} from '../custom-agents/trait-bindings.ts'

export const harness = defineHarness({
  // Pi coding agent (global config `~/.pi/agent`, override
  // `PI_CODING_AGENT_DIR`). Pi auto-loads the canonical root AGENTS.md
  // natively (concatenated), so it declares only the ambient instruction
  // surface with no bridge. Pi reads `.agents/skills` directly, so no skills
  // bridge. Pi has no core MCP support: MCP reaches Pi only through extensions
  // (the `pi-subagents` `mcp:` tool prefix), so Pi declares no MCP surface.
  id: 'pi',
  label: 'Pi',
  detection: {
    globalConfigPaths: ['.pi/agent'],
  },
  surfaces: {
    instructions: [
      { path: CANONICAL_AGENTS_FILENAME, homePath: '.pi/agent/AGENTS.md' },
    ],
    configs: [
      {
        // Pi merges project `.pi/settings.json` over `~/.pi/agent/settings.json`
        // (nested objects merged; pi-mono coding-agent docs/settings.md), which
        // makes it a per-key settings target. The file hosts no MCP container,
        // so no key is reserved.
        path: '.pi/settings.json',
        format: 'json',
        settingsTarget: true,
      },
    ],
    customAgents: [
      {
        // Pi's native subagent file and portable-trait bindings are available
        // only when the subagent extension is installed in Pi's home directory.
        directory: '.pi/agents',
        traits: {
          name: filename(),
          description: field('description'),
          launchable: unsupported(),
          readonly: unsupported(),
        },
        extension: {
          homeEnvVar: 'PI_CODING_AGENT_DIR',
          defaultHomeRelative: '.pi/agent',
          homePaths: ['extensions/subagent/agents'],
        },
      },
    ],
    harnessFiles: [{ root: '.pi' }],
  },
})
