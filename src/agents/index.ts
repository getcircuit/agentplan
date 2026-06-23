import path from 'node:path'

import { buildClaudeCodeMcpArtifact } from './claude-code.ts'
import { buildCodexMcpArtifact } from './codex/index.ts'
import { buildCursorMcpArtifact } from './cursor.ts'
import { buildGeminiMcpArtifact } from './gemini.ts'
import { buildJunieMcpArtifact } from './junie.ts'
import {
  buildOpencodeMcpArtifact,
  collectOpencodeMcpDiagnostics,
} from './opencode.ts'
import { type McpConfig } from '../mcp/validator.ts'
import { type AgentMcpDiagnosticCollector } from './mcp-diagnostics.ts'

type AgentId =
  | 'opencode'
  | 'claudeCode'
  | 'codex'
  | 'cursor'
  | 'junie'
  | 'gemini'
type AgentMcpOutputFamily = 'codexToml' | 'opencode' | 'mcpServers'

/**
 * The canonical instruction file every AGENTS-convention harness reads from the
 * repo root. An instruction surface at this path needs no bridge: the base
 * generator already writes it. Any other path is a managed bridge copy.
 */
const CANONICAL_AGENTS_FILENAME = 'AGENTS.md'

type AgentMcpArtifact = {
  content: string
}

type AgentDetection = {
  /**
   * Home-relative config paths that signal the tool is installed (e.g.
   * `.config/opencode`, `.claude`). The harness is auto-detected when any of
   * these exists under the user's home directory. Every supported harness
   * declares its own global config location here.
   */
  globalConfigPaths: string[]
}

type AgentInstructionSurface = {
  /**
   * Instruction file the harness reads, relative to the Agentplan root. When it
   * is not the canonical AGENTS.md, agentplan writes a bridge copy at this path.
   */
  path: string
  /**
   * True when the harness auto-applies any copy of this file found anywhere in
   * the tree: the AGENTS-convention basenames (AGENTS.md, CLAUDE.md, GEMINI.md).
   * Ambient files are the skill-package leak the reserved-file guard flags, a
   * copy inside a skill package is force-loaded into every session. A
   * fixed-location instruction file (.junie/guidelines.md) is not ambient: the
   * harness reads only the root copy, so a nested one is inert.
   */
  ambient: boolean
}

type AgentSkillBridge = {
  /** Symlink path for the harness skill bridge, relative to Agentplan root. */
  path: string
  /** Symlink target relative to the bridge parent directory. */
  target: string
}

type AgentMcpSurface = {
  targetId: AgentId
  artifactPath: string
  /** Selects the renderer/validator family for this target's artifact. */
  outputFamily: AgentMcpOutputFamily
  supportsDisabledEntries: boolean
  /** Null marks a known-but-not-yet-materialized target (skipped, never written). */
  buildArtifact: ((mcp: McpConfig) => AgentMcpArtifact) | null
  /**
   * Per-target runtime compatibility diagnostics for otherwise valid config:
   * risks the output validator cannot see (provider-side OAuth client
   * support, etc.). See AgentMcpDiagnosticInput for what the collector
   * receives and the pre-filtering contract.
   */
  collectDiagnostics?: AgentMcpDiagnosticCollector
}

type Agent = {
  id: AgentId
  /** Human-facing harness name. The `id` is the stable key; this is what the
   *  UI and CLI show, so `claudeCode` reads as "Claude Code". */
  label: string
  detection: AgentDetection | null
  /**
   * Instruction files this harness reads. May be empty when it reads the
   * canonical AGENTS.md natively (opencode), or list only the canonical file
   * (Codex and Cursor declare it so the reserved-file guard sees their ambient
   * AGENTS.md). agentplan writes a bridge only for a surface whose path is not
   * the canonical file. Ambient surfaces also drive the reserved-file guard.
   */
  instructions: AgentInstructionSurface[]
  skills: AgentSkillBridge | null
  mcp: AgentMcpSurface | null
}

