// The exact shapes resolveState returns and config-edit accepts on the server.
// The UI renders straight from this; it never reads config of its own. These
// mirror features/agentplan/src/resolve-state.ts byte for byte.

export type Provenance = 'inherited' | 'user'

export type PreferenceState = 'enabled' | 'disabled' | 'inherit'

export type Exposure = 'global' | 'scoped'

export type SkillReason = { pattern: string; via: string }

// One skill from the lock, enriched with its description and the winning rule.
// Lock fields are all optional because the lock entry shape is loose.
export type Skill = {
  name?: string
  source?: string
  sourcePath?: string
  materialization?: string
  enabled?: boolean
  matchedBy?: string
  description: string | null
  skillsets: string[]
  reason: SkillReason | null
  provenance: Provenance | null
}

export type Target = {
  agentId: string
  state: PreferenceState
  active: boolean
  provenance: Provenance
}

export type Skillset = {
  name: string
  state: PreferenceState
}

export type McpServer = {
  name: string
  type: 'local' | 'remote' | null
  enabled: boolean
  provenance: Provenance
  materializedTargets: string[]
}

export type Source = {
  path: string
  provenance: Provenance
  exposure?: Exposure
}

export type SkillsPlan = {
  status: 'synced' | 'out-of-sync'
  enabled: number
  disabled: number
  total: number
  problems: string[]
  globalSkills: string[]
  skills: Skill[]
  unmanagedRuntimeSkills: string[]
}

export type DiagnosticSeverity = 'error' | 'warning' | 'notice'

export type DiagnosticFix =
  | { kind: 'run'; command: string }
  | { kind: 'edit'; path: string; instruction: string }
  | { kind: 'note'; text: string }

export type Diagnostic = {
  severity: DiagnosticSeverity
  code: string
  summary: string
  detail?: string
  source?: string
  fix?: DiagnosticFix
}

export type DiskMcp = {
  configPath: string
  servers: Array<{
    name: string
    enabled: boolean
    type?: 'local' | 'remote'
    desiredTargets: string[]
    materializedTargets: string[]
    omittedTargets: string[]
  }>
  targets: Array<{
    targetId: string
    artifactPath: string
    artifactState: string
    status: string
    reason: string
  }>
  desiredTargets: string[]
  materializedTargets: string[]
  skippedUserOwnedArtifacts: string[]
  divergedManagedArtifacts: string[]
  staleManagedArtifacts: string[]
  diagnostics: Diagnostic[]
}

export type ResolvedState = {
  config: {
    path: string
    skills: Skill[]
    targets: Target[]
    skillsets: Skillset[]
    mcp: McpServer[]
    sources: { skills: Source[]; instructions: Source[] }
  }
  plan: { skills: SkillsPlan | null }
  disk: {
    mcp: DiskMcp | null
    harnesses: Record<string, { active: boolean; reason: string }>
  }
  environment: { agents: Array<{ id: string; detected: boolean }> }
}

// The MCP server definition the server writes when you save an mcp.set op. We
// only send the fields the chosen transport needs; the server fills defaults.
export type McpServerDef =
  | { enabled: true; type: 'local'; command?: string; args: string[]; env?: Record<string, string> }
  | { enabled: true; type: 'remote'; url?: string; headers?: Record<string, string> }

export type ConfigOp =
  | { kind: 'skill.set'; key: string; state: 'enabled' | 'disabled' }
  | { kind: 'skill.unset'; key: string }
  | { kind: 'skillset.set'; name: string; state: 'enabled' | 'disabled' }
  | { kind: 'target.set'; agentId: string; state: 'enabled' | 'disabled' }
  | { kind: 'source.skill.add'; exposure: Exposure; path: string }
  | { kind: 'source.skill.remove'; exposure: Exposure; path: string }
  | { kind: 'source.instruction.add'; pattern: string }
  | { kind: 'source.instruction.remove'; pattern: string }
  | { kind: 'mcp.set'; name: string; server: McpServerDef }
  | { kind: 'mcp.remove'; name: string }
  | { kind: 'mcp.enable'; name: string; enabled: boolean }

export type Change = {
  path: string
  verb: 'written' | 'removed' | 'linked' | 'unlinked'
}

export type MutationResponse = { state: ResolvedState; warnings: string[] }

export type GenerateResponse = MutationResponse & { changes: Change[] }
