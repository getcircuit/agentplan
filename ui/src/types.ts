// The exact shapes resolveState returns and config-edit accepts on the server.
// The UI renders straight from this; it never reads config of its own. These
// mirror src/resolve-state.ts byte for byte.

export type Provenance = 'inherited' | 'user'

export type PreferenceState = 'enabled' | 'disabled' | 'inherit'

export type Exposure = 'global' | 'scoped'

// The cascade layer a preference rule belongs to. Classified once in core
// (resolve-state.ts), carried on /state, and only rendered here.
export type RuleKind = 'default' | 'path-glob' | 'name-glob' | 'skillset' | 'name' | 'path'

export type SkillReason = {
  pattern: string
  kind: RuleKind
  label: string
}

// One skill from the lock, enriched with its description and the winning rule.
// Lock fields are all optional because the lock entry shape is loose.
export type Skill = {
  name?: string
  // The skill folder from the project root: its identity and exact-path key.
  sourcePath?: string
  // The folder a scoped skill applies to, which prefixes its name.
  scope?: string
  materialization?: string
  enabled?: boolean
  matchedBy?: string
  description: string | null
  skillsets: string[]
  reason: SkillReason | null
  provenance: Provenance | null
  // The declared source root that claims this skill, tagged in core. The UI
  // groups skills by it and reads a root's members by it, never re-deriving.
  sourceRoot?: string | null
}

export type Harness = {
  harnessId: string
  // The human-facing harness label from the registry.
  label: string
  state: PreferenceState
  // Whether the harness looks installed on this machine right now.
  detected: boolean
  provenance: Provenance
  // The effective enabled verdict the engine's gate computed (explicit-enabled
  // wins over detection, explicit-disabled loses, otherwise detection decides).
  // The UI reads this instead of re-deriving the gate, then layers a pending
  // optimistic toggle on top.
  effectiveEnabled: boolean
}

export type Skillset = {
  name: string
  state: PreferenceState
}

// One merged skill preference rule. `key` is the raw preference key: `*`
// (global), a path glob (eg. `skills/**`, a whole source root), a name
// glob (eg. `team-*`), `skillset:<name>`, a skill name, or an exact skill path.
// The UI reads this to show group-rule state and the user's override set, and to drive bulk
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
  materializedHarnesses: string[]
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
  // Instruction sources only: dedicated bridge audiences; absent means universal.
  harnesses?: string[]
  // Instruction sources only: stable identity when a path has several audiences.
  key?: string
  // Custom-agent sources only: the tool-owned, always-on built-in root
  // (`.agentplan/agents`), read regardless of config and not removable, so the UI
  // marks it implicit rather than as a removable inherited source.
  implicit?: boolean
  // Skill sources only: `global` links the skill directly, `scoped` prefixes its
  // name with its folder.
  exposure?: Exposure
  // Skill sources only: the path glob key selecting every skill under this root,
  // which the group master writes.
  ruleKey?: string
  // Skill sources only: whether `path` is a glob, decided once in core so the UI never re-tests it.
  isGlob?: boolean
  // Skill sources only: the workspace-relative directories this root resolves to.
  // A literal root resolves to itself (or nothing when missing); a glob resolves
  // to every directory it matches. Empty means nothing on disk.
  matched?: string[]
  // Instruction sources only. `files` are the files this pattern contributes to
  // AGENTS.md (empty when it contributes nothing). `matched` are every file the
  // pattern matches on disk. It can exceed `files` when an earlier source for
  // the same audience already claimed a match. `covered` means the source does
  // match files but contributes none after first-match deduplication.
  // `resolution` is the single verdict the badge renders, decided in core.
  // `contents` maps each matched file to its text (capped) for read-only display.
  match?: {
    files: string[]
    isGlob: boolean
    covered: boolean
    matched: string[]
    excluded?: string[]
    resolution: 'files' | 'covered' | 'excluded' | 'matches-nothing' | 'not-found'
    contents: Record<string, string>
  }
}

// A skill-plan problem as it crosses the wire. Mirrors the engine's SkillProblem:
// a stable code (external-staleness vs a hard error) plus the prose. The UI does
// not classify from these; the engine already projected them into `issues`. The
// code rides along so the shape stays a faithful copy of the engine's result.
export type SkillProblem = {
  code: 'external-staleness' | 'error'
  message: string
}

