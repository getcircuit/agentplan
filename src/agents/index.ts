import path from 'node:path'

// Each MCP adapter owns its own operational facts (entry location, per-server
// mapper, env-reference regex) and exports them; this registry imports those
// values to populate each harness's McpSurface, so the adapter is the single
// source of truth (design-07 `.3`/`.11`). The entry location (container path +
// format + optional birth) is now one descriptor from which both the splice
// strategy and the reserved container key derive — see `entryLocation` below.
// These are runtime value imports from the adapter modules — the same shape as
// the diagnostics collectors already imported here — and none of the adapters
// import this module's AGENTS array back, so there is no runtime cycle.
import {
  CLAUDE_CODE_ENV_REFERENCE,
  collectClaudeCodeMcpDiagnostics,
  mapClaudeCodeServerEntry,
} from './claude-code.ts'
import {
  mapCopilotServerEntry,
  VSCODE_ENV_REFERENCE,
  VSCODE_INPUTS_KEY,
  VSCODE_MCP_CONTAINER_KEY,
} from './copilot.ts'
import { CURSOR_ENV_REFERENCE, mapCursorServerEntry } from './cursor.ts'
import { GEMINI_ENV_REFERENCE, mapGeminiOwnedEntry } from './gemini.ts'
import { JUNIE_ENV_REFERENCE, mapJunieServerEntry } from './junie.ts'
import { MCP_SERVERS_CONTAINER_KEY } from './mcp-servers.ts'
import {
  collectOpencodeMcpDiagnostics,
  mapOpencodeServerEntry,
  OPENCODE_ENV_REFERENCE,
  OPENCODE_MCP_CONTAINER_KEY,
  OPENCODE_SCHEMA_URL,
} from './opencode.ts'
import type { AgentMcpDiagnosticCollector } from './mcp-diagnostics.ts'
// Codex's TOML container key lives with the TOML strategy (its format home);
// imported here to populate the resolver-only codex McpSurface's entry location.
// toml-strategy.ts imports nothing from this registry, so no runtime cycle.
import { CODEX_MCP_CONTAINER_KEY } from '../artifacts/toml-strategy.ts'
// Type-only (erased at build, so no runtime cycle): the per-server mapper type
// the McpSurface `mapServer` slot references, and the entry-location descriptor
// its `entryLocation` slot carries (its shared builder lives in that module).
import type {
  McpEntryLocation,
  OwnedEntryServerMapper,
} from '../mcp/owned-entry-targets.ts'

type AgentId =
  | 'opencode'
  | 'claudeCode'
  | 'codex'
  | 'cursor'
  | 'junie'
  | 'gemini'
  | 'copilot'
  | 'pi'

/**
 * The canonical instruction file every AGENTS-convention harness reads from the
 * repo root. An instruction surface at this path needs no bridge: the base
 * generator already writes it. Any other path is a managed bridge copy.
 */
const CANONICAL_AGENTS_FILENAME = 'AGENTS.md'

type AgentDetection = {
  /**
   * Home-relative config paths that signal the tool is installed (e.g.
   * `.config/opencode`, `.claude`). The harness is auto-detected when any of
   * these exists under the user's home directory. Every supported harness
   * declares its own global config location here.
   */
  globalConfigPaths: string[]
}

/**
 * One capability an agent declares, as a discriminated union over `kind`. An
 * agent owns an array of these; the projections (HARNESSES, schema,
 * lock, list, doctor) filter the array by `kind`. One agent may own several
 * surfaces of the same kind (e.g. a future Copilot with multiple mcp surfaces),
 * so surface identity is decoupled from agent identity: a materializing surface
 * carries its own `surfaceId`, while the coarse `targets.<agentId>` gate still
 * keys by the agent's `targetId`.
 *
 * The `customAgents` kind (see CustomAgentsSurface below) is one such
 * materializing surface: it renders per-agent definition files into each
 * harness's native subagent directory (e.g. `.github/agents/*.agent.md`), one
 * file per canonical agent. Every agent in the registry declares one.
 */
