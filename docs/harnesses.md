---
description: How Agentplan agents work: registry shape, surfaces, detection, auto-discovery, and how to add a new agent.
---

# Agentplan Agents

Each supported AI tool is described by a single data object in `AGENTS` (`src/agents/index.ts`). That array is the single source of truth: the JSON schema, lock file, `list` output, `doctor` behavior, and owned-entry MCP plan are all projected from it, not maintained separately.

## The `Agent` shape

```ts
type Agent = {
  // Stable internal identity. Used as the root `targets` gate key, the MCP
  // target id when the agent has an mcp surface, the harness bridge registry
  // key, and the basis for lock entries.
  id: AgentId

  // Human-facing name shown in the UI and CLI.
  label: string

  // How to detect the tool is installed. Null means never auto-detected.
  detection: AgentDetection | null

  // Every capability this harness declares, as typed surface rows. Each surface
  // has a `kind`: 'instruction', 'skills', 'mcp', 'customAgents', 'settings', or
  // 'nativeFiles'. An agent may own any combination; projections filter by kind.
  surfaces: Surface[]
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

**`InstructionSurface`** (`kind: 'instruction'`)

```ts
type InstructionSurface = {
  kind: 'instruction'
  // File path for the generated instruction copy, relative to Agentplan root.
  // Example: 'CLAUDE.md' for Claude Code, '.junie/guidelines.md' for Junie.
  path: string
  // True when the harness auto-applies any copy of this file found anywhere in
  // the tree (AGENTS-convention basenames). Ambient files are the skill-package
  // leak the reserved-file guard flags.
  ambient: boolean
}
```

**`SkillsSurface`** (`kind: 'skills'`)

```ts
type SkillsSurface = {
  kind: 'skills'
  // Symlink path, relative to Agentplan root. Example: '.claude/skills'
  path: string
  // Symlink target, relative to the symlink's parent directory.
  // Example: '../.agents/skills'
  target: string
}
```

**`McpSurface`** (`kind: 'mcp'`)

```ts
type McpSurface = {
  kind: 'mcp'
  // Stable lock identity for this MCP surface, unique across all surfaces. Keys
  // the owned-entry planner, the lock ledger, diagnostics, and list/doctor.
  surfaceId: string
  // The agent id whose targets.<agentId> entry gates this surface.
  targetId: AgentId
  // Repo-root-relative output file path.
  artifactPath: string
  // Optional per-target runtime compatibility diagnostics for otherwise valid
  // config (provider-side OAuth support, pending approval, etc.).
  collectDiagnostics?: AgentMcpDiagnosticCollector
  // The artifact shape, ON the adapter row (design-07). One `entryLocation`
  // descriptor { containerPath, format, birth? } from which both the splice
  // strategy and the reserved container key derive; the per-server value mapper;
  // and this harness's env-reference syntax for the secrets gate.
  entryLocation: McpEntryLocation
  mapServer?: OwnedEntryServerMapper // omitted by Codex (resolver-only)
  envReference?: RegExp // omitted by Codex (runs its own TOML secrets gate)
}
```

The adapter row carries the whole MCP surface: its identity and gate, its diagnostics, AND its artifact shape (`entryLocation` + `mapServer` + `envReference`). `OWNED_ENTRY_MCP_TARGETS` is a PROJECTION of these rows (design-07), not a separate registry: no MCP fact lives off the adapter.

Every MCP target is owned-entry (design-04): each MCP file is also written by the harness's own tooling — `opencode` (`opencode.json`), `gemini` (`.gemini/settings.json`), `codex` (`.codex/config.toml`), `claudeCode` (`.mcp.json`), `cursor` (`.cursor/mcp.json`), `junie` (`.junie/mcp/mcp.json`), and `copilot`/VS Code (`.vscode/mcp.json`). For each, Agentplan owns only the individual MCP server entries it splices in; the file is user-owned. There is no whole-file MCP planner: the owned-entry planner, executor, resolver, and migration materialize every MCP surface, keyed off `OWNED_ENTRY_MCP_TARGETS` (`mcp/owned-entry-targets.ts`) — the projection of the adapter `McpSurface` rows. Each surface's container key, per-server value mapper, and env-reference syntax live ON its adapter row (via `entryLocation`/`mapServer`/`envReference`) and flow through the projection. The per-server value each surface renders is unchanged, so the harness-visible schema is identical to the former whole-file mode. See [lifecycle.md](lifecycle.md#owned-entry-per-entry-ownership) for the ownership model and [design/design-04-native-config-owned-entries.md](design/design-04-native-config-owned-entries.md) for the design record.

### How the array projects into runtime surfaces

The invariant test (`src/agent-registry-invariants.test.ts`) asserts that one array drives four separate runtime projections without any manual synchronization:

```
AGENTS
  ├─ instruction/skills surface -> key in HARNESSES map              -> bridge gate via root targets[id]
  └─ mcp surface                -> id in OWNED_ENTRY_MCP_TARGETS     -> agentplan.jsonc schema targets.*
                                                                         lock artifacts[] (mcp-entries:<surfaceId>)
                                                                         doctor per-entry disk checks
