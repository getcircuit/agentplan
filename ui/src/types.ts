// The exact shapes resolveState returns and config-edit accepts on the server.
// The UI renders straight from this; it never reads config of its own. These
// mirror features/agentplan/src/resolve-state.ts byte for byte.

export type Provenance = 'inherited' | 'user'

export type PreferenceState = 'enabled' | 'disabled' | 'inherit'

export type Exposure = 'global' | 'scoped'

// The cascade layer a preference rule belongs to. Classified once in core
// (resolve-state.ts), carried on /state, and only rendered here.
export type RuleKind =
  | 'default'
  | 'source'
  | 'group'
  | 'cross-cutting'
  | 'skillset'
  | 'exact'

export type SkillReason = {
  pattern: string
  via: string
  kind: RuleKind
  label: string
}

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
  // The authoritative namespace and source root, tagged in core. The UI groups by
  // `namespace` and reads a source root's members by `sourceRoot`, never re-deriving.
  namespace?: string
  sourceRoot?: string | null
}

export type Target = {
  agentId: string
  // Human harness name (`claudeCode` renders as "Claude Code").
  label: string
  state: PreferenceState
  active: boolean
  provenance: Provenance
}

export type Skillset = {
  name: string
  state: PreferenceState
}

// One merged skill preference rule. `key` is the raw preference key: `*`
// (global), `<namespace>:*` (namespace wildcard, e.g. `shared:*`), `source:<root>`
// (a whole source root), `skillset:<name>`, or an exact skill key. The UI reads
// this to show group-rule state and the user's override set, and to drive bulk
// enable/disable (write a wildcard rule) and reset-to-default (unset a rule).
export type Preference = {
  key: string
  state: 'enabled' | 'disabled'
  provenance: Provenance
  kind: RuleKind
}

// Secret values (env/header values) are never sent; only their KEYS are, so the
// UI can show that a server reads `GITHUB_TOKEN` without ever carrying its value.
export type McpServer = {
  name: string
  type: 'local' | 'remote' | null
  enabled: boolean
  provenance: Provenance
  materializedTargets: string[]
  // Local transport, non-secret.
  command?: string
  args?: string[]
  cwd?: string
  // Names (never values) of the environment variables a local server reads.
  envKeys?: string[]
  // Remote transport, non-secret.
  url?: string
  // Names (never values) of the headers a remote server sends.
  headerKeys?: string[]
  // Whether a remote server is configured with OAuth.
  oauth?: boolean
}

// Every declared source is shown, even one that resolves to nothing, so a
// typo'd path or a glob matching no files is visible rather than silently dropped.
export type Source = {
  path: string
  provenance: Provenance
  // Skill sources only: `global` links the skill directly, `scoped` namespaces it.
  exposure?: Exposure
  // Skill sources only: whether `path` is a glob, decided once in core so the UI never re-tests it.
  isGlob?: boolean
  // Skill sources only: the workspace-relative directories this root resolves to.
  // A literal root resolves to itself (or nothing when missing); a glob resolves
  // to every directory it matches. Empty means nothing on disk.
  matched?: string[]
  // Instruction sources only. `files` are the files this pattern contributes to
  // AGENTS.md (empty when it contributes nothing). `matched` are every file the
  // pattern matches on disk: for a literal it equals `files` (itself, or empty);
  // for a glob it can exceed `files` when an earlier pattern already claimed some
  // (those extras are covered). `covered` is true for a glob that DOES match
  // files on disk but whose every match was already contributed by an earlier
  // pattern: it is redundant, not dead, and must not read as an error.
  // `resolution` is the single verdict the badge renders, decided in core.
  // `contents` maps each matched file to its text (capped) for read-only display.
  match?: {
    files: string[]
    isGlob: boolean
    covered: boolean
    matched: string[]
    resolution: 'files' | 'covered' | 'matches-nothing' | 'not-found'
    contents: Record<string, string>
  }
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
    // The merged skill rule map (global `*`, namespace `ns:*`, `source:`,
    // `skillset:`, and exact keys), each with provenance. Reads group-rule state
    // and the user's override set; drives bulk control and reset-to-default.
    preferences: Preference[]
    // The state each group key falls back to with its own rule removed, so the
    // UI can write group rules minimally without re-deriving the cascade.
    groupAmbients: Record<string, 'enabled' | 'disabled'>
  }
  plan: { skills: SkillsPlan | null }
  disk: {
    mcp: DiskMcp | null
    harnesses: Record<string, { active: boolean; reason: string }>
  }
  environment: { agents: Array<{ id: string; label: string; detected: boolean }> }
}

// The MCP server definition the server writes when you save an mcp.set op (ADD
// only). We only send the fields the chosen transport needs; the server fills
// defaults. New servers have no pre-existing secrets, so a whole-def write is safe.
// `type` is never written (inferred from command/url; the validator rejects it),
// and `enabled` is omitted because a declared server is enabled by default.
export type McpServerDef =
  | { command?: string; args?: string[]; cwd?: string; env?: Record<string, string> }
  | { url?: string; headers?: Record<string, string> }

// A field-level patch of an existing MCP server. Only present keys are written;
// absent keys are left untouched, so secret values the UI never saw survive. A
// scalar set to `null` clears that field. For env/headers, a value sets a key,
// `null` removes just that key, and untouched keys keep their secret values.
export type McpServerEdit = {
  command?: string | null
  args?: string[] | null
  cwd?: string | null
  url?: string | null
  env?: Record<string, string | null>
  headers?: Record<string, string | null>
}

export type ConfigOp =
  | { kind: 'skill.set'; key: string; state: 'enabled' | 'disabled' }
  | { kind: 'skill.unset'; key: string }
  | { kind: 'skillset.set'; name: string; state: 'enabled' | 'disabled' }
  | { kind: 'target.set'; agentId: string; state: 'enabled' | 'disabled' }
  | { kind: 'target.unset'; agentId: string }
  | { kind: 'source.skill.add'; exposure: Exposure; path: string }
  | { kind: 'source.skill.remove'; exposure: Exposure; path: string }
  | { kind: 'source.instruction.add'; pattern: string }
  | { kind: 'source.instruction.remove'; pattern: string }
  | { kind: 'mcp.set'; name: string; server: McpServerDef }
  | { kind: 'mcp.edit'; name: string; changes: McpServerEdit }
  | { kind: 'mcp.remove'; name: string }
  | { kind: 'mcp.enable'; name: string; enabled: boolean }
  | { kind: 'config.reset' }

export type MutationResponse = { state: ResolvedState; warnings: string[] }
