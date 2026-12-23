import type {
  CustomAgentExtensionSignal,
  CustomAgentTraitBindings,
} from '../custom-agents/trait-bindings.ts'
import type { HarnessMcpDiagnosticCollector } from './mcp-diagnostics.ts'
import type { McpServer } from '../mcp/validator.ts'
import type { JsoncBirthOptions } from '../artifacts/jsonc-strategy.ts'
import type { CanonicalAgent } from '../custom-agents/parse.ts'
import type { Diagnostic } from '../diagnostics.ts'

/** The stable harness ids Agentplan exposes in configuration and reports. */
type HarnessId =
  | 'opencode'
  | 'claude-code'
  | 'codex'
  | 'cursor'
  | 'junie'
  | 'gemini'
  | 'copilot'
  | 'pi'
  | 'antigravity'

/** The shared root instruction filename read by AGENTS-convention harnesses. */
const CANONICAL_AGENTS_FILENAME = 'AGENTS.md'

type HarnessDetection = {
  globalConfigPaths: string[]
  /** Warn when another path exists but the first path is missing. */
  expectFirstPath?: true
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
      containerPath: [string, ...string[]]
      format: 'json'
      birth?: JsoncBirthOptions
      migrateEntries?: McpDefinition['migrateEntries']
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
  /** The home-relative file a config in the home folder writes, or null. */
  homePath: string | null
}

type SkillsSurface = {
  homeOnly: boolean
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
  homeOnly: boolean
  kind: 'mcp'
  surfaceId: string
  artifactPath: string
  collectDiagnostics?: HarnessMcpDiagnosticCollector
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

type HarnessFilesSurface = {
  kind: 'harnessFiles'
  surfaceId: string
  root: string
}

type Surface =
  | InstructionSurface
  | SkillsSurface
  | McpSurface
  | CustomAgentsSurface
  | SettingsSurface
  | HarnessFilesSurface

type SurfaceDefinitionBase = {
  id?: string
}

type InstructionDefinition = SurfaceDefinitionBase & {
  path: string
  ambient?: boolean
  /**
   * The file, relative to the home folder, that this agent reads in every
   * project, such as `.codex/AGENTS.md`. A config in the home folder writes it
   * instead of `path`. Omit it when the agent has no such file on disk.
   */
  homePath?: string
}

type SkillsDefinition = SurfaceDefinitionBase & {
  /** Only a config in the home folder can write this path. */
  homeOnly?: true
  path: string
}

type McpDefinition = {
  /** Only a config in the home folder can write these servers. */
  homeOnly?: true
  /** Top-level JSON object key or TOML table key containing server entries. */
  containerKey: string
  /** Additional object keys below the top-level key in a JSON document. */
  nestedContainerKeys?: string[]
  /** Wraps the JSON strategy to move existing entries to a new location. */
  migrateEntries?: (
    strategy: import('../artifacts/owned-entry.ts').OwnedEntryFormatStrategy,
  ) => import('../artifacts/owned-entry.ts').OwnedEntryFormatStrategy
  mapServer: OwnedEntryServerMapper
  disabled?: 'omit' | 'map'
  fieldOrder?: string[]
  birth?: JsoncBirthOptions
  diagnostics?: HarnessMcpDiagnosticCollector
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

type HarnessFilesDefinition = SurfaceDefinitionBase & {
  root: string
}

type HarnessSurfaceDefinitions = {
  instructions?: InstructionDefinition[]
  skills?: SkillsDefinition[]
  configs?: ConfigDefinition[]
  customAgents?: CustomAgentsDefinition[]
  harnessFiles?: HarnessFilesDefinition[]
}

type HarnessDefinition = {
  id: HarnessId
  label: string
  detection: HarnessDetection | null
  surfaces: HarnessSurfaceDefinitions
}

/** A complete harness declaration, owned and exported by one adapter module. */
type Harness = {
  id: HarnessId
  label: string
  detection: HarnessDetection | null
  surfaces: Surface[]
}

/** One declared surface paired with the adapter that owns and gates it. */
type HarnessSurfaceRow<T extends Surface = Surface> = {
  harness: Harness
  surface: T
}

export { CANONICAL_AGENTS_FILENAME }
export type {
  Harness,
  HarnessDefinition,
  HarnessDetection,
  HarnessId,
  HarnessSurfaceDefinitions,
  HarnessSurfaceRow,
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
  HarnessFilesDefinition,
  HarnessFilesSurface,
  OwnedEntryServerMapper,
  ResolvedField,
  ResolvedFrontmatter,
  RenderOutcome,
  SettingsSurface,
  SkillsDefinition,
  SkillsSurface,
  Surface,
}
