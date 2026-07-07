import path from 'node:path'

import { collectClaudeCodeMcpDiagnostics } from './claude-code.ts'
import { collectOpencodeMcpDiagnostics } from './opencode.ts'
import type { McpConfig } from '../mcp/validator.ts'
import type { AgentMcpDiagnosticCollector } from './mcp-diagnostics.ts'

type AgentId =
  | 'opencode'
  | 'claudeCode'
  | 'codex'
  | 'cursor'
  | 'junie'
  | 'gemini'
  | 'copilot'
  | 'pi'
type AgentMcpOutputFamily =
  | 'codexToml'
  | 'opencode'
  | 'mcpServers'
  | 'vscodeServers'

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

/**
 * One capability an agent declares, as a discriminated union over `kind`. An
 * agent owns an array of these; the projections (HARNESSES, MCP_TARGETS, schema,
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

type McpSurface = {
  kind: 'mcp'
  /**
   * Stable identity for this MCP surface, unique across all surfaces. It keys
   * the materialization plan, the lock ledger, diagnostics, and list/doctor.
   * Decoupled from `targetId` so one agent can own several mcp surfaces; for
   * every harness today it equals the agent id, keeping output byte-identical.
   */
  surfaceId: string
  /**
   * The agent id whose `targets.<agentId>` entry gates this surface. The coarse
   * gate stays per-agent even when an agent owns multiple surfaces.
   */
  targetId: AgentId
  artifactPath: string
  /** Selects the renderer/validator family for this target's artifact. */
  outputFamily: AgentMcpOutputFamily
  supportsDisabledEntries: boolean
  /**
   * How this surface owns its artifact path (design-04):
   *
   * - `whole-file` (absent/default): agentplan writes the entire file and proves
   *   ownership by a whole-file content hash. Every dedicated MCP file
   *   (`.mcp.json`, `.vscode/mcp.json`, ...) is this, and leaves the field unset.
   * - `owned-entries`: the file is the user's general settings file; agentplan
   *   owns only the individual MCP server entries it wrote, proven per entry.
   *   opencode (`opencode.json`) and Gemini (`.gemini/settings.json`) are this.
   *   The whole-file planner, ledger, and materializer SKIP these surfaces; the
   *   owned-entry planner drives them instead. `buildArtifact` is unused for an
   *   owned-entry surface (the per-server mappers live in the owned-entry surface
   *   registry, keyed by surfaceId), so it is set to null.
   */
  ownershipMode?: 'owned-entries'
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

type Surface =
  | InstructionSurface
  | SkillsSurface
  | McpSurface
  | CustomAgentsSurface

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
        outputFamily: 'opencode',
        supportsDisabledEntries: true,
        // opencode owns only its MCP server entries inside the user's
        // opencode.json (design-04). The whole-file path is off: buildArtifact is
        // null so no whole-file write/ledger is produced, and the owned-entry
        // planner drives this surface via the owned-entry surface registry.
        ownershipMode: 'owned-entries',
        buildArtifact: null,
        collectDiagnostics: collectOpencodeMcpDiagnostics,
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
        outputFamily: 'mcpServers',
        supportsDisabledEntries: false,
        // Claude Code owns only its `mcpServers` entries inside the user's
        // project `.mcp.json` (design-04): `claude mcp add --scope project`
        // writes servers into the same file, so agentplan never owns the whole
        // file. buildArtifact is null (no whole-file write/ledger); the
        // owned-entry planner drives this surface via the owned-entry registry.
        ownershipMode: 'owned-entries',
        buildArtifact: null,
        collectDiagnostics: collectClaudeCodeMcpDiagnostics,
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
        outputFamily: 'codexToml',
        supportsDisabledEntries: true,
        // Codex owns only its `[mcp_servers.<name>]` tables inside the user's
        // .codex/config.toml (design-04). The whole-file path is off: buildArtifact
        // is null so no whole-file write/ledger is produced, and codex's own
        // planner drives the surface. buildCodexMcpArtifact is still called
        // directly (not via this field) by codex's blocked-key diagnostic.
        ownershipMode: 'owned-entries',
        buildArtifact: null,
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
        outputFamily: 'mcpServers',
        supportsDisabledEntries: false,
        // Cursor owns only its `mcpServers` entries inside the user's
        // `.cursor/mcp.json` (design-04): Cursor's UI writes project-scope
        // servers into the same file. Whole-file path off; the owned-entry
        // planner drives this surface via the owned-entry registry.
        ownershipMode: 'owned-entries',
        buildArtifact: null,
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
        outputFamily: 'mcpServers',
        supportsDisabledEntries: false,
        // Junie owns only its `mcpServers` entries inside the user's
        // `.junie/mcp/mcp.json` (design-04): Junie's MCP Installation Assistant
        // writes servers into the same file. The nested `.junie/mcp/` parent is
        // created at birth by the executor's recursive mkdir; it is never pruned
        // on removal. Whole-file path off; the owned-entry planner drives it.
        ownershipMode: 'owned-entries',
        buildArtifact: null,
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
        outputFamily: 'mcpServers',
        // Gemini persists enablement in a separate file, not as a settings.json
        // field, so there is no in-file disabled stub to own.
        supportsDisabledEntries: false,
        // Gemini owns only its mcpServers entries inside the user's
        // .gemini/settings.json (design-04). Whole-file path off; the owned-entry
        // planner drives this surface via the owned-entry surface registry.
        ownershipMode: 'owned-entries',
        buildArtifact: null,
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
        outputFamily: 'vscodeServers',
        // VS Code toggles MCP servers in the Extensions UI, storing the state
        // outside `mcp.json`, so there is no in-file disabled stub to own.
        supportsDisabledEntries: false,
        // Copilot/VS Code owns only its `servers` entries inside the user's
        // `.vscode/mcp.json` (design-04): VS Code "MCP: Add Server" writes into
        // the same file, AND the file legitimately carries top-level user
        // content (`inputs`, `sandbox`) that whole-file generation would destroy.
        // The container key is `servers`, wired in the owned-entry registry.
        // Whole-file path off; the owned-entry planner drives this surface.
        ownershipMode: 'owned-entries',
        buildArtifact: null,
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
 * MCP_TARGETS, the lock/list/doctor projections, and the schema target enum.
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

/**
 * The mcp surface ids that own their whole artifact file (the whole-file
 * lifecycle: MCP_TARGETS, the whole-file planner, ledger, and materializer). This
 * EXCLUDES owned-entry surfaces (opencode, Gemini), which own only their server
 * entries inside a user-owned file and are driven by the owned-entry planner
 * instead (design-04). This is the exact key set of MCP_TARGETS.
 */
const WHOLE_FILE_MCP_SURFACE_IDS = mcpSurfaces()
  .filter(({ surface }) => surface.ownershipMode !== 'owned-entries')
  .map(({ surface }) => surface.surfaceId)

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
  WHOLE_FILE_MCP_SURFACE_IDS,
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
  skillsSurface,
}
export type {
  AgentDetection,
  AgentMcpArtifact,
  AgentMcpOutputFamily,
  Agent,
  AgentId,
  CustomAgentField,
  CustomAgentExtensionSignal,
  CustomAgentsSurface,
  InstructionSurface,
  McpSurface,
  PrimarySupport,
  SkillsSurface,
  Surface,
}
export type {
  AgentMcpDiagnosticCollector,
  AgentMcpDiagnosticInput,
} from './mcp-diagnostics.ts'