export type SkillsPlan = {
  status: 'synced' | 'out-of-sync'
  enabled: number
  disabled: number
  total: number
  problems: SkillProblem[]
  globalSkills: string[]
  skills: Skill[]
  unmanagedRuntimeSkills: string[]
}

// The narrow UI-facing MCP disk view. The dashboard only needs to know which
// declared servers drifted (to flag their rows); the raw per-target MCP
// internals the engine carries never cross into a rendered UI fact.
export type DiskMcp = {
  // Names of declared MCP servers whose materialized artifact drifted from the plan.
  driftedServers: string[]
}

// The dashboard section an issue routes to. Mirrors the engine's IssueSection.
export type IssueSection =
  | 'skills'
  | 'mcp'
  | 'instructions'
  | 'harnesses'
  | 'custom-agents'

// One issue exactly as the engine projects it on /state: severity, the human
// entity and message, and the section are all decided in core. `anchorKey` is
// the stable per-section key of the offending row (a server or agent name), or
// null; the UI turns it into a DOM anchor. The UI never re-derives any of this.
export type ProjectedIssue = {
  id: string
  section: IssueSection
  severity: 'error' | 'warning'
  entity: string
  message: string
  anchorKey: string | null
  action?: 'regenerate'
}

// The fate of one canonical agent on one harness, decided by the engine planner
// and only rendered here. `written` is materialized; the rest explain why a file
// was not written, never re-derived in the UI.
export type CustomAgentStatus =
  | 'written'
  | 'skipped-capability'
  | 'reader-conflict'
  | 'disabled'
  | 'not-detected'

// One harness's verdict for an agent. `label` is the human-facing harness label
// from the registry (the agent id's `label`); `artifactPath` is set only when
// the status is `written`.
export type CustomAgentHarness = {
  surfaceId: string
  label: string
  status: CustomAgentStatus
  artifactPath: string | null
}

// One resolved canonical agent: its identity, where it was parsed from, and the
// per-harness rows the detail panel renders.
export type CustomAgent = {
  name: string
  description: string
  sourcePath: string
  harnesses: CustomAgentHarness[]
}

export type ResolvedState = {
  config: {
    path: string
    // Whether the config lives in the home folder, where agentplan writes each
    // agent's user-level instruction file instead of AGENTS.md.
    atHome: boolean
    skills: Skill[]
    harnesses: Harness[]
    skillsets: Skillset[]
    mcp: McpServer[]
    sources: { skills: Source[]; instructions: Source[] }
    // The merged skill rule map (`*`, path globs, names, `skillset:`, and exact
    // paths), each with provenance. Reads group-rule state
    // and the user's override set; drives bulk control and reset-to-default.
    preferences: Preference[]
    // The state each group key falls back to with its own rule removed, so the
    // UI can write group rules minimally without re-deriving the cascade.
    groupAmbients: Record<string, 'enabled' | 'disabled'>
  }
  plan: { skills: SkillsPlan | null }
  disk: {
    mcp: DiskMcp | null
  }
  environment: { harnesses: Array<{ id: string; label: string; detected: boolean }> }
  // The custom-agents surface, read-only. `sources` are the declared source roots
  // (inherited and user, like skill sources); `agents` are the resolved canonical
  // agents with their per-harness rows. Empty arrays drive the empty state.
  customAgents: { sources: Source[]; agents: CustomAgent[] }
  // Every dashboard issue, projected by the engine from the same skills/MCP/
  // custom-agent facts the CLI formats. The UI renders it directly.
  issues: ProjectedIssue[]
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
  | { kind: 'harness.set'; harnessId: string; state: 'enabled' | 'disabled' }
  | { kind: 'harness.unset'; harnessId: string }
  | { kind: 'source.skill.add'; exposure: Exposure; path: string }
  | { kind: 'source.skill.remove'; exposure: Exposure; path: string }
  | { kind: 'source.instruction.add'; pattern: string; harnesses?: string[] }
  | { kind: 'source.instruction.remove'; pattern: string; harnesses?: string[] }
  | { kind: 'mcp.set'; name: string; server: McpServerDef }
  | { kind: 'mcp.edit'; name: string; changes: McpServerEdit }
  | { kind: 'mcp.remove'; name: string }
  | { kind: 'mcp.enable'; name: string; enabled: boolean }
  | { kind: 'config.reset' }

export type MutationResponse = { state: ResolvedState; warnings: string[] }
