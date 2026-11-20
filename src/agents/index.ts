import path from 'node:path'

import { CANONICAL_AGENTS_FILENAME } from './contract.ts'
import type {
  Agent,
  AgentId,
  AgentSurfaceRow,
  CustomAgentsSurface,
  InstructionSurface,
  McpSurface,
  SettingsSurface,
  SkillsSurface,
  Surface,
} from './contract.ts'

import { agent as opencodeAgent } from './opencode.ts'
import { agent as claudeCodeAgent } from './claude-code.ts'
import { agent as codexAgent } from './codex/index.ts'
import { agent as cursorAgent } from './cursor.ts'
import { agent as junieAgent } from './junie.ts'
import { agent as geminiAgent } from './gemini.ts'
import { agent as copilotAgent } from './copilot.ts'
import { agent as piAgent } from './pi.ts'

const AGENTS: Agent[] = [
  opencodeAgent,
  claudeCodeAgent,
  codexAgent,
  cursorAgent,
  junieAgent,
  geminiAgent,
  copilotAgent,
  piAgent,
]

/**
 * Every registered agent id. The root `targets` gate spans all surfaces an
 *  agent owns, so gate validation and the schema enum key off this, not the
 *  MCP-only subset.
 */
const AGENT_IDS = AGENTS.map((agent) => agent.id)

const AGENT_ID_SET: ReadonlySet<string> = new Set<string>(AGENT_IDS)

/** Every declared surface paired with the adapter that owns and gates it. */
function surfaceRows(agents: readonly Agent[] = AGENTS): AgentSurfaceRow[] {
  return agents.flatMap((agent) =>
    agent.surfaces.map((surface) => ({ agent, surface })),
  )
}

/**
 * Narrows an arbitrary string (e.g. a lock harness key, which can carry any
 * value) to a registered AgentId. Lets readers filter unknown keys instead of
 * blindly casting a string to AgentId.
 */
function isAgentId(value: string): value is AgentId {
  return AGENT_ID_SET.has(value)
}

/**
 * Every mcp surface across all agents, in registry order. The single source for
 * the owned-entry planner, the lock/list/doctor projections, and the schema
 * target enum.
 */
function mcpSurfaces(
  agents: readonly Agent[] = AGENTS,
): AgentSurfaceRow<McpSurface>[] {
  return surfaceRows(agents).filter(
    (row): row is AgentSurfaceRow<McpSurface> => row.surface.kind === 'mcp',
  )
}

/**
 * Resolves one MCP surface by its registry identity.
 *
 * @throws When no registered MCP surface has that identity.
 */
function getMcpSurface(surfaceId: string): McpSurface {
  const row = mcpSurfaces().find(
    ({ surface }) => surface.surfaceId === surfaceId,
  )

  if (!row) {
    throw new Error(`unknown Agentplan MCP surface: ${surfaceId}`)
  }

  return row.surface
}

/**
 * Every settings surface across all agents, in registry order. The single source
 * for the derived `SETTINGS_TARGETS` list (`src/settings/settings-targets.ts`),
 * which projects each row into the settings-target shape and computes reserved
 * keys by a by-path scan over the mcp surfaces.
 */
function settingsSurfaces(
  agents: readonly Agent[] = AGENTS,
): AgentSurfaceRow<SettingsSurface>[] {
  return surfaceRows(agents).filter(
    (row): row is AgentSurfaceRow<SettingsSurface> =>
      row.surface.kind === 'settings',
  )
}

/** Instruction surfaces an agent declares, in registry order. */
function instructionSurfaces(agent: Agent): InstructionSurface[] {
  return agent.surfaces.filter(
    (surface): surface is InstructionSurface => surface.kind === 'instruction',
  )
}

/** Skills bridge surfaces an agent declares, in registry order. */
function skillsSurfaces(agent: Agent): SkillsSurface[] {
  return agent.surfaces.filter(
    (surface): surface is SkillsSurface => surface.kind === 'skills',
  )
}

/** The mcp surfaces an agent declares, in registry order. */
function agentMcpSurfaces(agent: Agent): McpSurface[] {
  return agent.surfaces.filter(
    (surface): surface is McpSurface => surface.kind === 'mcp',
  )
}

/** Every customAgents surface across all agents, in registry order. */
function customAgentsSurfaces(
  agents: readonly Agent[] = AGENTS,
): AgentSurfaceRow<CustomAgentsSurface>[] {
  return surfaceRows(agents).filter(
    (row): row is AgentSurfaceRow<CustomAgentsSurface> =>
      row.surface.kind === 'customAgents',
  )
}

const AGENT_MCP_TARGET_IDS = [
  ...new Set(mcpSurfaces().map(({ agent }) => agent.id)),
]

/**
 * Every mcp surface id, in registry order. Each materializing surface keys by
 * this independent identity; its declaring adapter supplies the coarse gate.
 */
const AGENT_MCP_SURFACE_IDS = mcpSurfaces().map(
  ({ surface }) => surface.surfaceId,
)

function getAgent(id: AgentId): Agent {
  const agent = AGENTS.find((candidate) => candidate.id === id)

  if (!agent) {
    throw new Error(`unknown Agentplan agent: ${id}`)
  }

  return agent
}