const AGENTS: Agent[] = [
  {
    id: 'opencode',
    label: 'opencode',
    detection: {
      globalConfigPaths: ['.config/opencode'],
    },
    instructions: [],
    skills: null,
    mcp: {
      targetId: 'opencode',
      artifactPath: 'opencode.json',
      outputFamily: 'opencode',
      supportsDisabledEntries: true,
      buildArtifact: buildOpencodeMcpArtifact,
      collectDiagnostics: collectOpencodeMcpDiagnostics,
    },
  },
  {
    id: 'claudeCode',
    label: 'Claude Code',
    detection: {
      globalConfigPaths: ['.claude', '.claude.json'],
    },
    instructions: [{ path: 'CLAUDE.md', ambient: true }],
    skills: {
      path: '.claude/skills',
      target: '../.agents/skills',
    },
    mcp: {
      targetId: 'claudeCode',
      artifactPath: '.mcp.json',
      outputFamily: 'mcpServers',
      supportsDisabledEntries: false,
      buildArtifact: buildClaudeCodeMcpArtifact,
    },
  },
  {
    id: 'codex',
    label: 'Codex',
    detection: {
      globalConfigPaths: ['.codex'],
    },
    instructions: [{ path: CANONICAL_AGENTS_FILENAME, ambient: true }],
    skills: null,
    mcp: {
      targetId: 'codex',
      artifactPath: '.codex/config.toml',
      outputFamily: 'codexToml',
      supportsDisabledEntries: true,
      buildArtifact: buildCodexMcpArtifact,
    },
  },
  {
    id: 'cursor',
    label: 'Cursor',
    detection: {
      globalConfigPaths: ['.cursor'],
    },
    instructions: [{ path: CANONICAL_AGENTS_FILENAME, ambient: true }],
    skills: null,
    mcp: {
      targetId: 'cursor',
      artifactPath: '.cursor/mcp.json',
      outputFamily: 'mcpServers',
      supportsDisabledEntries: false,
      buildArtifact: buildCursorMcpArtifact,
    },
  },
  {
    id: 'junie',
    label: 'Junie',
    detection: {
      globalConfigPaths: ['.junie'],
    },
    instructions: [{ path: '.junie/guidelines.md', ambient: false }],
    skills: {
      path: '.junie/skills',
      target: '../.agents/skills',
    },
    mcp: {
      targetId: 'junie',
      artifactPath: '.junie/mcp/mcp.json',
      outputFamily: 'mcpServers',
      supportsDisabledEntries: false,
      buildArtifact: buildJunieMcpArtifact,
    },
  },
  {
    id: 'gemini',
    label: 'Gemini',
    detection: {
      globalConfigPaths: ['.gemini'],
    },
    instructions: [{ path: 'GEMINI.md', ambient: true }],
    skills: null,
    mcp: {
      targetId: 'gemini',
      artifactPath: '.gemini/settings.json',
      outputFamily: 'mcpServers',
      // Gemini persists enablement in a separate file, not as a settings.json
      // field, so there is no in-file disabled stub to own.
      supportsDisabledEntries: false,
      buildArtifact: buildGeminiMcpArtifact,
    },
  },
]

/** Every registered agent id. The root `targets` gate spans all surfaces an
 *  agent owns, so gate validation and the schema enum key off this, not the
 *  MCP-only subset. */
const AGENT_IDS = AGENTS.map((agent) => agent.id)

const AGENT_MCP_TARGET_IDS = AGENTS.flatMap((agent) =>
  agent.mcp ? [agent.mcp.targetId] : [],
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
 * The non-canonical instruction path agentplan writes as a bridge for this
 * agent, or null when it reads the canonical AGENTS.md directly. No agent
 * declares more than one bridge instruction today; the first one wins.
 */
function agentBridgeInstructionPath(agent: Agent): string | null {
  return (
    agent.instructions.find(
      (surface) => surface.path !== CANONICAL_AGENTS_FILENAME,
    )?.path ?? null
  )
}

/**
 * True when agentplan generates a bridge for this agent: a non-canonical
 * instruction copy, a skills bridge, or both. Agents without one read the
 * canonical AGENTS.md and `.agents/skills/` directly.
 */
function agentNeedsBridge(agent: Agent): boolean {
  return Boolean(agent.skills) || agentBridgeInstructionPath(agent) !== null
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
    for (const surface of agent.instructions) {
      if (surface.ambient) {
        basenames.add(path.posix.basename(surface.path))
      }
    }
  }
  return [...basenames].sort()
}

export {
  AGENTS,
  AGENT_IDS,
  AGENT_MCP_TARGET_IDS,
  CANONICAL_AGENTS_FILENAME,
  agentBridgeInstructionPath,
  agentLabel,
  agentNeedsBridge,
  getAgent,
  reservedInstructionBasenames,
}
export type {
  AgentDetection,
  AgentMcpArtifact,
  AgentInstructionSurface,
  AgentMcpOutputFamily,
  AgentMcpSurface,
  Agent,
  AgentId,
  AgentSkillBridge,
}
export type {
  AgentMcpDiagnosticCollector,
  AgentMcpDiagnosticInput,
} from './mcp-diagnostics.ts'
