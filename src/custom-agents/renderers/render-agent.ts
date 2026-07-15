import type {
  AgentSurfaceRow,
  CustomAgentsSurface,
  RenderOutcome,
} from '../../agents/contract.ts'
import type { CanonicalAgent } from '../parse.ts'
import { resolveFrontmatter } from './traits.ts'

/** Resolves portable traits once, then calls the surface's native serializer. */
function renderAgent(
  agent: CanonicalAgent,
  target: AgentSurfaceRow<CustomAgentsSurface>,
): RenderOutcome {
  const resolved = resolveFrontmatter(agent, target)

  if (resolved.kind === 'skip') return resolved

  const { surface } = target

  return surface.renderer.render(agent, surface, resolved)
}

export { renderAgent }
