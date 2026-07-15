// Codex's custom-agent serializer. The adapter attaches it to its customAgents
// surface; generic custom-agent code resolves portable traits and calls it
// without naming Codex or branching on a format.

import { formatCodexFlatToml, parseCodexFlatToml } from './toml.ts'
import type { CodexFlatDocument } from './toml.ts'
import type {
  CustomAgentRenderer,
  CustomAgentsSurface,
  RenderOutcome,
  ResolvedFrontmatter,
} from '../contract.ts'
import type { CanonicalAgent } from '../../custom-agents/parse.ts'
import { renderedPath } from '../../custom-agents/renderers/shared.ts'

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
    diagnostics: resolved.diagnostics,
  }
}

const codexCustomAgentRenderer: CustomAgentRenderer = {
  format: 'toml',
  render: renderCodexTomlAgent,
}

export { codexCustomAgentRenderer }