type InstructionSurface = {
  kind: 'instruction'
  /**
   * Stable identity for this instruction surface, unique across all surfaces.
   * Decoupled from the agent id so one agent can own several instruction
   * surfaces; for every agent today it equals the agent id, keeping output
   * byte-identical.
   */
  surfaceId: string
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

type SkillsSurface = {
  kind: 'skills'
  /**
   * Stable identity for this skills surface, unique across all surfaces.
   * Decoupled from the agent id so one agent can own several skills surfaces;
   * for every agent today it equals the agent id, keeping output byte-identical.
   */
  surfaceId: string
  /** Symlink path for the harness skill bridge, relative to Agentplan root. */
  path: string
  /** Symlink target relative to the bridge parent directory. */
  target: string
}

/**
 * One harness's custom-agent (subagent) definition surface. Every markdown
 * harness that supports subagents owns one. The canonical typed manifest is
 * resolved once from the configured sources, then this surface's renderer emits
 * the harness-native file (one per canonical agent) over an allowlisted field
 * set. The per-file lock keys by `custom-agent:${surfaceId}:${agentName}`, so a
 * user-edited agent file is preserved and a stale one is removed independently.
 */
type CustomAgentsSurface = {
  kind: 'customAgents'
  /** Stable identity for this surface, unique across all surfaces. */
  surfaceId: string
  /** The agent id whose `targets.<agentId>` entry gates this surface. */
  targetId: AgentId
  /** Native directory the harness reads its subagent files from, root-relative. */
  dir: string
  /** File extension/suffix appended to the agent identity (`.md` or `.agent.md`). */
  fileSuffix: string
  /**
   * Output format the renderer emits. `markdown` is the lingua-franca md+YAML
   * shape every harness but Codex uses; `codexToml` emits a flat TOML document
   * (`.codex/agents/<name>.toml`) mapping the canonical body to
   * `developer_instructions`. The capability-restriction skip and reader-aware
   * rules are format-agnostic and run before either renderer.
   */
  renderFormat: 'markdown' | 'codexToml'
  /**
   * Where the harness reads the agent's identity from. `frontmatter` keeps the
   * canonical `name` in the rendered frontmatter; `filename` derives identity
   * from the file basename (opencode, Pi) and omits `name` from frontmatter.
   */
  identity: 'frontmatter' | 'filename'
  /**
   * The frontmatter fields this harness documents. The renderer emits only
   * these; a canonical field outside the allowlist is dropped (when advisory)
   * or fails the target (when it restricts capability; see renderers/markdown).
   */
  allowedFields: CustomAgentField[]
  /**
   * Frontmatter keys this harness adds by default, emitted verbatim by the
   * markdown renderer after the allowlisted fields. The renderer is generic: it
   * emits whatever the surface declares, with no harness-specific literal. No
   * harness declares one today: opencode's former `mode: subagent` default moved
   * to the `surfacing` descriptor (the surface trait owns `mode` now). Kept as a
   * generic slot for a future harness whose constant frontmatter carries no
   * canonical trait. The value is harness-specific and never read from canonical
   * frontmatter, so it lives here rather than in the manifest.
   */
  defaultFrontmatter: Record<string, string>
  /**
   * The frontmatter fragment this harness emits to express `readonly: true` when
   * it has no native `readonly` field. A one-level nested YAML map: each key maps
   * to a record of leaf key-value pairs (e.g. `{ permission: { edit: 'deny', bash:
   * 'deny' } }` for opencode). When set, a surface that lacks `readonly` in its
   * `allowedFields` can still express the read-only restriction via this fragment
   * instead of skipping the agent. Unset for every harness that either expresses
   * `readonly` natively (Cursor) or has no supported mechanism at all.
   */
  readonlyFrontmatter?: Record<string, Record<string, string>>
  /**
   * How this harness expresses the canonical `surface` trait, as registry DATA
   * rather than a harness literal baked into the renderer. `key` is the
   * frontmatter key the harness reads (opencode: `mode`); `delegate` and
   * `primary` are the verbatim values for the two surfacing intents (opencode:
   * `subagent` and `all`). When set, the surface trait emits a scalar
   * `key: <delegate|primary>` on the default slot. The `delegate` value also
   * covers an agent that omits `surface`, so a harness that previously emitted a
   * fixed default frontmatter key now models it here and stays byte-identical.
   * Unset for every harness that does not surface subagents on a primary surface.
   */
  surfacing?: { key: string; delegate: string; primary: string }
  /**
   * How this harness supports running a custom agent as the session PRIMARY (the
   * agent driving the whole session, not a delegate). Grounded in
   * docs/design/extraction/harness-invocation-matrix.md, which found primacy
   * lives in three different places across harnesses:
   *   - `in-file`: opencode expresses it as a frontmatter field; the `surfacing`
   *     descriptor already emits `mode: all`, so the surface trait handles it and
   *     no notice fires.
   *   - `invocation`: Claude Code and Copilot support it, but as a LAUNCH command
   *     (`claude --agent <name>`, `copilot --agent=<name>`), never a file
   *     property. The surface trait emits no field and attaches an Afford notice
   *     naming the agent and the concrete command (`<name>` substituted).
   *   - `none`: Cursor, Gemini, Codex, Pi, Junie have no primary concept for
   *     custom agents. The surface trait emits no field and attaches a Drop
   *     notice; the agent still renders as a delegate.
   */
  primarySupport: PrimarySupport
  /**
   * Other custom-agent surfaceIds this harness AUTO-LOADS in addition to its own
   * dir (a sibling-dir cross-read). The scan-graph resolves each id to its
   * registered `dir`, so the cross-read FACT lives here on the harness that does
   * it, not as a literal in the engine. Empty for every harness that reads only
   * its own dir. An offer-to-import (Junie) is a user-gated copy, not an auto
   * read, so it stays empty here.
   */
  crossReadsSurfaceIds: string[]
  /**
   * True when this harness's own native dir wins a same-name collision against
   * any sibling dir it cross-reads. Every currently supported harness documents
   * own-dir-first precedence, so the default is `true`. A future harness that
   * lacks documented precedence should set this to `false`: the scan-graph will
   * then flag duplicate definitions that cannot be safely deduped.
   */
  ownDirWins: boolean
  /**
   * Best-effort gate: a harness whose subagent support is extension-provided
   * (Pi). Null for harnesses with first-class support. When set, the target is
   * skipped with a reason unless the signal is detected on the host.
   */
  extensionSignal: CustomAgentExtensionSignal | null
}

/**
 * The placeholder in an `invocation` command template, substituted with the
 * canonical agent name when the Afford notice is rendered. Kept as a single
 * literal so the descriptor data and the substitution site cannot drift.
 */
const PRIMARY_COMMAND_NAME_TOKEN = '<name>'

/**
 * How a harness supports running a custom agent as the session primary, as a
 * discriminated union over `kind` (see `CustomAgentsSurface.primarySupport`).
 *   - `in-file`: expressed as a frontmatter field (opencode, via `surfacing`).
 *   - `invocation`: a launch command, not a file property (Claude Code,
 *     Copilot). `command` is the verbatim template carrying
 *     `PRIMARY_COMMAND_NAME_TOKEN`, substituted with the agent name at render.
 *   - `none`: no primary concept for custom agents (Cursor, Gemini, Codex, Pi,
 *     Junie).
 */
type PrimarySupport =
  | { kind: 'in-file' }
  | { kind: 'invocation'; command: string }
  | { kind: 'none' }

/**
 * Quotes an agent name for safe inclusion in a copy-pasteable POSIX shell
 * command. The parser only requires name == filename stem, so a name may contain
 * spaces or shell metacharacters; substituting it bare would yield a broken or
 * unsafe command (e.g. `claude --agent route reviewer`). A name that is already a
 * safe shell token is emitted bare so the common case stays unchanged; anything
 * else is single-quoted, with embedded single quotes escaped as the POSIX
 * '\'' sequence (close quote, escaped quote, reopen quote).
 */
function shellQuoteAgentName(agentName: string): string {
  if (/^[A-Za-z0-9_./-]+$/.test(agentName)) return agentName
  return `'${agentName.replaceAll("'", "'\\''")}'`
}

/** Substitutes the agent name into an `invocation` command template. */
function primaryInvocationCommand(
  primarySupport: PrimarySupport,
  agentName: string,
): string {
  if (primarySupport.kind !== 'invocation') {
    throw new Error(
      'primaryInvocationCommand requires an invocation descriptor',
    )
  }

  // Quote before substitution: wrapping only the name value keeps both command
  // shapes correct (`--agent <name>` and `--agent=<name>`).
  return primarySupport.command.replaceAll(
    PRIMARY_COMMAND_NAME_TOKEN,
    shellQuoteAgentName(agentName),
  )
}

/**
 * A canonical frontmatter field a renderer may be asked to emit. The portable
 * core: `name`, `description`, `readonly`, and `surface`. Namespaced-token fields
 * (`model`, `tools`, `mcpServers`) are intentionally absent: their values differ
 * per harness, so they are no longer accepted canonically (see parse.ts).
 * `surface` is expressed through each harness's `surfacing` descriptor (registry
 * data), not via any harness's `allowedFields`, so it identifies the trait row
 * without ever appearing in a surface allowlist.
 */
type CustomAgentField = 'name' | 'description' | 'readonly' | 'surface'

/**
 * Fields that CAN restrict what a subagent may do. If the canonical manifest
 * sets one to a restricting VALUE and the target's allowlist cannot express it,
 * emitting the agent anyway would grant MORE capability than intended, so the
 * renderer fails that target with a loud reason rather than silently dropping
 * the restriction. Membership here is necessary but not sufficient: each field
 * is only restrictive at certain values (see RESTRICTING_FIELD_ACTIVE in
 * renderers/markdown.ts), so the field-list and the value-test are paired.
 *
 * Audited against the canonical portable core {name, description, readonly}:
 *   - readonly: restricts ONLY when `true` (write access removed). `false` is
 *     the permissive default and never restricts. The one portable restriction:
 *     a plain bool, not a namespaced token, so it survives across harnesses.
 *   - name, description: identity/matching text, never capability.
 *
 * The former members `tools` and `mcpServers` are gone with the namespaced-token
 * fields they named: those fields are no longer accepted canonically, so the
 * machinery now triggers via `readonly` alone.
 */
// `as const` narrows the element union to exactly this member, so the value-aware
// predicate (RESTRICTING_FIELD_ACTIVE) must key on it and only it; adding a member
// here forces a paired value-test, never a silent gap.
const CAPABILITY_RESTRICTING_FIELDS = [
  'readonly',
] as const satisfies readonly CustomAgentField[]

/**
 * Whether a surface can express a capability-restricting field. A surface
 * expresses the field when either its `allowedFields` lists it natively, OR it
 * declares a `readonlyFrontmatter` fragment that encodes the same restriction
 * via an alternative harness mechanism (e.g. opencode's `permission` map). The
 * single predicate for "can this harness express this restriction", shared by
 * the render gate and the cross-read reader-conflict check so they cannot
 * disagree. Only the `readonly` field has an alternative mechanism today.
 */
function surfaceCanExpressField(
  surface: CustomAgentsSurface,
  field: CustomAgentField,
): boolean {
  if (surface.allowedFields.includes(field)) return true
  if (field === 'readonly' && surface.readonlyFrontmatter != null) return true
  return false
}

/**
 * How to detect an extension-provided subagent layer (Pi). Pi subagents are not
 * core; they ship via the `pi-subagents` extension, so the target is gated on a
 * concrete install signal under the Pi home. The Pi home is `~/.pi/agent` by
 * default and is overridden by the `PI_CODING_AGENT_DIR` env var (pi.md section
 * 5), so signal paths are resolved relative to that home, not bare `~`.
 */
type CustomAgentExtensionSignal = {
  /**
   * Env var overriding the harness home directory (Pi: `PI_CODING_AGENT_DIR`).
   * When set, it replaces the default home; otherwise the default applies.
   */
  homeEnvVar: string
  /** The default harness home, relative to the user's home directory. */
  defaultHomeRelative: string
  /**
   * Paths under the resolved home whose presence proves the subagent extension
   * is installed. The first that exists satisfies the signal. These must be
   * SPECIFIC to the subagent layer (the extension's own dir), never a generic
   * `extensions/` dir that any unrelated extension would create.
   */
  homePaths: string[]
}

/**
 * One MCP surface an agent declares. Every MCP surface owns per-server entries
 * inside a user-owned native config file (design-04): the owned-entry planner
 * (see mcp/owned-entry-targets.ts) drives materialization from the per-server
 * mappers keyed by `surfaceId`. This registry row carries only the surface
 * identity plus its optional runtime diagnostics; the artifact shape lives with
 * the owned-entry surface registry.
 */
type McpSurface = {
  kind: 'mcp'
  /**
   * Stable identity for this MCP surface, unique across all surfaces. It keys
   * the owned-entry planner, the lock ledger, diagnostics, and list/doctor.
   * Decoupled from `targetId` so one agent can own several mcp surfaces; for
   * every harness today it equals the agent id.
   */
  surfaceId: string
  /**
   * The agent id whose `targets.<agentId>` entry gates this surface. The coarse
   * gate stays per-agent even when an agent owns multiple surfaces.
   */
  targetId: AgentId
  /**
   * The co-authored, USER-owned config file this surface splices its MCP server
   * entries into. agentplan owns ONLY its managed entries here, NEVER the whole
   * file (contrast a `*Artifact` path, a file agentplan owns wholesale).
   */
  artifactPath: string
  /**
   * Per-target runtime compatibility diagnostics for otherwise valid config:
   * risks the output validator cannot see (provider-side OAuth client
   * support, etc.). See AgentMcpDiagnosticInput for what the collector
   * receives and the pre-filtering contract.
   */
  collectDiagnostics?: AgentMcpDiagnosticCollector
  /**
   * Where this surface keeps its MCP server entries inside the co-authored config
   * file: the container path, format, and opencode's birth scaffolding, as ONE
   * descriptor. Both the splice strategy (via `buildMcpStrategy`) and the reserved
   * container key (`containerPath[0]`, projected as `mcpContainerKey`) derive from
   * this single source, so the key the splicer edits and the key the
   * settings-target registry reserves can never drift. Sourced from the harness
   * adapter (its container key const + format; opencode's schema URL).
   */
  entryLocation: McpEntryLocation
  /**
   * Maps one canonical MCP server to the value this surface writes under its
   * container, or `undefined` to omit it (a disabled server on a harness that
   * persists enablement outside the config). Present only for surfaces the
   * generic (JSONC) planner handles; Codex is resolver-only (plans through its
   * own path) and omits it.
   */
  mapServer?: OwnedEntryServerMapper
  /**
   * This harness's documented env-reference syntax as a regex, used by the
   * generic secrets gate. Present only for the JSONC surfaces the generic gate
   * scans; Codex runs its own TOML-specific gate and omits it.
   */
  envReference?: RegExp
}

/**
 * One settings surface an agent declares: a co-authored harness config file
 * agentplan owns per-KEY at the document root (design-06), the same ownership
 * class as an `mcp` surface but with the document root as its container instead
 * of a single key. `format` picks the JSON or TOML splicer; `reservedExtras` are
 * the FILE-SPECIFIC top-level keys a settings entry must never claim (VS Code's
 * `inputs`) beyond any MCP block key co-hosted on the same file (that key is
 * derived by-path from the mcp surfaces, not restated here).
 *
 * design-07 `.4` moves settings declarations onto each adapter and derives the
 * central `SETTINGS_TARGETS` list from these rows: the five settings-owning
 * harnesses (claudeCode, codex, opencode, gemini, copilot) each declare one here,
 * and `src/settings/settings-targets.ts` projects them (carrying each surface's
 * `targetId` through onto the `SettingsTarget` and computing `reservedKeys` by
 * the by-path MCP scan).
 */
type SettingsSurface = {
  kind: 'settings'
  /**
   * Stable identity for this settings surface, unique across all surfaces; keys
   * the lock ledger (`settings-entries:<surfaceId>`) and the doctor/list
   * projections. Equals the agent id for every harness today.
   */
  surfaceId: string
  /**
   * The agent id whose `targets.<agentId>` entry gates this surface — the coarse
   * per-agent gate every surface honors (mirrors the mcp surface's split).
   */
  targetId: AgentId
  /**
   * The co-authored, USER-owned config file this surface splices its managed
   * top-level keys into. agentplan owns ONLY its managed keys here, NEVER the
   * whole file (contrast a `*Artifact` path, a file agentplan owns wholesale).
   */
  artifactPath: string
  /** JSON for every settings target but codex, TOML for `.codex/config.toml`. */
  format: 'json' | 'toml'
  /**
   * File-specific top-level keys a settings entry must NOT target (VS Code's
   * `inputs`). The MCP block key of a co-hosted file is reserved separately by a
   * by-path scan over the mcp surfaces, so it is not restated here.
   */
  reservedExtras: string[]
}

/**
 * One harness's native-file TERRITORY: the dot-dir a `sources.files` `to` may
 * write into (design-05, "Harness attribution"). This surface is
 * ATTRIBUTION-ONLY. It declares a territory a native whole-file copy may target
 * and names the harness that owns it; it materializes NO fixed artifact of its
 * own. The concrete files that land inside `root` are USER-declared via
 * `sources.files`, each owned per-file with lock kind `native-file`
 * (design-05); this surface exists solely so `native-target.ts` can attribute an
 * expanded `to` to its owning harness without any derivation.
 *
 * `root` is a single dot-prefixed root-relative segment (`.claude`, `.opencode`).
 * It has no fixed materialized output path, so it contributes nothing to
 * `surfaceWritePaths`/`materializedOutputs` (see the documented no-op arms
 * there): a native file's containment and collision are checked per-`to` at plan
 * time (`native-files-plan.ts`), not from this surface.
 *
 * Why declared, not derived: design-07 makes every surface family adapter-owned;
 * this promotes the last one. The former `native-target` derivation read the
 * leading segment of each harness's `customAgents.dir`/`skills.path` and
 * hardcoded a `.github` exception (Copilot nests `.github/agents` under shared
 * repo infra, never a harness-private native root). Making the root an explicit
 * adapter declaration removes both the heuristic and the exception: Copilot's
 * native residue is `.github`, shared infra, so Copilot simply declares NO
 * `nativeFiles` surface — an omission, not a special case.
 */
type NativeFilesSurface = {
  kind: 'nativeFiles'
  /**
   * Stable identity for this surface, unique across all surfaces; equals the
   * agent id for every harness today.
   */
  surfaceId: string
  /**
   * The owning harness of a `sources.files` `to` resolved under this `root`, and
   * BOTH the attribution owner AND the gate. A `to` under this root materializes
   * only when `targets.<targetId>` is enabled; a disabled harness's native files
   * are skipped and any previously-written one is removed (content-hash-proven,
   * so a user-edited file is preserved) — exactly like every other whole-file
   * surface a disabled harness cleans up. Native files were the last surface not
   * yet gated by `targets`; that gate (design-05 deferred it) is now enforced in
   * `planNativeFiles`. Equals `surfaceId` for every harness today.
   */
  targetId: AgentId
  /**
   * The harness's native-file dot-dir: a single dot-prefixed, root-relative
   * segment (`.claude`, `.opencode`). A `sources.files` `to` under this root
   * attributes to `targetId`. The registry invariant test pins that every
   * `root` is a dot-prefixed single segment and no two agents share one.
   */
  root: string
}

// Naming convention across this codebase: `*Surface` is an adapter capability
// declaration (`McpSurface`, `SettingsSurface`, `InstructionSurface`, …);
// `*Target` is its resolved/projected destination row (`OwnedEntryMcpTarget`,
// `SettingsTarget`); `*Outputs` is a per-run built bundle handed to apply.
// `*Artifact` is a persisted lock/ledger member (`OwnedArtifact`,
// `OwnedEntryArtifact`, `NativeFileArtifact`), matching the lock's `artifacts`
// array key. `*Attribution`/`*Record`/`*Outcome`/`*Result`/`*Plan` keep their
// existing roles (`*Record`, e.g. `ArtifactLedgerRecord`, is a normalized
// ownership row projected from the lock, not one of the `artifacts[]` variants).
type Surface =
  | InstructionSurface
  | SkillsSurface
  | McpSurface
  | CustomAgentsSurface
  | SettingsSurface
  | NativeFilesSurface

type Agent = {
  id: AgentId
  /**
   * Human-facing harness name. The `id` is the stable key; this is what the
   *  UI and CLI show, so `claudeCode` reads as "Claude Code".
   */
  label: string
  detection: AgentDetection | null
  /**
   * Every capability this harness declares, as typed surface rows. Instruction
   * surfaces may be empty (the harness reads the canonical AGENTS.md natively)
   * or list only the canonical file (so the reserved-file guard sees their
   * ambient AGENTS.md). agentplan writes an instruction bridge only for a
   * surface whose path is not the canonical file.
   */
  surfaces: Surface[]
}

function instruction(
  path: string,
  ambient: boolean,
  surfaceId: string,
): InstructionSurface {
  return { kind: 'instruction', surfaceId, path, ambient }
}

/** Constructs a customAgents surface, defaulting the rarely-set flags. */
function customAgents(args: {
  surfaceId: string
  targetId: AgentId
  dir: string
  identity: 'frontmatter' | 'filename'
  allowedFields: CustomAgentField[]
  primarySupport: PrimarySupport
  fileSuffix?: string
  renderFormat?: 'markdown' | 'codexToml'
  defaultFrontmatter?: Record<string, string>
  readonlyFrontmatter?: Record<string, Record<string, string>>
  surfacing?: { key: string; delegate: string; primary: string }
  crossReadsSurfaceIds?: string[]
  extensionSignal?: CustomAgentExtensionSignal
  ownDirWins?: boolean
}): CustomAgentsSurface {
  return {
    kind: 'customAgents',
    surfaceId: args.surfaceId,
    targetId: args.targetId,
    dir: args.dir,
    fileSuffix: args.fileSuffix ?? '.md',
    renderFormat: args.renderFormat ?? 'markdown',
    identity: args.identity,
    allowedFields: args.allowedFields,
    defaultFrontmatter: args.defaultFrontmatter ?? {},
    readonlyFrontmatter: args.readonlyFrontmatter,
    surfacing: args.surfacing,
    primarySupport: args.primarySupport,
    crossReadsSurfaceIds: args.crossReadsSurfaceIds ?? [],
    extensionSignal: args.extensionSignal ?? null,
    ownDirWins: args.ownDirWins ?? true,
  }
}

/**
 * Constructs a nativeFiles surface. `surfaceId` and `targetId` both equal the
 * agent `id` (the 1:1 shape every harness has today); only `root` varies per
 * harness. See NativeFilesSurface for why the root is declared, not derived.
 */
function nativeFiles(id: AgentId, root: string): NativeFilesSurface {
  return { kind: 'nativeFiles', surfaceId: id, targetId: id, root }
}

const AGENTS: Agent[] = [
  {
    id: 'opencode',
    label: 'opencode',
    detection: {
      globalConfigPaths: ['.config/opencode'],
    },
    surfaces: [
      {
        kind: 'mcp',
        surfaceId: 'opencode',
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        // opencode owns only its MCP server entries inside the user's
        // opencode.json (design-04); the owned-entry planner drives this surface
        // from the operational facts below (all sourced from opencode.ts).
        collectDiagnostics: collectOpencodeMcpDiagnostics,
        // opencode owns its `mcp` block inside opencode.json and births a
        // from-scratch file with its `$schema`. This one entry location is the
        // single source for both the splice strategy and the reserved container
        // key (design-07 `.11`).
        entryLocation: {
          containerPath: [OPENCODE_MCP_CONTAINER_KEY],
          format: 'json',
          birth: { schema: OPENCODE_SCHEMA_URL },
        },
        // opencode persists disablement, so a disabled server maps to
        // `{ enabled: false }` and is never omitted (undefined is impossible here).
        mapServer: mapOpencodeServerEntry,
        envReference: OPENCODE_ENV_REFERENCE,
      },
      {
        // opencode's `opencode.json` is ALSO its settings surface (design-06): a
        // co-authored JSON config agentplan owns per top-level key. Its `mcp`
        // block key is reserved by the by-path scan (same file is an mcp surface),
        // so no reservedExtras are needed here.
        kind: 'settings',
        surfaceId: 'opencode',
        targetId: 'opencode',
        artifactPath: 'opencode.json',
        format: 'json',
        reservedExtras: [],
      },
      // opencode reads `.opencode/agents/` (plural; the official loader path)
      // and derives the agent identity from the file basename, so the canonical
      // `name` is omitted from frontmatter. opencode's `mode` key carries the
      // surfacing intent (`subagent` keeps it delegation-only, `all` exposes it on
      // the primary surface), so it is modeled as the `surfacing` descriptor rather
      // than a fixed `defaultFrontmatter`: an agent that omits `surface` still
      // emits `mode: subagent` via the descriptor's `delegate` value, staying
      // byte-identical. `mode` is opencode-internal, not a canonical-accepted
      // field, so it is not in allowedFields. opencode has no native `readonly`
      // field, but expresses the read-only-reviewer pattern via a `permission`
      // frontmatter map (opencode docs: read-only-reviewer example). That map is
      // declared here as `readonlyFrontmatter` so the renderer emits it rather than
      // skipping the agent.
      customAgents({
        surfaceId: 'opencode',
        targetId: 'opencode',
        dir: '.opencode/agents',
        identity: 'filename',
        allowedFields: ['description'],
        surfacing: { key: 'mode', delegate: 'subagent', primary: 'all' },
        // opencode is the only harness that expresses primacy IN the agent file
        // (the `surfacing` descriptor above emits `mode: all`), so primary support
        // is in-file and the surface trait fires no Afford/Drop notice for it.
        primarySupport: { kind: 'in-file' },
        readonlyFrontmatter: { permission: { edit: 'deny', bash: 'deny' } },
      }),
      // opencode's native-file territory: a `sources.files` `to` under
      // `.opencode/` attributes to opencode (design-05). Attribution-only.
      nativeFiles('opencode', '.opencode'),
    ],
  },
  {
    id: 'claudeCode',
    label: 'Claude Code',
    detection: {
      globalConfigPaths: ['.claude', '.claude.json'],
    },
    surfaces: [
      instruction('CLAUDE.md', true, 'claudeCode'),
      {
        kind: 'skills',
        surfaceId: 'claudeCode',
        path: '.claude/skills',
        target: '../.agents/skills',
      },
      {
        kind: 'mcp',
        surfaceId: 'claudeCode',
        targetId: 'claudeCode',
        artifactPath: '.mcp.json',
        // Claude Code owns only its `mcpServers` entries inside the user's
        // project `.mcp.json` (design-04): `claude mcp add --scope project`
        // writes servers into the same file, so agentplan never owns the whole
        // file. Operational facts below are sourced from claude-code.ts.
        collectDiagnostics: collectClaudeCodeMcpDiagnostics,
        entryLocation: {
          containerPath: [MCP_SERVERS_CONTAINER_KEY],
          format: 'json',
        },
        // `.mcp.json` has no in-file disabled stub, so a disabled server is
        // omitted (mapClaudeCodeServerEntry returns undefined).
        mapServer: mapClaudeCodeServerEntry,
        envReference: CLAUDE_CODE_ENV_REFERENCE,
      },
      {
        // Claude Code's `.claude/settings.json` (design-06). Settings-only: its
        // MCP servers live in the separate `.mcp.json`, so it co-hosts no MCP
        // block and reserves nothing (empty reservedExtras, no by-path MCP key).
        kind: 'settings',
        surfaceId: 'claudeCode',
        targetId: 'claudeCode',
        artifactPath: '.claude/settings.json',
        format: 'json',
        reservedExtras: [],
      },
      // Claude Code reads `.claude/agents/<name>.md`; identity is the frontmatter
      // `name`. Cursor and Junie also scan `.claude/agents`, but their own-dir
      // precedence means the file Agentplan writes into each of their native
      // dirs wins; see custom-agents/scan-graph.ts. Only the portable core
      // (name, description) is emitted; `readonly` is not documented by Claude.
      customAgents({
        surfaceId: 'claudeCode',
        targetId: 'claudeCode',
        dir: '.claude/agents',
        identity: 'frontmatter',
        allowedFields: ['name', 'description'],
        // Primary is a launch choice (`claude --agent <name>`), not a frontmatter
        // field, so a `surface: primary` agent emits no field and earns an Afford
        // notice naming this command (matrix: "Afford" outcome).
        primarySupport: {
          kind: 'invocation',
          command: 'claude --agent <name>',
        },
      }),
      // Claude Code's native-file territory: a `sources.files` `to` under
      // `.claude/` attributes to claudeCode (design-05). Attribution-only. Files
      // inside `.claude/agents/` are still rejected as a cross-read agent dir by
      // native-target's ordered check, which runs before root attribution.
      nativeFiles('claudeCode', '.claude'),
    ],
  },
  {
    id: 'codex',
    label: 'Codex',
    detection: {
      globalConfigPaths: ['.codex'],
    },
    surfaces: [
      instruction(CANONICAL_AGENTS_FILENAME, true, 'codex'),
      {
        kind: 'mcp',
        surfaceId: 'codex',
        targetId: 'codex',
        artifactPath: '.codex/config.toml',
        // Codex owns only its `[mcp_servers.<name>]` tables inside the user's
        // .codex/config.toml (design-04); codex's own owned-entry planner drives
        // the surface. buildCodexMcpArtifact is still called directly by codex's
        // blocked-key diagnostic, not through this registry row.
        //
        // Resolver-only: its entry location (TOML `mcp_servers` container) lets the
        // resolver (clean/doctor) and codex's own planner reach the TOML strategy
        // from this surface, but it omits `mapServer`/`envReference` — it plans
        // through mapMcpToCodexEntries and runs its own TOML secrets gate, so the
        // generic planner and secrets scanner skip it.
        entryLocation: {
          containerPath: [CODEX_MCP_CONTAINER_KEY],
          format: 'toml',
        },
      },
      {
        // Codex's `.codex/config.toml` (design-06), the one TOML settings
        // surface. Also the codex MCP owned-entry file, so its `mcp_servers`
        // block key is reserved by the by-path scan; no reservedExtras here.
        kind: 'settings',
        surfaceId: 'codex',
        targetId: 'codex',
        artifactPath: '.codex/config.toml',
        format: 'toml',
        reservedExtras: [],
      },
      // Codex reads `.codex/agents/<name>.toml`, one agent per file; identity is
      // the frontmatter `name`. Unlike every other harness it is TOML, not
      // md+YAML, so it uses the `codexToml` renderer: the canonical body maps to
      // `developer_instructions`. Codex custom agents have no direct `readonly`,
      // so a canonical agent that sets that restriction cannot be expressed here
      // and is skipped (or, when Cursor cross-reads `.codex/agents`, errors via
      // the reader-aware rule) rather than emitted more-capable. Allowlist: name,
      // description (plus the body mapped to developer_instructions).
      customAgents({
        surfaceId: 'codex',
        targetId: 'codex',
        dir: '.codex/agents',
        fileSuffix: '.toml',
        renderFormat: 'codexToml',
        identity: 'frontmatter',
        allowedFields: ['name', 'description'],
        // Codex custom-agent files configure SPAWNED sessions only; there is no
        // `--agent` launch flag and no in-file primary field (matrix: "Drop").
        primarySupport: { kind: 'none' },
      }),
      // Codex's native-file territory: a `sources.files` `to` under `.codex/`
      // attributes to codex (design-05). Attribution-only. `.codex/config.toml`
      // is still rejected as an owned-entry file, and `.codex/agents/` as a
      // cross-read agent dir, both before root attribution.
      nativeFiles('codex', '.codex'),
    ],
  },
  {
    id: 'cursor',
    label: 'Cursor',
    detection: {
      globalConfigPaths: ['.cursor'],
    },
    surfaces: [
      instruction(CANONICAL_AGENTS_FILENAME, true, 'cursor'),
      {
        kind: 'mcp',
        surfaceId: 'cursor',
        targetId: 'cursor',
        artifactPath: '.cursor/mcp.json',
        // Cursor owns only its `mcpServers` entries inside the user's
        // `.cursor/mcp.json` (design-04): Cursor's UI writes project-scope
        // servers into the same file. Operational facts below from cursor.ts.
        entryLocation: {
          containerPath: [MCP_SERVERS_CONTAINER_KEY],
          format: 'json',
        },
        // Cursor omits disabled servers (no in-file disabled stub).
        mapServer: mapCursorServerEntry,
        envReference: CURSOR_ENV_REFERENCE,
      },
      // Cursor reads `.cursor/agents/<name>.md`; identity is the frontmatter
      // `name`. Cursor DOES document `readonly`, so it is the one harness whose
      // allowlist includes the portable restriction. Cursor auto-loads the Claude
      // and Codex subagent dirs in addition to its own (crossReadsSurfaceIds);
      // its own-dir precedence (`.cursor/` beats `.claude/`/`.codex/`) makes its
      // own file authoritative. Sourced from harness-research/cursor.md section 4
      // (access date 2026-06-26): "Project-level: `.cursor/agents/`,
      // `.claude/agents/`, or `.codex/agents/`"; "`.cursor/` takes precedence over
      // `.claude/` or `.codex/`".
      customAgents({
        surfaceId: 'cursor',
        targetId: 'cursor',
        dir: '.cursor/agents',
        identity: 'frontmatter',
        allowedFields: ['name', 'description', 'readonly'],
        // Cursor subagents are always delegates; custom modes (the historical
        // primary mechanism) were removed in 2.1.x and were never file-based
        // (matrix: "Drop").
        primarySupport: { kind: 'none' },
        crossReadsSurfaceIds: ['claudeCode', 'codex'],
      }),
      // Cursor's native-file territory: a `sources.files` `to` under `.cursor/`
      // attributes to cursor (design-05). Attribution-only. `.cursor/mcp.json`
      // is still rejected as an owned-entry file before root attribution.
      nativeFiles('cursor', '.cursor'),
    ],
  },
  {
    id: 'junie',
    label: 'Junie',
    detection: {
      globalConfigPaths: ['.junie'],
    },
    surfaces: [
      instruction('.junie/guidelines.md', false, 'junie'),
      {
        kind: 'skills',
        surfaceId: 'junie',
        path: '.junie/skills',
        target: '../.agents/skills',
      },
      {
        kind: 'mcp',
        surfaceId: 'junie',
        targetId: 'junie',
        artifactPath: '.junie/mcp/mcp.json',
        // Junie owns only its `mcpServers` entries inside the user's
        // `.junie/mcp/mcp.json` (design-04): Junie's MCP Installation Assistant
        // writes servers into the same file. The nested `.junie/mcp/` parent is
        // created at birth by the executor's recursive mkdir; it is never pruned
        // on removal. Operational facts below from junie.ts.
        entryLocation: {
          containerPath: [MCP_SERVERS_CONTAINER_KEY],
          format: 'json',
        },
        // Junie omits disabled servers (no in-file disabled stub).
        mapServer: mapJunieServerEntry,
        envReference: JUNIE_ENV_REFERENCE,
      },
      // Junie reads `.junie/agents/<name>.md`; identity is the frontmatter
      // `name`. The canonical source lives at `.agents/agents` (the workspace
      // source root, sibling of `.agents/skills`). Junie's subagent glob is
      // top-level `.agents/*.md`, so the `.agents/agents/` subdir is not read
      // by any harness; Junie never re-reads the source and its own
      // `.junie/agents` copy is the single definition. Junie declares NO
      // cross-reads (crossReadsSurfaceIds empty): per harness-research/junie.md
      // section 4 it OFFERS TO IMPORT existing `.cursor/.claude/.codex/agents`
      // into its own dir rather than auto-loading them, and a user-gated import
      // is not an automatic read, so it creates no double-load edge. Only the
      // portable core (name, description) is emitted; `readonly` is not
      // documented by Junie.
      customAgents({
        surfaceId: 'junie',
        targetId: 'junie',
        dir: '.junie/agents',
        identity: 'frontmatter',
        allowedFields: ['name', 'description'],
        // Junie custom agents are always subagents (auto-delegation only, no
        // manual invocation, no primary): the primary is Junie (matrix: "Drop").
        primarySupport: { kind: 'none' },
        crossReadsSurfaceIds: [],
      }),
      // Junie's native-file territory: a `sources.files` `to` under `.junie/`
      // attributes to junie (design-05). Attribution-only.
      nativeFiles('junie', '.junie'),
    ],
  },
  {
    id: 'gemini',
    label: 'Gemini',
    detection: {
      globalConfigPaths: ['.gemini'],
    },
    surfaces: [
      instruction('GEMINI.md', true, 'gemini'),
      {
        kind: 'mcp',
        surfaceId: 'gemini',
        targetId: 'gemini',
        artifactPath: '.gemini/settings.json',
        // Gemini owns only its mcpServers entries inside the user's
        // .gemini/settings.json (design-04). Operational facts below from
        // gemini.ts.
        entryLocation: {
          containerPath: [MCP_SERVERS_CONTAINER_KEY],
          format: 'json',
        },
        // Gemini omits disabled servers: enablement lives outside settings.json,
        // so mapGeminiOwnedEntry returns undefined for a disabled server.
        mapServer: mapGeminiOwnedEntry,
        envReference: GEMINI_ENV_REFERENCE,
      },
      {
        // Gemini's `.gemini/settings.json` (design-06). Also the Gemini MCP
        // owned-entry file, so its `mcpServers` block key is reserved by the
        // by-path scan; no reservedExtras here.
        kind: 'settings',
        surfaceId: 'gemini',
        targetId: 'gemini',
        artifactPath: '.gemini/settings.json',
        format: 'json',
        reservedExtras: [],
      },
      // Gemini reads `.gemini/agents/<name>.md`; identity is the frontmatter
      // `name`. No cross-read of sibling harness dirs. Only the portable core
      // (name, description) is emitted; `readonly` is not documented by Gemini.
      customAgents({
        surfaceId: 'gemini',
        targetId: 'gemini',
        dir: '.gemini/agents',
        identity: 'frontmatter',
        allowedFields: ['name', 'description'],
        // Gemini has no primary mechanism for custom agents: subagents are tools
        // the main agent routes to, and `kind` is locality, not primacy (matrix:
        // "Drop").
        primarySupport: { kind: 'none' },
      }),
      // Gemini's native-file territory: a `sources.files` `to` under `.gemini/`
      // attributes to gemini (design-05). Attribution-only. `.gemini/settings.json`
      // is still rejected as an owned-entry file before root attribution.
      nativeFiles('gemini', '.gemini'),
    ],
  },
  {
    // GitHub Copilot (standalone CLI home `~/.copilot`, resolved as
    // `COPILOT_HOME ?? ~/.copilot`; CLI research section 5). Copilot reads the
    // canonical root AGENTS.md natively, so it declares only the ambient
    // instruction surface with no bridge: AGENTS.md and
    // `.github/copilot-instructions.md` COEXIST and both load (CLI research
    // section 1), so a bridge copy would double-load the same instructions.
    // Copilot also reads `.agents/skills` directly (Agent Skills, honoring
    // `.agents/skills` / `.claude/skills`; CLI research section 2), so like
    // opencode and Pi it needs no skills bridge. Its one materialized MCP
    // surface is the VS Code `.vscode/mcp.json` `servers` file.
    id: 'copilot',
    label: 'GitHub Copilot',
    detection: {
      globalConfigPaths: ['.copilot'],
    },
    surfaces: [
      instruction(CANONICAL_AGENTS_FILENAME, true, 'copilot'),
      {
        kind: 'mcp',
        surfaceId: 'copilot',
        targetId: 'copilot',
        artifactPath: '.vscode/mcp.json',
        // Copilot/VS Code owns only its `servers` entries inside the user's
        // `.vscode/mcp.json` (design-04): VS Code "MCP: Add Server" writes into
        // the same file, AND the file legitimately carries top-level user
        // content (`inputs`, `sandbox`). The container key is `servers` (not
        // `mcpServers`). Operational facts below from copilot.ts.
        // The container key is `servers` (not `mcpServers`); the file also
        // legitimately carries top-level user content (`inputs`, `sandbox`).
        entryLocation: {
          containerPath: [VSCODE_MCP_CONTAINER_KEY],
          format: 'json',
        },
        // VS Code stores enable/disable state outside the file, so a disabled
        // server is omitted (mapCopilotServerEntry returns undefined).
        mapServer: mapCopilotServerEntry,
        envReference: VSCODE_ENV_REFERENCE,
      },
      {
        // VS Code's editor settings `.vscode/settings.json`, the harness
        // agentplan models as Copilot (design-06). NOT an MCP file (`.vscode/mcp.json`
        // is the separate MCP surface), so no MCP block key is reserved by the
        // by-path scan; it reserves only its file-specific `inputs` extra (VS
        // Code's input-variable array), declared on the copilot adapter.
        kind: 'settings',
        surfaceId: 'copilot',
        targetId: 'copilot',
        artifactPath: '.vscode/settings.json',
        format: 'json',
        reservedExtras: [VSCODE_INPUTS_KEY],
      },
      // Copilot reads `.github/agents/<name>.agent.md` (note the `.agent.md`
      // suffix); identity is the frontmatter `name`. Only the portable core
      // (name, description) is emitted; `readonly` is not documented by Copilot.
      customAgents({
        surfaceId: 'copilot',
        targetId: 'copilot',
        dir: '.github/agents',
        fileSuffix: '.agent.md',
        identity: 'frontmatter',
        allowedFields: ['name', 'description'],
        // Primary is a launch choice (`copilot --agent=<name>`), not a frontmatter
        // field, so a `surface: primary` agent emits no field and earns an Afford
        // notice naming this command (matrix: "Afford" outcome).
        primarySupport: {
          kind: 'invocation',
          command: 'copilot --agent=<name>',
        },
      }),
      // Copilot declares NO nativeFiles surface, on purpose. Its custom-agent
      // dir is `.github/agents`, and `.github` is shared repo-hosting
      // infrastructure (Actions workflows, issue templates, CODEOWNERS), not a
      // harness-private home — attributing all of `.github/*` (including
      // executable CI workflows) as a native-file target would be a
      // dumping-ground hole. So Copilot has no native root; there is nothing in
      // the carryable set that needs one (design-05). This replaces the former
      // `.github`/SHARED_NON_HARNESS_ROOT hardcode in native-target.ts: the
      // exception is now expressed as the simple absence of a declaration.
    ],
  },
  {
    // Pi coding agent (global config `~/.pi/agent`, override
    // `PI_CODING_AGENT_DIR`; Pi research section 5). Pi auto-loads the canonical
    // root AGENTS.md natively (concatenated; Pi research section 1), so it
    // declares only the ambient instruction surface with no bridge. Pi reads
    // `.agents/skills` directly (Pi research section 2), so no skills bridge.
    // Pi has no core MCP support: MCP reaches Pi only through extensions (the
    // `pi-subagents` `mcp:` tool prefix; Pi research section 3), so Pi declares
    // no MCP surface and materializes no artifacts in v1.
    id: 'pi',
    label: 'Pi',
    detection: {
      globalConfigPaths: ['.pi/agent'],
    },
    surfaces: [
      instruction(CANONICAL_AGENTS_FILENAME, true, 'pi'),
      // Pi reads `.pi/agents/<name>.md` and derives identity from the basename,
      // so the canonical `name` is omitted from frontmatter. Pi subagents are
      // extension-provided (`pi-subagents`), not core, so this target is gated
      // on detecting the extension's builtin agents dir under the Pi home; absent
      // signal, the target is skipped with a reason, not an error.
      customAgents({
        surfaceId: 'pi',
        targetId: 'pi',
        dir: '.pi/agents',
        identity: 'filename',
        // Filename identity: the renderer never emits `name` (it comes from the
        // basename), so `name` in allowedFields was dead. Matches opencode, the
        // other filename-identity harness.
        allowedFields: ['description'],
        // No Pi subagent extension supports an opencode-style `mode: primary`;
        // all are delegate-only, the driver is always Pi's own session (matrix:
        // "Drop").
        primarySupport: { kind: 'none' },
        extensionSignal: {
          homeEnvVar: 'PI_CODING_AGENT_DIR',
          defaultHomeRelative: '.pi/agent',
          // The builtin subagent dir the `pi-subagents` extension creates when
          // installed (pi.md section 5: `~/.pi/agent/extensions/subagent/agents/`).
          // Only this SPECIFIC `agents/` leaf is the subagent signal; the parent
          // `extensions/subagent` dir can exist for an unrelated reason, so it is
          // NOT probed. A bare `extensions/` dir would match any Pi extension.
          homePaths: ['extensions/subagent/agents'],
        },
      }),
      // Pi's native-file territory: a `sources.files` `to` under `.pi/`
      // attributes to pi (design-05). Attribution-only.
      nativeFiles('pi', '.pi'),
    ],
  },
]

/**
 * Every registered agent id. The root `targets` gate spans all surfaces an
 *  agent owns, so gate validation and the schema enum key off this, not the
 *  MCP-only subset.
 */
const AGENT_IDS = AGENTS.map((agent) => agent.id)

const AGENT_ID_SET: ReadonlySet<string> = new Set<string>(AGENT_IDS)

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
function mcpSurfaces(): Array<{ agent: Agent; surface: McpSurface }> {
  const rows: Array<{ agent: Agent; surface: McpSurface }> = []

  for (const agent of AGENTS) {
    for (const surface of agent.surfaces) {
      if (surface.kind === 'mcp') {
        rows.push({ agent, surface })
      }
    }
  }

  return rows
}

/**
 * Every settings surface across all agents, in registry order. The single source
 * for the derived `SETTINGS_TARGETS` list (`src/settings/settings-targets.ts`),
 * which projects each row into the settings-target shape and computes reserved
 * keys by a by-path scan over the mcp surfaces.
 */
function settingsSurfaces(): Array<{ agent: Agent; surface: SettingsSurface }> {
  const rows: Array<{ agent: Agent; surface: SettingsSurface }> = []

  for (const agent of AGENTS) {
    for (const surface of agent.surfaces) {
      if (surface.kind === 'settings') {
        rows.push({ agent, surface })
      }
    }
  }

  return rows
}

/** Instruction surfaces an agent declares, in registry order. */
function instructionSurfaces(agent: Agent): InstructionSurface[] {
  return agent.surfaces.filter(
    (surface): surface is InstructionSurface => surface.kind === 'instruction',
  )
}

/** The skills bridge surface an agent declares, or null. */
function skillsSurface(agent: Agent): SkillsSurface | null {
  return (
    agent.surfaces.find(
      (surface): surface is SkillsSurface => surface.kind === 'skills',
    ) ?? null
  )
}

/** The mcp surfaces an agent declares, in registry order. */
function agentMcpSurfaces(agent: Agent): McpSurface[] {
  return agent.surfaces.filter(
    (surface): surface is McpSurface => surface.kind === 'mcp',
  )
}

/** Every customAgents surface across all agents, in registry order. */
function customAgentsSurfaces(): Array<{
  agent: Agent
  surface: CustomAgentsSurface
}> {
  const rows: Array<{ agent: Agent; surface: CustomAgentsSurface }> = []

  for (const agent of AGENTS) {
    for (const surface of agent.surfaces) {
      if (surface.kind === 'customAgents') {
        rows.push({ agent, surface })
      }
    }
  }

  return rows
}

/** The customAgents surface an agent declares, or null. */
function agentCustomAgentsSurface(agent: Agent): CustomAgentsSurface | null {
  return (
    agent.surfaces.find(
      (surface): surface is CustomAgentsSurface =>
        surface.kind === 'customAgents',
    ) ?? null
  )
}

const AGENT_MCP_TARGET_IDS = mcpSurfaces().map(
  ({ surface }) => surface.targetId,
)

/**
 * Every mcp surface id, in registry order. The identity each materializing
 *  surface keys by; equals the targetId for every harness today.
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
 * instruction copy, a skills bridge, or both. Agents without one read the
 * canonical AGENTS.md and `.agents/skills/` directly.
 */
function agentNeedsBridge(agent: Agent): boolean {
  return (
    skillsSurface(agent) !== null ||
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
 * Every path field on a surface that agentplan WRITES to (a file, a bridge copy,
 * a symlink location, or a native subagent dir), joined onto the repo root at
 * materialization. The exhaustive switch over the surface union forces a new
 * surface kind (or a new write-path field) to be classified here rather than
 * silently escaping the containment guard. A skills surface's `target` is
 * excluded on purpose: it is the symlink's POINTER (legitimately `../.agents/…`),
 * not a location agentplan writes to.
 */
function surfaceWritePaths(surface: Surface): string[] {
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
      // ATTRIBUTION-ONLY: a nativeFiles surface declares a harness's native-file
      // TERRITORY (its dot-dir), not a fixed path agentplan writes. The concrete
      // `to` targets are USER-declared via `sources.files` and each expanded `to`
      // is containment-checked per-`to` at plan time (native-files-plan.ts), not
      // from this surface. So it contributes NO write path here. This is a
      // deliberate no-op, not an omission: the surface owns a territory, not an
      // artifact.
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
  CANONICAL_AGENTS_FILENAME,
  CAPABILITY_RESTRICTING_FIELDS,
  assertRegistryWritePathsContained,
  isRepoContainedWritePath,
  surfaceCanExpressField,
  surfaceWritePaths,
  agentBridgeInstructionPaths,
  agentCustomAgentsSurface,
  agentLabel,
  agentMcpSurfaces,
  agentNeedsBridge,
  customAgentsSurfaces,
  getAgent,
  instructionSurfaces,
  isAgentId,
  mcpSurfaces,
  primaryInvocationCommand,
  reservedInstructionBasenames,
  settingsSurfaces,
  skillsSurface,
}
export type {
  AgentDetection,
  Agent,
  AgentId,
  CustomAgentField,
  CustomAgentExtensionSignal,
  CustomAgentsSurface,
  InstructionSurface,
  McpSurface,
  NativeFilesSurface,
  PrimarySupport,
  SettingsSurface,
  SkillsSurface,
  Surface,
}
export type {
  AgentMcpDiagnosticCollector,
  AgentMcpDiagnosticInput,
} from './mcp-diagnostics.ts'
