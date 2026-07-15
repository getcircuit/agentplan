import type {
  CustomAgentExtensionSignal,
  CustomAgentTraitBindings,
} from '../custom-agents/trait-bindings.ts'
import type { AgentMcpDiagnosticCollector } from './mcp-diagnostics.ts'
import type { McpServer } from '../mcp/validator.ts'
import type { CanonicalAgent } from '../custom-agents/parse.ts'
import type { Diagnostic } from '../diagnostics.ts'

/** The stable target keys Agentplan exposes in configuration and locks. */
type AgentId =
  | 'opencode'
  | 'claudeCode'
  | 'codex'
  | 'cursor'
  | 'junie'
  | 'gemini'
  | 'copilot'
  | 'pi'

/** The shared root instruction filename read by AGENTS-convention harnesses. */
const CANONICAL_AGENTS_FILENAME = 'AGENTS.md'

type AgentDetection = {
  globalConfigPaths: string[]
}

type OwnedEntryServerMapper = (server: McpServer, name: string) => unknown

type McpSecretReference = {
  pattern: RegExp
  example: string
}

type ConfigDoctorInput = {
  rootDir: string
  artifactPath: string
  managedEntries: Record<string, unknown>
  gitTracked: boolean
  readHomeFile: (homeRelativePath: string) => string | undefined
}

type ConfigDoctorHook = (input: ConfigDoctorInput) => Diagnostic[]

type McpEntryLocation =
  | {
      containerPath: [string]
      format: 'json'
      birth?: { schema: string }
    }
  | {
      containerPath: [string]
      format: 'toml'
      fieldOrder?: string[]
    }

type InstructionSurface = {
  kind: 'instruction'
  surfaceId: string
  path: string
  ambient: boolean
}

type SkillsSurface = {
  kind: 'skills'
  surfaceId: string
  path: string
  target: string
}

type CustomAgentsSurface = {
  kind: 'customAgents'
  surfaceId: string
  dir: string
  fileSuffix: string
  renderer: CustomAgentRenderer
  traits: CustomAgentTraitBindings
  crossReadsSurfaceIds: string[]
  ownDirWins: boolean
  extensionSignal: CustomAgentExtensionSignal | null
}

/** One format-neutral field produced by the portable trait pipeline. */
type ResolvedField =
  | { kind: 'scalar'; key: string; value: string; escape: boolean }
  | { kind: 'map'; key: string; entries: Array<{ key: string; value: string }> }

/** The renderer input after portable traits have been resolved for a surface. */
type ResolvedFrontmatter = {
  kind: 'resolved'
  fields: ResolvedField[]
  body: string
  diagnostics: Diagnostic[]
}

/** A rendered custom-agent file, or a safe refusal to emit one. */
type RenderOutcome =
  | {
      kind: 'file'
      rootRelativePath: string
      content: string
      diagnostics: Diagnostic[]
    }
  | { kind: 'skip'; reason: string }

type CustomAgentRender = (
  agent: CanonicalAgent,
  surface: CustomAgentsSurface,
  resolved: ResolvedFrontmatter,
) => RenderOutcome

/** One serialization choice: its format and implementation cannot drift apart. */
type CustomAgentRenderer = {
  format: 'markdown' | 'toml'
  render: CustomAgentRender
}

type McpSurface = {
  kind: 'mcp'
  surfaceId: string
  artifactPath: string
  collectDiagnostics?: AgentMcpDiagnosticCollector
  entryLocation: McpEntryLocation
  mapServer: OwnedEntryServerMapper
  secretReference?: McpSecretReference
  doctor?: ConfigDoctorHook
}

type SettingsSurface = {
  kind: 'settings'
  surfaceId: string
  artifactPath: string
  format: 'json' | 'toml'
}

type NativeFilesSurface = {
  kind: 'nativeFiles'
  surfaceId: string
  root: string
}

type Surface =
  | InstructionSurface
  | SkillsSurface
  | McpSurface
  | CustomAgentsSurface
  | SettingsSurface
  | NativeFilesSurface

type SurfaceDefinitionBase = {
  id?: string
}

type InstructionDefinition = SurfaceDefinitionBase & {
  path: string
  ambient?: boolean
}

type SkillsDefinition = SurfaceDefinitionBase & {
  path: string
}

type McpDefinition = {
  /** Top-level JSON object key or TOML table key containing server entries. */
  containerKey: string
  mapServer: OwnedEntryServerMapper
  disabled?: 'omit' | 'map'
  fieldOrder?: string[]
  birth?: { schema: string }
  diagnostics?: AgentMcpDiagnosticCollector
  secrets?: McpSecretReference
  doctor?: ConfigDoctorHook
}

type ConfigDefinition = SurfaceDefinitionBase & {
  path: string
  format: 'json' | 'toml'
  mcp?: McpDefinition
  /** Whether `sources.settings` may target this native config file. */
  settingsTarget?: true
}

type CustomAgentsDefinition = SurfaceDefinitionBase & {
  directory: string
  suffix?: string
  renderer?: CustomAgentRenderer
  traits: CustomAgentTraitBindings
  /** Custom-agent surface ids this harness also reads. */
  reads?: string[]
  ownDirectoryWins?: boolean
  extension?: CustomAgentExtensionSignal
}

type NativeFilesDefinition = SurfaceDefinitionBase & {
  root: string
}

type AgentSurfaceDefinitions = {
  instructions?: InstructionDefinition[]
  skills?: SkillsDefinition[]
  configs?: ConfigDefinition[]
  customAgents?: CustomAgentsDefinition[]
  nativeFiles?: NativeFilesDefinition[]
}

type AgentDefinition = {
  id: AgentId
  label: string
  detection: AgentDetection | null
  surfaces: AgentSurfaceDefinitions
}

/** A complete harness declaration, owned and exported by one adapter module. */
type Agent = {
  id: AgentId
  label: string
  detection: AgentDetection | null
  surfaces: Surface[]
}

/** One declared surface paired with the adapter that owns and gates it. */
type AgentSurfaceRow<T extends Surface = Surface> = {
  agent: Agent
  surface: T
}

export { CANONICAL_AGENTS_FILENAME }
export type {
  Agent,
  AgentDefinition,
  AgentDetection,
  AgentId,
  AgentSurfaceDefinitions,
  AgentSurfaceRow,
  ConfigDefinition,
  ConfigDoctorHook,
  ConfigDoctorInput,
  CustomAgentRender,
  CustomAgentRenderer,
  CustomAgentsDefinition,
  CustomAgentsSurface,
  InstructionDefinition,
  InstructionSurface,
  McpEntryLocation,
  McpDefinition,
  McpSecretReference,
  McpSurface,
  NativeFilesDefinition,
  NativeFilesSurface,
  OwnedEntryServerMapper,
  ResolvedField,
  ResolvedFrontmatter,
  RenderOutcome,
  SettingsSurface,
  SkillsDefinition,
  SkillsSurface,
  Surface,
}
