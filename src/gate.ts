import type { AgentId } from './agents/index.ts'

// The one shared per-agent gate preference. Surface-neutral: a root `targets`
// entry sets this for instructions, skills, MCP, and custom agents alike, so it
// lives at the gate layer, not under `mcp/`.
type TargetPreference = 'enabled' | 'disabled'

// 'explicit' marks a gate set by a root `targets` entry; 'detected' marks one
// the agent earned by host detection; 'default' marks the disabled fallback for
// an undetected agent with no explicit entry.
type McpPreferenceSource = 'explicit' | 'detected' | 'default'

/**
 * The one shared per-agent gate, resolved once from the root `targets` map and
 * the detected-agent set. Every surface planner (harness bridges, MCP, custom
 * agents) consumes it; each surface then ANDs its own intrinsic precondition
 * (only MCP has one: servers must be declared). See ADR 0002, Constraint A.
 *
 * This lives at the surface-neutral layer, not under `mcp/`, because the gate is
 * cross-surface enable/disable logic, not MCP-specific. Keeping it here lets
 * `mcp/` stay a leaf that nothing in the harness or custom-agents path imports
 * for a runtime value.
 *
 *   gate(agent) = explicit targets[agent] if present, else (detected ? enabled : disabled)
 */
type AgentGate = {
  value: TargetPreference
  source: McpPreferenceSource
}

function resolveAgentGate(
  agentId: AgentId,
  targets: Record<string, TargetPreference>,
  detected: boolean,
): AgentGate {
  const explicit = targets[agentId]

  if (explicit) {
    return { value: explicit, source: 'explicit' }
  }

  if (detected) {
    return { value: 'enabled', source: 'detected' }
  }

  return { value: 'disabled', source: 'default' }
}

export { resolveAgentGate }
export type { AgentGate, McpPreferenceSource, TargetPreference }
