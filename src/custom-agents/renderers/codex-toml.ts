// The Codex custom-agent renderer. Codex is the one harness whose subagent file
// is TOML, not md+YAML: `.codex/agents/<name>.toml`, one agent per file, a flat
// top-level document (no tables). The canonical body (the system prompt) maps to
// Codex's `developer_instructions`; identity is the frontmatter `name`.
//
// Serialization reuses the Codex MCP adapter's existing TOML writer
// (formatCodexFlatToml in agents/codex/toml.ts), so the escaping that survives
// quotes, newlines, backslashes, control chars, and rejects lone surrogates is
// shared with the MCP path rather than hand-rolled a second time. The renderer
// adds a round-trip self-check: it parses the emitted TOML back and asserts the
// developer_instructions field survived escaping intact, so a body with awkward
// characters can never silently corrupt the agent file.

import {
  formatCodexFlatToml,
  parseCodexFlatToml,
  type CodexFlatDocument,
} from '../../agents/codex/toml.ts'
import { type CustomAgentsSurface } from '../../agents/index.ts'
import { type CanonicalAgent } from '../parse.ts'
import { renderedPath, type RenderOutcome } from './shared.ts'

/**
 * Renders one canonical agent as a Codex `.codex/agents/<name>.toml` file. The
 * caller (renderAgent) has already run the capability-restriction gate, so any
 * field this surface cannot express (readonly: true) was skipped upstream; only
 * the allowlisted {name, description} plus the body reach here. Codex TOML is
 * name, description, developer_instructions (no model: the namespaced model
 * token is no longer canonical).
 */
function renderCodexTomlAgent(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
): RenderOutcome {
  const allowed = new Set(surface.allowedFields)
  const document: CodexFlatDocument = {}

  if (allowed.has('name')) {
    document.name = agent.name
  }
  if (allowed.has('description')) {
    document.description = agent.description
  }
  // The canonical body is the system prompt; Codex calls it
  // developer_instructions. It is the one multiline field, so the round-trip
  // check below guards its escaping specifically.
  document.developer_instructions = agent.body.trim()

  const content = formatCodexFlatToml(document)

  const roundTrip = parseCodexFlatToml(content)
  if (!roundTrip.ok) {
    return {
      kind: 'skip',
      reason:
        `Codex TOML for agent "${agent.name}" failed to parse back: ` +
        roundTrip.errors.join('; '),
    }
  }
  if (
    roundTrip.value.developer_instructions !== document.developer_instructions
  ) {
    return {
      kind: 'skip',
      reason:
        `Codex TOML for agent "${agent.name}" did not round-trip: ` +
        'the developer_instructions body changed after serialize/parse',
    }
  }

  return {
    kind: 'file',
    rootRelativePath: renderedPath(agent, surface),
    content,
  }
}

export { renderCodexTomlAgent }
