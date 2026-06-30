// The Codex custom-agent serializer. Codex is the one harness whose subagent
// file is TOML, not md+YAML: `.codex/agents/<name>.toml`, one agent per file, a
// flat top-level document (no tables). The resolution pass (traits.ts) has
// already decided which frontmatter fields this surface emits and run the
// capability gate; this serializer maps those resolved scalar fields plus the
// body into a flat TOML document. The canonical body (the system prompt) maps to
// Codex's `developer_instructions`.
//
// Serialization reuses the Codex MCP adapter's existing TOML writer
// (formatCodexFlatToml in agents/codex/toml.ts), so the escaping that survives
// quotes, newlines, backslashes, control chars, and rejects lone surrogates is
// shared with the MCP path rather than hand-rolled a second time. The serializer
// adds a round-trip self-check: it parses the emitted TOML back and asserts the
// developer_instructions field survived escaping intact, so a body with awkward
// characters can never silently corrupt the agent file.

import {
  formatCodexFlatToml,
  parseCodexFlatToml,
} from '../../agents/codex/toml.ts'
import type { CodexFlatDocument } from '../../agents/codex/toml.ts'
import type { CustomAgentsSurface } from '../../agents/index.ts'
import type { CanonicalAgent } from '../parse.ts'
import { renderedPath } from './shared.ts'
import type { RenderOutcome } from './shared.ts'
import type { ResolvedFrontmatter } from './traits.ts'

/**
 * Serializes an already-resolved agent as a Codex `.codex/agents/<name>.toml`
 * file. The resolution pass cleared the capability gate (so a field this surface
 * cannot express, like `readonly: true`, was skipped upstream) and decided which
 * scalar fields to emit (name, description for Codex). Those resolved scalars are
 * copied verbatim into the flat document, and the body maps to
 * `developer_instructions`. Codex declares no nested fragment, so the resolved
 * fields are all scalars; a map field would mean a misconfigured surface and is
 * a hard error rather than a silent drop.
 */
function renderCodexTomlAgent(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
  resolved: ResolvedFrontmatter,
): RenderOutcome {
  const document: CodexFlatDocument = {}

  for (const field of resolved.fields) {
    if (field.kind !== 'scalar') {
      return {
        kind: 'skip',
        reason:
          `Codex TOML for agent "${agent.name}" cannot emit the nested field ` +
          `"${field.key}": the flat TOML document has no table form for it`,
      }
    }

    document[field.key] = field.value
  }

  // The canonical body is the system prompt; Codex calls it
  // developer_instructions. It is the one multiline field, so the round-trip
  // check below guards its escaping specifically.
  document.developer_instructions = resolved.body

  const content = formatCodexFlatToml(document)

  const roundTrip = parseCodexFlatToml(content)

  if (!roundTrip.ok) {
    return {
      kind: 'skip',
      reason: `Codex TOML for agent "${agent.name}" failed to parse back: ${roundTrip.errors.join(
        '; ',
      )}`,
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
    // Transparency notices the resolution pass attached (surface Drop on Codex,
    // which has no primary concept) ride with the file, not as a failure.
    diagnostics: resolved.diagnostics,
  }
}

export { renderCodexTomlAgent }
