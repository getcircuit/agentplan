---
description: How Agentplan agents work: registry shape, surfaces, detection, auto-discovery, and how to add a new agent.
---

# Agentplan Agents

Each supported AI tool is described by a single data object in `AGENTS` (`features/agentplan/src/agents/index.ts`). That array is the single source of truth: the JSON schema, lock file, `list` output, `verify` behavior, and MCP target plan are all projected from it, not maintained separately.

## The `Agent` shape

```ts
type Agent = {
  // Stable internal identity. Used as the MCP target id when the agent has
  // an mcp surface, and as the basis for lock entries.
  id: AgentId

  // Config key under agentplan.jsonc `harnesses` for bridge activation.
  // Null when the agent has no instruction or skill bridge surfaces.
  // claudeCode uses 'claude' here for backward compatibility.
  harnessConfigId: string | null

  // How to detect the tool is installed. Null means never auto-detected.
  detection: AgentDetection | null

  // Where agentplan writes a managed copy of AGENTS.md content.
  // Null means the tool reads AGENTS.md directly (no bridge needed).
  instructions: AgentInstructionSurface | null

  // Symlink that points the tool's skills directory at .agents/skills/.
  // Null means the tool reads .agents/skills/ directly.
  skills: AgentSkillBridge | null

  // MCP artifact metadata and builder function.
  // Null means the agent has no MCP surface.
  mcp: AgentMcpSurface | null
}
```

### Sub-types

**`AgentDetection`**

```ts
type AgentDetection = {
  // Paths relative to the user's home directory. The tool is considered
  // installed when any of these paths exists on the filesystem.
  globalConfigPaths: string[]
}
```

**`AgentInstructionSurface`**

```ts
type AgentInstructionSurface = {
  // File path for the generated instruction copy, relative to Agentplan root.
  // Example: 'CLAUDE.md' for Claude Code, '.junie/guidelines.md' for Junie.
  path: string
}
```

**`AgentSkillBridge`**

```ts
type AgentSkillBridge = {
  // Symlink path, relative to Agentplan root.
  // Example: '.claude/skills'
  path: string
  // Symlink target, relative to the symlink's parent directory.
  // Example: '../.agents/skills'
  target: string
}
```

**`AgentMcpSurface`**

```ts
type AgentMcpSurface = {
  // Stable lock identity for this MCP target.
  targetId: AgentId
  // Repo-root-relative output file path.
  artifactPath: string
  // Selects the artifact shape and validator family.
  outputFamily: AgentMcpOutputFamily
  // Whether the artifact may contain disabled server stubs (e.g., {enabled: false}).
  supportsDisabledEntries: boolean
  // Returns the serialized artifact content from the canonical McpConfig.
  // Null marks a known-but-not-yet-materialized target (skipped, never written).
  buildArtifact: ((mcp: McpConfig) => AgentMcpArtifact) | null
}
```

A `null` `buildArtifact` marks a known-but-not-yet-built target. The generator plans it (so it appears in schema, lock, list, and verify projections) but never calls the builder or writes a file. Per-surface validation lives in the `MCP_OUTPUT_FAMILIES` registry (`agents/output-families.ts`), not on the surface itself.

### How the array projects into runtime surfaces

The invariant test (`features/agentplan/src/agent-registry-invariants.test.ts`) asserts that one array drives four separate runtime projections without any manual synchronization:

```
AGENTS
  ├─ harnessConfigId is non-null  -> key in HARNESSES map      -> agentplan.jsonc schema harnesses.*
  └─ mcp is non-null              -> key in MCP_TARGETS         -> agentplan.jsonc schema mcp.targets.*
                                                                   lock mcp.targets[]
                                                                   list mcp.targets[]
                                                                   verify mcp.targets
```

The invariant test verifies this concretely:

```ts
// keys in HARNESSES match agents that have a harnessConfigId
expect(Object.keys(HARNESSES)).toEqual(harnessConfigIds)

// keys in MCP_TARGETS match AGENT_MCP_TARGET_IDS
expect(Object.keys(MCP_TARGETS)).toEqual(AGENT_MCP_TARGET_IDS)

// schema harnesses keys match harnessConfigIds
expect(Object.keys(schema.properties.harnesses.properties)).toEqual(
  harnessConfigIds,
)

// schema mcp.targets keys match MCP target ids
expect(
  Object.keys(schema.properties.mcp.properties.targets.properties),
).toEqual(AGENT_MCP_TARGET_IDS)
```

