import { buildClaudeCodeMcpArtifact } from './claude-code.ts'
import { buildCodexMcpArtifact } from './codex/index.ts'
import { buildCursorMcpArtifact } from './cursor.ts'
import { buildJunieMcpArtifact } from './junie.ts'
import {
  buildOpencodeMcpArtifact,
  collectOpencodeMcpDiagnostics,
} from './opencode.ts'
import { type McpConfig } from '../mcp/validator.ts'
import { type AgentMcpDiagnosticCollector } from './mcp-diagnostics.ts'

type AgentId = 'opencode' | 'claudeCode' | 'codex' | 'cursor' | 'junie'
type AgentMcpOutputFamily = 'codexToml' | 'opencode' | 'mcpServers'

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
  /** File path for generated instruction copy, relative to Agentplan root. */
  path: string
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
   * Per-target runtime compatibility diagnostics for otherwise valid config.
   * Distinct from output validation: these flag risks the syntactic shape
   * cannot detect (provider-side OAuth client support, etc.). Returns
   * Diagnostic[] so the renderer never re-parses a string and per-server
   * detail rides on `source` instead of being baked into the summary. The
   * input carries only the servers this adapter will actually emit on its
   * artifact, so a server disabled for one target via `mcp.targets` never
   * reaches that target's adapter.
   */
  collectDiagnostics?: AgentMcpDiagnosticCollector
}

type Agent = {
  id: AgentId
  /** Config key under `harnesses` for bridge activation; differs from `id` only where a legacy key is preserved (e.g. `claude` for `claudeCode`). Null for MCP-only packages with no bridge surfaces. */
  harnessConfigId: string | null
  detection: AgentDetection | null
  instructions: AgentInstructionSurface | null
  skills: AgentSkillBridge | null
  mcp: AgentMcpSurface | null
}

const AGENTS: Agent[] = [
  {
    id: 'opencode',
    harnessConfigId: null,
    detection: {
      globalConfigPaths: ['.config/opencode'],
    },
    instructions: null,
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
    harnessConfigId: 'claude',
    detection: {
      globalConfigPaths: ['.claude', '.claude.json'],
    },
    instructions: {
      path: 'CLAUDE.md',
    },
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
    harnessConfigId: null,
    detection: {
      globalConfigPaths: ['.codex'],
    },
    instructions: null,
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
    harnessConfigId: null,
    detection: {
      globalConfigPaths: ['.cursor'],
    },
    instructions: null,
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
    harnessConfigId: 'junie',
    detection: {
      globalConfigPaths: ['.junie'],
    },
    instructions: {
      path: '.junie/guidelines.md',
    },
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
]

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

export { AGENTS, AGENT_MCP_TARGET_IDS, getAgent }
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
