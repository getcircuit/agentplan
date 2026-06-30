// The custom-agent render dispatcher plus the markdown+YAML serializer. The
// resolution pass (traits.ts) decides which fields each harness emits and runs
// the format-agnostic capability gate; this file is the public entry point that
// dispatches a resolved agent to the right format serializer, plus the markdown
// serializer itself. The serializer is a dumb emitter: it writes the resolved
// fields as YAML then the body after the `---` fence, with no field literals and
// no capability gate of its own.

import type { CustomAgentsSurface } from '../../agents/index.ts'
import { finalizeArtifactContent } from '../../validation.ts'
import type { CanonicalAgent } from '../parse.ts'
import { renderCodexTomlAgent } from './codex-toml.ts'
import { renderedPath } from './shared.ts'
import type { RenderOutcome } from './shared.ts'
import { resolveFrontmatter } from './traits.ts'
import type { ResolvedFrontmatter, ResolvedField } from './traits.ts'

/**
 * Renders one canonical agent for one harness surface, or skips it. Resolves the
 * frontmatter once through the trait table (which runs the format-agnostic
 * capability gate), then dispatches the resolved result to the surface's render
 * format: markdown+YAML for every harness but Codex, flat TOML for Codex.
 *
 * Capability-restriction safety lives in the resolution pass: a restricting
 * trait the agent sets but the surface cannot express returns a skip rather than
 * dropping the restriction, so the rendered agent is never more capable than
 * declared.
 */
function renderAgent(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
): RenderOutcome {
  const resolved = resolveFrontmatter(agent, surface)

  if (resolved.kind === 'skip') return resolved

  if (surface.renderFormat === 'codexToml') {
    return renderCodexTomlAgent(agent, surface, resolved)
  }

  return serializeMarkdown(agent, surface, resolved)
}

/** Serializes a string value as a YAML scalar, quoting when it carries specials. */
function yamlScalar(value: string): string {
  if (/^[\w.\-/ ]+$/.test(value) && value.trim() === value) {
    return value
  }

  return JSON.stringify(value)
}

/** Writes one resolved field as YAML lines: a scalar pair or a nested map. */
function serializeField(field: ResolvedField): string[] {
  if (field.kind === 'scalar') {
    const value = field.escape ? yamlScalar(field.value) : field.value

    return [`${field.key}: ${value}`]
  }

  const lines = [`${field.key}:`]

  for (const entry of field.entries) {
    lines.push(`  ${entry.key}: ${yamlScalar(entry.value)}`)
  }

  return lines
}

/** Emits the md+YAML file for an already-resolved agent. Pure formatting. */
function serializeMarkdown(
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

export { renderAgent }
export { renderedPath } from './shared.ts'
export { activeRestrictingFields } from './restrictions.ts'
export type { RenderOutcome } from './shared.ts'