Adding an agent to the array is sufficient to register it in the schema, lock, list, and verify pipeline. No hand-edits to those pipelines are required.

## The five agents

| Agent id     | `harnessConfigId` | Global config paths           | Instructions bridge    | Skills bridge    | MCP artifact          | Output family |
| ------------ | ----------------- | ----------------------------- | ---------------------- | ---------------- | --------------------- | ------------- |
| `opencode`   | null              | `~/.config/opencode`          | none                   | none             | `opencode.json`       | `opencode`    |
| `claudeCode` | `claude`          | `~/.claude`, `~/.claude.json` | `CLAUDE.md`            | `.claude/skills` | `.mcp.json`           | `mcpServers`  |
| `codex`      | null              | `~/.codex`                    | none                   | none             | `.codex/config.toml`  | `codexToml`   |
| `cursor`     | null              | `~/.cursor`                   | none                   | none             | `.cursor/mcp.json`    | `mcpServers`  |
| `junie`      | `junie`           | `~/.junie`                    | `.junie/guidelines.md` | `.junie/skills`  | `.junie/mcp/mcp.json` | `mcpServers`  |

`opencode`, `codex`, and `cursor` are MCP-only agents. They read `AGENTS.md` natively and have no instruction or skill bridge surfaces. Their `harnessConfigId` is `null`, so they do not appear under `harnesses` in `agentplan.jsonc` and are not subject to bridge detection at all. Their declared `globalConfigPaths` serve only as an installation signal.

`claudeCode` keeps `harnessConfigId: 'claude'` (not `'claudeCode'`) so that existing `harnesses.claude` configuration in project `agentplan.jsonc` files remains valid after the agent id was stabilized. The internal id and MCP target id remain `claudeCode`.

For the broader, source-verified support evidence for all candidate tools (including those not yet registered as agents), [../mcp-harness-support.md](../mcp-harness-support.md) is the authority.

## The four surfaces an agent may declare

An agent may declare any combination of the four surfaces. Each is independent and nullable.

**`detection`**: declares the home-directory paths that signal the tool is installed. Checked by `isAgentInstalled`, which calls `fs.existsSync` on each resolved path and returns `true` if any exists. Agents that should never auto-detect declare `detection: null`.

**`instructions`**: declares a single file path where agentplan writes a managed copy of the assembled `AGENTS.md` content. The file is identified as agentplan-managed by the `<!-- Generated by agentplan. Do not edit directly. -->` header. Agentplan also recognizes legacy files produced by the predecessor `reconcile-workspace-surfaces.sh` script and will take ownership of them during migration.

**`skills`**: declares a symlink path and relative target that bridge the tool's expected skills directory to the canonical `.agents/skills/` runtime. Example for `claudeCode`: path `.claude/skills`, target `../.agents/skills`.

**`mcp`**: declares the full MCP surface: artifact path, output family, disabled-entry semantics, default preference, and the builder function. `buildArtifact` receives the canonical `McpConfig` and returns an object whose `content` field is the serialized file. `null` `buildArtifact` marks a known-but-not-yet-built target (see `AgentMcpSurface` above).

## Detection and auto-discovery

`resolveHarnesses` (`harnesses.ts`) decides which harness bridges are active:

1. If `agentplan.jsonc` has an explicit `harnesses.<id>` boolean, that value wins.
2. Otherwise, `isAgentInstalled` checks the agent's `globalConfigPaths` under `$HOME` and auto-activates the bridge if the tool is installed.

When a tool is detected as installed, its instruction and skill bridge auto-activates automatically. You do not need to opt in via config. `agentplan.jsonc` `harnesses.<id>` overrides detection in either direction.

`planHarnessArtifacts` then turns each resolution into engine operations with ownership proofs, executed by the same artifact engine that writes MCP files:

- **Active bridge:** write the managed instruction copy and ensure the skills symlink. Ownership rules mirror the MCP planner: the `artifacts` ledger entry is the authority (a copy matching its recorded hash is rewritten; one that drifted is preserved with a warning and drops out of the ledger), the generated header and the predecessor script's header act as one-time adoption markers for files with no ledger record, and byte-identical content is always re-adopted. A symlink already pointing at the desired target is adopted; one pointing at a recorded or legacy managed target is retargeted; anything else is the user's.
- **Inactive bridge:** remove the instruction copy when the ledger hash or an adoption marker proves it is managed; remove the skills symlink when it points at a managed target. User files and user links are never touched.

