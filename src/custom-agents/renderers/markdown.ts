// The shared custom-agent render dispatcher plus the markdown+YAML renderer,
// parameterized per harness by the surface's allowlist, filename rule, and
// identity rule. The renderer emits ONLY allowlisted fields (the portable core:
// name, description, and readonly where the harness documents it). The
// capability-restriction safety rule lives in `renderAgent` (format-agnostic):
// if the canonical manifest ACTIVELY sets a field that RESTRICTS capability
// (readonly: true) and the target's allowlist cannot express it, the dispatcher
// refuses to emit a more-capable agent and returns a skip with a loud reason
// instead, before either format renderer runs.

import {
  CAPABILITY_RESTRICTING_FIELDS,
  surfaceCanExpressField,
  type CustomAgentField,
  type CustomAgentsSurface,
} from '../../agents/index.ts'
import { finalizeArtifactContent } from '../../validation.ts'
import { type CanonicalAgent } from '../parse.ts'
import { renderCodexTomlAgent } from './codex-toml.ts'
import { renderedPath, type RenderOutcome } from './shared.ts'

/**
 * Whether a restricting field is set to a VALUE that actually narrows
 * capability. Presence is not enough: `readonly: false` is the permissive
 * default and restricts nothing. Only when this returns true does an allowlist
 * that cannot express the field force a skip (renderer) or a reader-conflict
 * error (planner). A field that is never capability-restricting (name,
 * description) is not a key here; the predicate is consulted only for
 * CAPABILITY_RESTRICTING_FIELDS members.
 */
const RESTRICTING_FIELD_ACTIVE: Record<
  (typeof CAPABILITY_RESTRICTING_FIELDS)[number],
  (agent: CanonicalAgent) => boolean
> = {
  readonly: (agent) => agent.readonly === true,
}

/** The restricting fields an agent actively sets (value-aware, not presence). */
function activeRestrictingFields(agent: CanonicalAgent): CustomAgentField[] {
  return CAPABILITY_RESTRICTING_FIELDS.filter((field) =>
    RESTRICTING_FIELD_ACTIVE[field](agent),
  )
}

/** Serializes a string value as a YAML scalar, quoting when it carries specials. */
function yamlScalar(value: string): string {
  if (/^[\w.\-/ ]+$/.test(value) && value.trim() === value) {
    return value
  }
  return JSON.stringify(value)
}

/**
 * The shared capability-restriction gate, run for EVERY render format before the
 * format-specific body renderer. A restricting field the agent sets but the
 * surface cannot emit (e.g. `readonly: true` on a harness that does not document
 * it AND lacks a readonlyFrontmatter alternative) makes the rendered agent MORE
 * capable than intended, so this returns a skip rather than dropping the field.
 * Returns null when the surface can express every restriction the agent actively
 * sets, so the format renderer may proceed.
 */
function capabilityRestrictionSkip(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
): { kind: 'skip'; reason: string } | null {
  for (const field of activeRestrictingFields(agent)) {
    if (!surfaceCanExpressField(surface, field)) {
      return {
        kind: 'skip',
        reason:
          `${surface.targetId} cannot express the capability-restricting field "${field}" ` +
          `that agent "${agent.name}" sets; skipped to avoid emitting a more-capable agent`,
      }
    }
  }
  return null
}

/**
 * Renders one canonical agent for one harness surface, or skips it. Runs the
 * format-agnostic capability gate first, then dispatches to the surface's render
 * format (markdown+YAML for every harness but Codex; flat TOML for Codex).
 *
 * Capability-restriction safety: a restricting field the agent sets but the
 * surface cannot emit makes the rendered agent MORE capable than intended, so
 * this returns a skip rather than dropping the field.
 */
function renderAgent(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
): RenderOutcome {
  const skip = capabilityRestrictionSkip(agent, surface)
  if (skip) return skip

  if (surface.renderFormat === 'codexToml') {
    return renderCodexTomlAgent(agent, surface)
  }
  return renderMarkdownAgent(agent, surface)
}

/** Emits the md+YAML body for an agent the capability gate already cleared. */
function renderMarkdownAgent(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
): RenderOutcome {
  const allowed = new Set(surface.allowedFields)

  const lines: string[] = ['---']

  // Identity: frontmatter harnesses carry `name`; filename harnesses derive it
  // from the basename and must not also carry a (possibly divergent) name key.
  if (surface.identity === 'frontmatter' && allowed.has('name')) {
    lines.push(`name: ${yamlScalar(agent.name)}`)
  }
  if (allowed.has('description')) {
    lines.push(`description: ${yamlScalar(agent.description)}`)
  }
  if (allowed.has('readonly') && agent.readonly !== undefined) {
    lines.push(`readonly: ${agent.readonly}`)
  }
  // Harness-default frontmatter the surface declares (e.g. opencode's
  // `mode: subagent`): emitted verbatim after the allowlisted fields, with no
  // harness-specific literal here. These keys are harness-internal and never
  // read from canonical frontmatter, so the registry owns the value and the
  // renderer stays generic. Empty for every harness that declares none.
  for (const [key, value] of Object.entries(surface.defaultFrontmatter)) {
    lines.push(`${key}: ${value}`)
  }
  // When the agent actively sets `readonly: true` AND the surface provides a
  // readonlyFrontmatter fragment (an alternative harness mechanism, e.g. opencode's
  // `permission` map) AND `readonly` is NOT natively in allowedFields, emit the
  // fragment as a one-level nested YAML map. The native-readonly path (Cursor) uses
  // the allowedFields branch above and is unaffected.
  if (
    agent.readonly === true &&
    surface.readonlyFrontmatter != null &&
    !allowed.has('readonly')
  ) {
    for (const [outerKey, innerMap] of Object.entries(
      surface.readonlyFrontmatter,
    )) {
      lines.push(`${outerKey}:`)
      for (const [innerKey, innerValue] of Object.entries(innerMap)) {
        lines.push(`  ${innerKey}: ${yamlScalar(innerValue)}`)
      }
    }
  }

  lines.push('---', '', agent.body.trim())

  return {
    kind: 'file',
    rootRelativePath: renderedPath(agent, surface),
    content: finalizeArtifactContent(lines.join('\n')),
  }
}

export { activeRestrictingFields, renderAgent }
export { renderedPath } from './shared.ts'
export type { RenderOutcome } from './shared.ts'