/**
 * The human-facing name for an agent id, falling back to the id itself for an
 * id outside the registry (a target gate can name an unknown agent). Keeps
 * presentation in one place so no surface hard-codes "Claude Code".
 */
function agentLabel(id: string): string {
  return AGENTS.find((candidate) => candidate.id === id)?.label ?? id
}

/**
 * The non-canonical instruction paths agentplan writes as bridges for this
 * agent, in registry order. Empty when the agent reads the canonical AGENTS.md
 * directly. An agent may own several instruction bridges.
 */
function agentBridgeInstructionPaths(agent: Agent): string[] {
  return instructionSurfaces(agent)
    .filter((surface) => surface.path !== CANONICAL_AGENTS_FILENAME)
    .map((surface) => surface.path)
}

/**
 * True when agentplan generates a bridge for this agent: a non-canonical
 * instruction bridge, a skills bridge, or both. Agents without one read the
 * canonical AGENTS.md and `.agents/skills/` directly.
 */
function agentNeedsBridge(agent: Agent): boolean {
  return (
    skillsSurfaces(agent).length > 0 ||
    agentBridgeInstructionPaths(agent).length > 0
  )
}

/**
 * Unique basenames of every ambient instruction surface across all agents,
 * sorted for stable output. These are the filenames an AGENTS-convention
 * harness auto-loads from anywhere in the tree, so a skill package that ships
 * one leaks it into every session. Derived from the registry: adding a harness
 * (or its ambient instruction file) updates the reserved-file guard with no
 * parallel list to keep in sync.
 */
function reservedInstructionBasenames(): string[] {
  const basenames = new Set<string>()

  for (const agent of AGENTS) {
    for (const surface of instructionSurfaces(agent)) {
      if (surface.ambient) {
        basenames.add(path.posix.basename(surface.path))
      }
    }
  }

  return [...basenames].sort()
}

/**
 * True when a path stays inside the Agentplan repo root when joined and written:
 * not absolute, not `~`-home-anchored, and not escaping upward after
 * normalization. Every harness write target is materialized by joining it onto
 * the root, so any of those forms would clobber a file OUTSIDE the repo. Sibling
 * of the ledger's `isContainedRelativePath`, hardened with the tilde check
 * because a write target that reaches into the user's home is exactly the
 * cross-repo escape this guards against.
 */
function isRepoContainedWritePath(value: string): boolean {
  if (path.isAbsolute(value)) return false
  if (value.startsWith('~')) return false
  const normalized = path.normalize(value)

  return normalized !== '..' && !normalized.startsWith(`..${path.sep}`)
}

/**
 * Every path field on a surface that agentplan WRITES to (a file, an instruction bridge,
 * a symlink location, or a native subagent dir), joined onto the repo root at
 * materialization. The exhaustive switch over the surface union forces a new
 * surface kind (or a new write-path field) to be classified here rather than
 * silently escaping the containment guard. A skills surface's `target` is
 * excluded on purpose: it is the symlink's POINTER (legitimately `../.agents/…`),
 * not a location agentplan writes to.
 */
function surfaceWritePaths(surface: Surface): string[] {
  // eslint-disable-next-line default-case -- The return type requires every surface kind to be handled.
  switch (surface.kind) {
    case 'instruction':
      return [surface.path]
    case 'skills':
      return [surface.path]
    case 'mcp':
      return [surface.artifactPath]
    case 'customAgents':
      return [surface.dir]
    case 'settings':
      // A settings surface materializes into its fixed co-authored file, so its
      // write path is `artifactPath` — mirroring mcp (both are owned-entry files
      // agentplan co-authors, guarded whole-file by OWNED_ENTRY_SURFACE_PATHS).
      return [surface.artifactPath]
    case 'nativeFiles':
      // Attribution only: concrete writes come from sources.files and are
      // containment-checked after expansion.
      return []
  }
}

/**
 * Asserts every write-target path in the registry stays inside the repo root.
 * Detection only: it throws a named error the moment a surface declares an
 * absolute, home-anchored, or `..`-escaping write path, so an unvetted
 * cross-repo write target fails loudly at generate time instead of silently
 * clobbering a file in another repo. All write targets are repo-relative today;
 * a home/absolute artifact path needs the cross-repo ownership design first.
 */
function assertRegistryWritePathsContained(): void {
  for (const agent of AGENTS) {
    for (const surface of agent.surfaces) {
      for (const writePath of surfaceWritePaths(surface)) {
        if (!isRepoContainedWritePath(writePath)) {
          throw new Error(
            `${agent.id} surface declares write path '${writePath}' that escapes the repo root; a home/absolute artifact path needs the cross-repo ownership design before it can ship safely.`,
          )
        }
      }
    }
  }
}

export {
  AGENTS,
  AGENT_IDS,
  AGENT_MCP_SURFACE_IDS,
  AGENT_MCP_TARGET_IDS,
  assertRegistryWritePathsContained,
  isRepoContainedWritePath,
  surfaceWritePaths,
  agentBridgeInstructionPaths,
  agentLabel,
  agentMcpSurfaces,
  agentNeedsBridge,
  customAgentsSurfaces,
  getAgent,
  getMcpSurface,
  instructionSurfaces,
  isAgentId,
  mcpSurfaces,
  reservedInstructionBasenames,
  settingsSurfaces,
  skillsSurfaces,
  surfaceRows,
}