The header keeps being written into every managed copy as a human courtesy ("do not edit directly"), but once a ledger entry exists the hash is the authority, which is why a hand-edited copy is now preserved instead of silently overwritten.

### How MCP targets default

Detection drives MCP target defaults the same way it drives bridges. An MCP config file is a behavioral commitment (it makes the tool launch server processes), so a target defaults to enabled only when both hold:

1. The merged config declares at least one server.
2. The tool is detected installed via its `globalConfigPaths`.

Base-declared servers count here: extending the shared base config is itself the opt-in, since pulling in the base tooling is the act of accepting its declared servers. The user keeps control through their own config: disable a target with `mcp.targets.<id>: "disabled"`, disable a single server with a per-server `{ "enabled": false }` override, or declare their own servers.

Explicit `mcp.targets.<id>` overrides the default in either direction, and an explicitly enabled target whose family cannot represent a declared server hard-fails generation, while a detection-defaulted one degrades to a skip with a warning. See [usage.md](usage.md) for recipes.

## Adding a new agent

Start by adding or updating one entry in `AGENTS`. Do not edit `generate.ts`, `list.ts`, `verify.ts`, or the schema generator directly: the projections derive from the registry.

**Registry entry checklist:**

- Choose a stable `id`. This becomes the lock target identity and cannot change once written.
- Set `harnessConfigId` only if the agent needs instruction or skill bridge surfaces. If it is MCP-only, set `harnessConfigId: null`.
- Declare `detection.globalConfigPaths` from the tool's verified install location under `$HOME`.
- Declare `instructions.path` and `skills.path`/`skills.target` only if agentplan owns generated bridge files for this tool.
- For the `mcp` surface, set `buildArtifact: null` until the artifact has a mapper, content validator, ownership behavior, list/verify test coverage, and docs. Ship those in the same PR as the real builder.
- There is no per-agent default preference: every target shares the detection-gated default rule (see "How MCP targets default" above). Declaring `detection.globalConfigPaths` is what makes a target eligible for detection defaults.
- Set `supportsDisabledEntries: true` only if the tool's file format verifiably supports a per-server disabled flag. Both `opencode` and `codex` support it; `claudeCode`, `cursor`, and `junie` do not.

**Output family choice:**

- Use `mcpServers` if the artifact is a JSON file with a `mcpServers` root key and the common local/remote shapes. Point `buildArtifact` at `buildMcpServersArtifact` from `agents/mcp-servers.ts` and add a thin per-agent wrapper only if the tool needs a per-harness rendering knob (as `buildClaudeCodeMcpArtifact` does, passing `remoteTransportType: 'http'` for Claude Code's remote entries).
- Use `opencode` only for the opencode agent itself. Do not reuse it for other tools.
- Use `codexToml` only for the Codex TOML family. TOML format requires a no-dependency writer/parser; do not use a third-party TOML library.

**Tests:**

Every new or changed agent needs coverage in `agent-registry-invariants.test.ts` that proves:

- Agent metadata appears in the generated schema, MCP target plan, lock, list, and verify projections.
- Secret-bearing values (`env`, `headers`, OAuth fields) do not appear in lock or report surfaces.
- Artifact paths are unique across all registered agents (the test `'each MCP target declares a unique artifact path'` covers this).

**Documentation:**

Update [output-families.md](output-families.md) if you add a new output family, and [mcp-harness-support.md](../mcp-harness-support.md) with the verified schema and source for the new tool's MCP surface.

## See also

- [lifecycle.md](lifecycle.md): full generate/materialize pipeline
- [output-families.md](output-families.md): `opencode`, `mcpServers`, `codexToml` families in detail
- [usage.md](usage.md): `agentplan.jsonc` configuration, harness bridge enable/disable, and MCP target control
- [../agentplan-harness-packages.md](../agentplan-harness-packages.md): architecture contract and migration history
- [../mcp-harness-support.md](../mcp-harness-support.md): verified MCP schema families and support evidence per tool