```

Both the bridge gate and the MCP gate read the same root `targets` map keyed by `AgentId`. The schema's `targets` keys derive from `AGENT_IDS`, every agent in the registry, because one entry gates an agent across every surface it owns, not just its MCP surface. Not every agent has an MCP surface: `pi` declares no MCP surface (MCP reaches Pi only through extensions, not a core file), and `copilot`'s MCP surface uses the `vscodeServers` family (`.vscode/mcp.json`), not `mcpServers`. Those agents still appear in the `targets` gate because their instruction and skills bridges are gated by it.

The invariant test verifies the projections concretely:

```ts
// keys in HARNESSES match agents that have a bridge surface
expect(Object.keys(HARNESSES)).toEqual(bridgeAgentIds)

// every MCP surface is owned-entry and gated by a real agent id
for (const { agent, surface } of mcpSurfaces()) {
  expect(AGENT_IDS).toContain(surface.targetId)
  expect(surface.targetId).toBe(agent.id)
  expect(OWNED_ENTRY_MCP_TARGET_IDS.has(surface.surfaceId)).toBe(true)
}

// schema targets keys span every agent in the registry, since the gate
// covers all of an agent's surfaces, not just its MCP surface
expect(Object.keys(schema.properties.targets.properties)).toEqual(AGENT_IDS)
```

Adding an agent to the array is sufficient to register it in the schema, lock, list, and doctor pipeline. No hand-edits to those pipelines are required.

## The eight agents

| Agent id     | Global config paths           | Instructions bridge    | Skills bridge    | MCP artifact            | Output family   |
| ------------ | ----------------------------- | ---------------------- | ---------------- | ----------------------- | --------------- |
| `opencode`   | `~/.config/opencode`          | none                   | none             | `opencode.json`         | `opencode`      |
| `claudeCode` | `~/.claude`, `~/.claude.json` | `CLAUDE.md`            | `.claude/skills` | `.mcp.json`             | `mcpServers`    |
| `codex`      | `~/.codex`                    | none                   | none             | `.codex/config.toml`    | `codexToml`     |
| `cursor`     | `~/.cursor`                   | none                   | none             | `.cursor/mcp.json`      | `mcpServers`    |
| `junie`      | `~/.junie`                    | `.junie/guidelines.md` | `.junie/skills`  | `.junie/mcp/mcp.json`   | `mcpServers`    |
| `gemini`     | `~/.gemini`                   | `GEMINI.md`            | none             | `.gemini/settings.json` | `mcpServers`    |
| `copilot`    | `~/.copilot`                  | none                   | none             | `.vscode/mcp.json`      | `vscodeServers` |
| `pi`         | `~/.pi/agent`                 | none                   | none             | none                    | none            |

`opencode`, `codex`, `cursor`, `copilot`, and `pi` read `AGENTS.md` natively and have no instruction or skill bridge surfaces; their declared `globalConfigPaths` only signal whether the tool is installed. `gemini` is a partial case: it reads its ambient `GEMINI.md`, which agentplan writes as an instruction bridge from the same assembled content as `CLAUDE.md`, but it declares no skills bridge. Every agent, bridged or native, also declares a `customAgents` surface, so each materializes per-harness subagent definition files. `pi` has no MCP surface at all: MCP reaches Pi only through the `pi-subagents` extension (the `mcp:` tool prefix), not a core file, so Pi declares no MCP surface and materializes no MCP artifact.

Note on Junie's instruction path: the code writes `.junie/guidelines.md` (the legacy path the tool currently reads). The preferred future path is `.junie/AGENTS.md`, but that has not yet been adopted in the registry.

### Owned-entry surfaces: user-owned files, secrets, and Codex trust

Every MCP surface writes into a file also written by the harness's own tooling, so all are owned-entry and Agentplan owns only the server entries it splices in. The file is user-owned: Agentplan never generates it whole, never rewrites content outside its entries, and never deletes it. Because these files can be committed, they get extra doctor coverage:

- **Secrets.** A managed entry lands in a file the user may commit, so doctor errors on a secret-looking literal inside a managed entry of a git-tracked file (`checkOwnedEntrySecrets` in `doctor.ts`, scanning via `scanManagedEntryForSecrets`). Only managed entries are scanned, and only when the file is git-tracked (a secret cannot leak into history otherwise) and the entry is still Agentplan's (a drifted entry is the user's, out of scope). Env-indirection is recognized per harness, and one harness's syntax is a literal for another. Each surface's own documented env-reference syntax passes the gate; the others read it as a literal:
  - **opencode** substitutes `{env:VAR}`, so `$VAR` there is a literal.
  - **Gemini** substitutes `$VAR` / `${VAR}`, so `{env:VAR}` there is a literal.
  - **Claude Code** substitutes `${VAR}` / `${VAR:-default}` in `.mcp.json` ([docs](https://code.claude.com/docs/en/mcp)).
  - **Cursor** substitutes `${env:VAR}` in `.cursor/mcp.json` (Cursor community docs).
  - **Junie** substitutes `$VAR` (env map) and `${env:VAR}` (remote headers) in `.junie/mcp/mcp.json` ([docs](https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html)).
  - **Copilot/VS Code** resolves `${input:id}` (from the top-level `inputs` array) and `${env:VAR}` in `.vscode/mcp.json` ([MCP config](https://code.visualstudio.com/docs/agents/reference/mcp-configuration), [variables](https://code.visualstudio.com/docs/reference/variables-reference)).
  - **Codex** has no value-substitution syntax (its env indirection is via config fields, so `env`/`http_headers` reference environment variables at the field level); its owned-entry secrets are checked by a TOML-specific gate rather than the generic scanner.

  A reference never exempts the rest of the value: a mixed value like `"Bearer sk-secret123 ${TOKEN}"` has its references stripped and the residual literal text is judged on its own, so a literal credential cannot ride a reference through the gate. Only benign glue may remain around references — auth-scheme words (Bearer/Basic/Token/OAuth) and bare punctuation; anything else in the residual flags exactly as a plain literal would.

- **Codex trust.** Codex reads project-local `.codex/config.toml` only in a trusted project (`trust_level` under `[projects."<projectDir>"]` in the user's `~/.codex/config.toml`). Doctor warns (`codex-project-untrusted`) when the project is not Codex-trusted, because generate then writes into a file Codex will ignore (`resolveCodexProjectTrust` in `agents/codex/checks.ts`).
- **Codex blocked keys.** Codex ignores the `provider`, `auth`, `profile`, `notify`, and `otel` top-level key families in project config with a startup warning, so canonical MCP config that would emit one of those keys is a validation error for the codex target (`collectCodexBlockedKeyDiagnostics`).

Every agent is gated by its `AgentId` under root `targets`: `opencode`, `claudeCode`, `codex`, `cursor`, `junie`, `gemini`, `copilot`, `pi`. There is no separate `harnessConfigId` and no `claude` alias. The bridge registry, the MCP planner, and the lock ledger all key by `AgentId`, so a single `targets.claudeCode` entry gates Claude Code's instruction bridge, skills bridge, and `.mcp.json` together.

For the broader, source-verified support evidence for all candidate tools (including those not yet registered as agents), [../mcp-harness-support.md](../mcp-harness-support.md) is the authority.

## The six surface kinds an agent may declare

An agent may declare any combination of the six surface kinds. Each surface is an entry in the agent's `surfaces[]` array.

**`instruction`**: declares a file path where agentplan writes a managed copy of the assembled `AGENTS.md` content. When `path` equals the canonical `AGENTS.md`, no bridge is written (the harness reads it natively). Any other path gets a bridge copy. The `ambient` flag marks files the harness auto-loads from anywhere in the tree (AGENTS-convention basenames like `CLAUDE.md`, `GEMINI.md`). The file is identified as agentplan-managed by the `<!-- Generated by agentplan. Do not edit directly. -->` header. Agentplan also recognizes legacy files produced by the predecessor `reconcile-workspace-surfaces.sh` script and takes ownership during migration.

**`skills`**: declares a symlink path and relative target that bridge the tool's expected skills directory to the canonical `.agents/skills/` runtime. Example for `claudeCode`: path `.claude/skills`, target `../.agents/skills`.

**`mcp`**: declares the whole MCP surface on the adapter (`McpSurface`): `surfaceId`, gating `targetId`, `artifactPath`, optional `collectDiagnostics`, plus the artifact-shape facts — an `entryLocation` descriptor (container key, `format`, and optional birth scaffolding, from which both the splice strategy and the reserved container key derive), the per-server value `mapServer`, and the `envReference` syntax. `OWNED_ENTRY_MCP_TARGETS` (`mcp/owned-entry-targets.ts`) is a PROJECTION of these adapter rows (design-07), which the owned-entry planner reads to materialize the surface per entry. No MCP fact lives outside the adapter.

**`customAgents`**: declares a per-harness native directory where agentplan writes rendered subagent definition files. One file per canonical agent, locked independently. See [custom-agents.md](custom-agents.md) for the full design.

**`settings`**: declares that agentplan owns individual top-level keys in the harness's own config file: `surfaceId`, gating `targetId`, `artifactPath`, the splice `format` (`json` or `toml`), and any file-specific `reservedExtras` (VS Code's `inputs`). The resolved settings row consumers read is projected from these declarations into `SETTINGS_TARGETS` (`src/settings/settings-targets.ts`), which also computes each file's `reservedKeys` by scanning the MCP registry, so a settings key can never claim a co-hosted MCP block key. See [usage.md](usage.md#sourcessettings) and [design/design-06-settings.md](design/design-06-settings.md).

**`nativeFiles`**: declares the harness's native-file TERRITORY — the dot-dir a `sources.files` `to` may write into (`{ surfaceId, targetId, root }`, e.g. `.claude`→claudeCode). It is ATTRIBUTION-ONLY: it materializes no fixed artifact of its own; the whole files that land inside `root` are user-declared via `sources.files`, owned per-file with the `native-file` lock kind. Its `targetId` is BOTH the attribution owner AND the harness gate: a `to` under this root materializes only when `targets.<targetId>` is enabled, and a disabled harness's native files are skipped and any previously-written one is removed under the content-hash proof, like every other whole-file surface. `native-target.ts` `nativeRootOwners()` projects these surfaces to attribute an expanded `to` to its owning harness — a pure projection replacing the former customAgents/skills leading-segment derivation and its `.github` exception (Copilot declares no `nativeFiles` surface because `.github` is shared repo infra, not a harness home). See [usage.md](usage.md#sourcesfiles) and [design/design-05-native-files.md](design/design-05-native-files.md).

## Naming: Surface, Target, Outputs

The registry uses a consistent suffix vocabulary for the stages a harness fact passes through. The same convention is stated in code at the `Surface` union in `src/agents/index.ts`:

- **`*Surface`**: an adapter capability declaration (or its 1:1 registry projection). `InstructionSurface`, `SkillsSurface`, `McpSurface`, `CustomAgentsSurface`, `SettingsSurface`, and `NativeFilesSurface` are the rows an agent lists in `AGENTS[].surfaces`.
- **`*Target`**: a resolved, projected destination row. `OwnedEntryMcpTarget` and `SettingsTarget` are derived from the declarations by a scan-by-kind (`OWNED_ENTRY_MCP_TARGETS`, `SETTINGS_TARGETS`) and carry the operational facts consumers splice with (container key, format, reserved keys).
- **`*Outputs`**: a per-run built bundle handed to apply, such as `NativeFilesOutputs` and `SettingsOutputs` (built by `buildSettingsOutputs`).
- **`*Artifact`**: a persisted lock/ledger member. `OwnedArtifact`, `OwnedEntryArtifact`, and `NativeFileArtifact` are the variants of the lock's `artifacts` array, so the lock-member vocabulary is uniform.
- **`*Attribution`**, **`*Record`**, **`*Outcome`**, **`*Result`**, and **`*Plan`** keep their existing roles. (`*Record`, e.g. `ArtifactLedgerRecord`, is a normalized ownership row projected from the lock, not one of the `artifacts[]` variants.)

## Detection and auto-discovery

The harness bridge planner in `harnesses.ts` decides which bridges are active using the shared root `targets` gate, keyed by `AgentId`:

1. If `agentplan.jsonc` has an explicit `targets.<agentId>` preference (`"enabled"` or `"disabled"`), that value wins.
2. Otherwise, `isAgentInstalled` checks the agent's `globalConfigPaths` under `$HOME` and auto-activates the bridge if the tool is installed.

A bridge has no intrinsic precondition: the gate alone decides it. When a tool is detected as installed, its instruction and skill bridge auto-activates without any config opt-in. An explicit `targets.<agentId>` overrides detection in either direction. The same `targets` entry also gates the agent's MCP artifact (which ANDs its own "servers declared" precondition on top), so one entry covers every surface the agent owns.

The bridge ledger ids embed the `AgentId`: Claude Code's bridges are recorded as `instructions:claudeCode` and `skills-bridge:claudeCode`. `planHarnessArtifacts` then turns each resolution into engine operations with ownership proofs, executed by the same whole-file artifact engine (`materializeArtifacts`) that cleans up retired MCP files:

- Active bridge: write the managed instruction copy and ensure the skills symlink. Ownership rules mirror the MCP planner: the `artifacts` ledger entry is the authority (a copy matching its recorded hash is rewritten; one that drifted is preserved with a warning and drops out of the ledger), the generated header and the predecessor script's header act as one-time adoption markers for files with no ledger record, and byte-identical content is always re-adopted. A symlink already pointing at the desired target is adopted; one pointing at a recorded or legacy managed target is retargeted; anything else is the user's.
- Inactive bridge: remove the instruction copy when the ledger hash or an adoption marker proves it is managed; remove the skills symlink when it points at a managed target. User files and user links are never touched.

Agentplan still writes the header into every managed copy as a human-readable warning ("do not edit directly"), but once a ledger entry exists the hash is the authority. That is why a hand-edited copy is preserved instead of silently overwritten.

### How MCP targets default

Detection drives MCP target defaults the same way it drives bridges. An MCP config file is a behavioral commitment (it makes the tool launch server processes), so a target defaults to enabled only when both hold:

1. The merged config declares at least one server.
2. The tool is detected installed via its `globalConfigPaths`.

Base-declared servers count here: extending the shared base config is itself the opt-in, since pulling in the base tooling is the act of accepting its declared servers. The user keeps control through their own config: disable an agent with `targets.<agentId>: "disabled"`, disable a single server with a per-server `{ "enabled": false }` override, or declare their own servers.

Explicit `targets.<agentId>` overrides the default in either direction. See [usage.md](usage.md) for recipes.

The "servers declared" precondition is intrinsic to the MCP surface only. An agent set to `targets.<agentId>: "enabled"` with no servers declared still gets its instruction and skills bridges but no empty `.mcp.json`. See the [MCP Contract shared gate](../agentplan-mcp-contract.md#the-shared-gate).

## Adding a new agent

Start by adding or updating one entry in `AGENTS`. Do not edit `generate.ts`, `list.ts`, `doctor.ts`, `resolve-state.ts`, or the schema generator directly: the projections derive from the registry.

**Registry entry checklist:**

- Choose a stable `id`. This becomes the lock target identity and cannot change once written.
- Declare `instructions` and/or `skills` surfaces only if the agent needs bridges. An MCP-only agent leaves both null; it then has no bridge surfaces but is still gated by its `AgentId` under root `targets`.
- Declare `detection.globalConfigPaths` from the tool's verified install location under `$HOME`.
- Declare `instructions.path` and `skills.path`/`skills.target` only if agentplan owns generated bridge files for this tool.
- For the `mcp` surface, declare it on the adapter's `McpSurface` — its `entryLocation` descriptor (container key, `format`, birth scaffolding), per-server `mapServer`, and `envReference` — before shipping. `OWNED_ENTRY_MCP_TARGETS` (`mcp/owned-entry-targets.ts`) is a projection of these rows, not a place to restate facts. Ship the mapper, ownership behavior, and list/doctor test coverage in the same PR.
- There is no per-agent default preference: every target shares the detection-gated default rule (see "How MCP targets default" above). Declaring `detection.globalConfigPaths` is what makes a target eligible for detection defaults.
- Encode disabled-server behavior in the surface's per-server mapper, not a registry flag: return `{ enabled: false }` when the tool's format persists disablement in the file (as `opencode` and `codex` do), or `undefined` to omit the server (as `claudeCode`, `cursor`, `junie`, `gemini`, and `copilot` do).

**Per-server value shape:**

- Reuse the `mcpServers` shape if the file is JSON with a `mcpServers` root key and the common local/remote shapes: add a thin per-agent wrapper over `mapMcpServersEntry` (`agents/mcp-servers.ts`) — as `mapClaudeCodeServerEntry` does, passing `remoteTransportType: 'http'` for Claude Code's remote entries — and declare the surface's `entryLocation.containerPath` as `['mcpServers']`.
- `mapOpencodeServerEntry` (root key `mcp`) and `mapVscodeServersEntry` (root key `servers`) are specific to opencode and Copilot/VS Code; do not reuse them for other tools.
- Use the Codex TOML path only for Codex. TOML requires the no-dependency writer/parser; do not use a third-party TOML library.

**Tests:**

Every new or changed agent needs coverage in `agent-registry-invariants.test.ts` that proves:

- Agent metadata appears in the generated schema, owned-entry MCP plan, lock, list, and verify projections.
- Secret-bearing values (`env`, `headers`, OAuth fields) do not appear in lock or report surfaces.
- Artifact paths and surface ids are unique across all registered agents (the test `'each MCP surface declares a unique artifact path and surface id'` covers this).

**Documentation:**

Update [output-families.md](output-families.md) if you add a new per-server value shape, and [mcp-harness-support.md](../mcp-harness-support.md) with the verified schema and source for the new tool's MCP surface.

## See also

- [lifecycle.md](lifecycle.md): full generate/materialize pipeline
- [output-families.md](output-families.md): `opencode`, `mcpServers`, `codexToml` families in detail
- [usage.md](usage.md): `agentplan.jsonc` configuration, harness bridge enable/disable, and MCP target control
- [../agentplan-harness-packages.md](../agentplan-harness-packages.md): architecture contract and migration history
- [../mcp-harness-support.md](../mcp-harness-support.md): verified MCP schema families and support evidence per tool
