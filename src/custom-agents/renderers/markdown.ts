// The markdown+YAML custom-agent serializer. Portable trait resolution and
// format dispatch live in render-agent.ts; this module only emits Markdown.

import type {
  CustomAgentRenderer,
  CustomAgentsSurface,
  RenderOutcome,
  ResolvedField,
  ResolvedFrontmatter,
} from '../../agents/contract.ts'
import { finalizeArtifactContent } from '../../validation.ts'
import type { CanonicalAgent } from '../parse.ts'
import { renderedPath } from './shared.ts'

/** Serializes a string value as a YAML scalar, quoting when it carries specials. */
function yamlScalar(value: string): string {
  if (/^[\w.\-/ ]+$/.test(value) && value.trim() === value) {
    return value
  }

  return JSON.stringify(value)
}

/** Serializes a YAML mapping key, quoting wildcard permission patterns. */
function yamlKey(value: string): string {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(value) ? value : JSON.stringify(value)
}

/** Writes one resolved field as YAML lines: a scalar pair or a nested map. */
function serializeField(field: ResolvedField): string[] {
  if (field.kind === 'scalar') {
    const value = field.escape ? yamlScalar(field.value) : field.value

    return [`${field.key}: ${value}`]
  }

  const lines = [`${field.key}:`]

  for (const entry of field.entries) {
    lines.push(`  ${yamlKey(entry.key)}: ${yamlScalar(entry.value)}`)
  }

  return lines
}

/** Emits the md+YAML file for an already-resolved agent. Pure formatting. */
function renderMarkdownAgent(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
  resolved: ResolvedFrontmatter,
): RenderOutcome {
  const lines: string[] = ['---']

  for (const field of resolved.fields) {
    lines.push(...serializeField(field))
  }

  lines.push('---', '', resolved.body)

  return {
    kind: 'file',
    rootRelativePath: renderedPath(agent, surface),
    content: finalizeArtifactContent(lines.join('\n')),
    // Transparency notices the resolution pass attached (surface Afford/Drop)
    // ride with the file: they explain a translation, not a failure.
    diagnostics: resolved.diagnostics,
  }
}

const markdownCustomAgentRenderer: CustomAgentRenderer = {
  format: 'markdown',
  render: renderMarkdownAgent,
}

export { markdownCustomAgentRenderer }
