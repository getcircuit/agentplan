// Shared types and path helpers every custom-agent renderer (markdown, Codex
// TOML) uses. Kept separate so a format renderer never imports its sibling, and
// so the file-path rule (identity + suffix) lives in one place.

import { type CustomAgentsSurface } from '../../agents/index.ts'
import { type CanonicalAgent } from '../parse.ts'

/** The file one render produces, or a skip explaining why the agent was withheld. */
type RenderOutcome =
  | { kind: 'file'; rootRelativePath: string; content: string }
  | { kind: 'skip'; reason: string }

/** The rendered basename for an agent on a surface: identity + the file suffix. */
function renderedFileName(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
): string {
  return `${agent.name}${surface.fileSuffix}`
}

/** The root-relative path the rendered file lands at. */
function renderedPath(
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
): string {
  return `${surface.dir}/${renderedFileName(agent, surface)}`
}

export { renderedFileName, renderedPath }
export type { RenderOutcome }
