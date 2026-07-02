---
description: What Agentplan is, how to use it, and how it works. The zero-dependency workspace tool that declares your agent setup once and safely materializes per-tool config, instruction bridges, skills, and subagents.
---

# Agentplan

Agentplan keeps your AI coding tools in sync. Declare your MCP servers, instructions, skills, and subagents once in `agentplan.jsonc`, run `agentplan generate`, and it writes the right config file for every tool you use, each in that tool's own format. It only ever rewrites files it can prove it wrote, so your hand edits survive every run.

New here? Read down to [Where to go next](#where-to-go-next), pick the task you came for, and stop. The [Architecture](#architecture) section after it is for people extending Agentplan, not using it.

## The problem

Every agent tool reads its setup from a different file in a different format. opencode reads `opencode.json`, Claude Code reads `.mcp.json` and `CLAUDE.md`, Codex reads TOML, and Cursor, Junie, Gemini, Copilot, and Pi each want their own. A workspace that uses more than one of them keeps the same server list, the same instructions, and the same skills in several incompatible shapes, with no safe way to update them together or to notice when one has drifted.

Agentplan makes `agentplan.jsonc` the single source. You edit one file; it writes the rest, and it never overwrites an edit you made by hand.

## What Agentplan is, and is not

Agentplan orchestrates the agent setup you already have. It does not fetch, install, or update anything. It reads sources already on your machine (a shared team base, the repos you work in, your personal skill folders) and writes the native config each tool reads. Package managers like Vercel `skills` or Microsoft APM install packages from a registry; Agentplan decides which local sources are active and renders them for each tool. The two compose: install with one, materialize with the other.

Three properties set it apart from write-once-apply-everywhere tools:

- It aggregates from many sources. Instructions, skills, and subagents can come from a shared repo, the repos you work in, a personal folder, anywhere you point it. Agentplan resolves them into one runtime view per tool instead of making you install everything from a single registry.
- It layers, it does not overwrite. A tracked base config carries the team baseline; your local `agentplan.jsonc` extends it, adds or disables sources, and overrides individual skills. Your setup wins over the shared default, and a file you edited is never clobbered (see [How it works](#how-it-works)).
- It builds on the standards, per tool. It reads and writes the `AGENTS.md` and `.agents/skills` conventions, then bridges to each tool's own format (`CLAUDE.md`, `.cursor/mcp.json`, Codex TOML, and the rest) rather than inventing a new agent runtime.

The short version: not one rules file pushed to every agent, but many local sources composed, layered, and materialized across four surfaces (instructions, skills, MCP servers, subagents), with your edits preserved.

## Quickstart

Declare a server in `agentplan.jsonc`:

```jsonc
{
  "extends": ".acme-workspace/agentplan.base.json",
  "mcp": {
    "docs": {
      "command": "node",
      "args": ["scripts/mcp/docs-server.js"],
    },
  },
}
```

Generate:

```
agentplan generate
```

Agentplan writes config for every tool it detects as installed. An opencode user gets `opencode.json`, a Claude Code user gets `.mcp.json`, and so on. Run it again and nothing changes: it rewrites only files it owns and leaves anything you edited alone. A root `targets.<agentId>` entry overrides detection in either direction (see [usage.md](usage.md)).

`agentplan clean` is the inverse. It reads the lock as a manifest and removes everything `generate` produced, down to the lock and schema, while preserving any artifact you edited and never deleting the lock while an owned file survives. See the [clean command in usage.md](usage.md#clean).

## How it works

Four ideas carry the whole tool.

**One canonical config.** `agentplan.jsonc` is the single source of truth. The bare `mcp` map lists your servers; the root `targets` map, keyed by tool, decides who gets files. You edit this one file, and Agentplan derives everything else from it.

**Surfaces.** A tool needs more than MCP servers, so Agentplan manages up to four surfaces per tool: an MCP config file, an instruction bridge (a managed copy like `CLAUDE.md` for tools that do not read `AGENTS.md` directly), a skills symlink, and subagent definitions. Each tool declares which surfaces it has; any can be absent.

**Detection decides who gets files.** Agentplan checks whether each tool is installed by looking for its global config under your home directory. Installed tools get their instruction and skill bridges automatically. A tool gets MCP config only when it is installed and you have declared servers. Override either way with `targets.<agentId>: "enabled"` or `"disabled"`.

**Ownership keeps your edits safe.** After each run, the lock file records a SHA-256 hash of every file Agentplan wrote. On the next run, if a file still matches its recorded hash, Agentplan owns it and may update or remove it. If you changed it, the hash will not match, and Agentplan preserves your version with a warning. A file Agentplan never wrote is never touched.

The rest is precise terminology for those ideas:

| Term           | Meaning                                                                                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent          | One entry in `AGENTS` describing a tool: its detection, instruction/skill bridges, and MCP surface. An agent may declare any subset of these.                                                                         |
| Surface        | One capability an agent declares: an instruction bridge, a skill bridge, or an MCP target. Each is an independent nullable field.                                                                                     |
| Target         | An agent's MCP surface specifically: the file Agentplan materializes for that tool (e.g. `.cursor/mcp.json`).                                                                                                         |
| Output family  | The rendering format a target uses (`opencode`, `mcpServers`, `codexToml`, or `vscodeServers`). Multiple targets can share one family.                                                                                |
| Materialize    | Write, update, or remove the on-disk artifact for a target according to the plan.                                                                                                                                     |
| Bridge         | A managed instruction copy (e.g. `CLAUDE.md`) or skills symlink (e.g. `.claude/skills`) for a tool that does not read `AGENTS.md` / `.agents/skills` directly.                                                        |
| Harness        | The bridge layer for a specific tool. An agent with instruction or skill bridge surfaces is gated by its `AgentId` under root `targets`; the bridge is managed via `harnesses.ts`.                                    |
| Lock ownership | Agentplan touches an artifact only when its on-disk state matches the recorded proof in `agentplan.lock.json`: a SHA-256 content hash for files, the exact link target for symlinks. A mismatch means you changed it. |
| Drift          | A managed file whose current hash differs from the lock. It is preserved, never clobbered.                                                                                                                            |
| Projection     | Deriving a consumer view (schema, lock, list, doctor, materialization plan) from the single `AGENTS` array.                                                                                                           |

## Where to go next

Start from what you are trying to do:

| I want to...                                         | Go to                                                  |
| ---------------------------------------------------- | ------------------------------------------------------ |
| Add an MCP server to my workspace                    | [usage.md](usage.md) (config reference + recipes)      |
| Enable a specific tool's config file                 | [usage.md](usage.md) (worked recipes)                  |
| Understand why a file was preserved or not rewritten | [lifecycle.md](lifecycle.md) (ownership state machine) |
| Add a new agent or change detection                  | [harnesses.md](harnesses.md) (adding a new agent)      |
| Change how a tool's config is rendered               | [output-families.md](output-families.md)               |
| Add or edit a subagent definition                    | [custom-agents.md](custom-agents.md)                   |
| Read the design decisions and failure model          | [usage.md](usage.md#decisions-and-failure-model)       |
| Cut a release or set up release CI                   | [releasing.md](releasing.md)                           |

Or by document:

| Doc                                      | What it covers                                                                                                                                                       |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [usage.md](usage.md)                     | CLI commands and flags, config reference (`agentplan.jsonc` shape), base/user merge rules, testing approach                                                          |
| [lifecycle.md](lifecycle.md)             | The full MCP materialization pipeline, lock ownership, drift detection, and artifact cleanup                                                                         |
| [harnesses.md](harnesses.md)             | The `Agent` type, every registered agent, detection logic, and how to add a new agent                                                                                |
| [output-families.md](output-families.md) | The four output families (`opencode`, `mcpServers`, `codexToml`, `vscodeServers`), how per-agent adapters map `McpConfig` to artifact content, and output validation |
| [custom-agents.md](custom-agents.md)     | The custom-agents (subagent) surface: canonical frontmatter, per-harness translation, and the express/afford/drop/skip gate                                          |
| [vendoring.md](vendoring.md)             | The zero-npm-install policy and how to vendor a dependency when one clears the bar                                                                                   |
| [releasing.md](releasing.md)             | The bumpy-driven version/tag/release flow, `release.ts`'s create vs. upload asset modes, and the `BUMPY_GH_TOKEN` setup prerequisite                                 |

The two top-level contract docs sit beside the codebase:

- [Agentplan MCP Contract](../agentplan-mcp-contract.md): design decisions, target selection rules, and the merge/ownership contract
- [Agentplan Harness Packages](../agentplan-harness-packages.md): architecture contract for the agent model and adding agents

## Architecture

You do not need this section to use Agentplan. It is the map for extending it: the module layout, the one-way dependency graph, the design principles, and the exact write pipeline.

### Module layout

```
features/agentplan/
  cli.ts                         # CLI frontend: arg parsing, output formatting, file I/O
  src/
    agents/                      # agents bundle: registry + per-agent adapters + output families
      index.ts                   # AGENTS registry, Agent/Surface types,
      |                          #   detection, surface/target-id derivation
      claude-code.ts             # Claude Code mcpServers artifact builder
      codex/                     # Codex agent adapter (index.ts) + TOML writer/parser (toml.ts)
      copilot.ts                 # GitHub Copilot vscodeServers artifact builder
      cursor.ts                  # Cursor mcpServers artifact builder
      gemini.ts                  # Gemini mcpServers artifact builder
      junie.ts                   # Junie mcpServers artifact builder
      mcp-servers.ts             # shared mcpServers family builder + validator
      opencode.ts                # opencode artifact builder + output validator
      vscode-servers.ts          # shared vscodeServers (.vscode/mcp.json) family builder
      mcp-diagnostics.ts         # AgentMcpDiagnosticCollector type + diagnostic input contract
      output-families.ts         # MCP_OUTPUT_FAMILIES registry
    apply.ts                     # the write transaction: ordering, per-surface materialize, ledger write
    artifacts/                   # surface-neutral artifact engine
      ledger.ts                  # OwnedArtifact entries + the structural lock parser
      materialize.ts             # materializeArtifacts: FS executor, proof-checked writes/removals, outcomes
      surface-plan.ts            # SurfacePlan type: one surface's operations + ledger + diagnostics
      doctor.ts                  # owned-artifact disk-state checks for the doctor projection
    custom-agents/               # custom-agents (subagent) subsystem
      sources.ts                 # canonical custom-agent source roots + implicit source
      scan-graph.ts              # cross-read graph: which harness dirs auto-load which others
      overlap-guard.ts           # safety abort when sibling dirs would double-load a definition
      parse.ts                   # canonical md+YAML agent file parser
      renderers/markdown.ts      # md+YAML renderer (every harness but Codex)
      renderers/codex-toml.ts    # Codex .toml renderer (body -> developer_instructions)
    mcp/                         # MCP planner: pure data in, pure data out
      validator.ts               # McpConfig type + validateMcpConfig (imports only validation.ts)
      config.ts                  # resolveMcpConfig: base/user merge
      targets.ts                 # MCP_TARGETS derived from registry, buildMcpMaterializationPlan
      materialize.ts             # plan -> ArtifactOperations projection for the executor
      state-projection.ts        # generate/list/doctor state projection from McpTargetPlan
    generate.ts                  # Orchestrator: load config, resolve sources, build plan, return GenerateResult
    generate-workspace.ts        # single engine entry: assemble every surface, apply via the transaction
    config-pipeline.ts           # shared load/resolve pipeline reused by generate and the read projections
    resolve-state.ts             # tolerant read projection over the same config + MCP merge (feeds doctor + UI)
    issues.ts                    # projectIssues: maps diagnostics into UI-routable issue rows
    diagnostics.ts               # Diagnostic type: the single signal channel for every command
    doctor.ts                    # doctor(): compares live FS state to expected, reports drift
    harnesses.ts                 # HARNESSES registry derived from AGENTS, planHarnessArtifacts
    list.ts                      # list(): reads lock, returns ListResult
    validation.ts                # Shared validation primitives + parseJsonc (over the vendored jsonc-parser)
    gate.ts                      # resolveAgentGate: the cross-surface enable/disable gate (not MCP-specific)
    paths.ts                     # siblingGeneratedPath helper
    vendor/jsonc-parser          # Vendored Microsoft jsonc-parser (parse + comment-preserving edit)
    managed-packages.ts          # Managed package helpers
    skills/                      # Skill subsystem: discovery, preferences, and
      runtime-artifacts.ts       #   the runtime planner feeding the artifact engine
    ui.ts                        # dashboard server: loopback + token gated; /state, /config-edit, /pick API
    ui-dist/                     # built dashboard bundle the server ships (generated from ui/, committed)
  ui/                            # Svelte 5 dashboard frontend source; DESIGN.md is its design-system spec
```

### Dependency direction

Dependencies run one way:

```
cli.ts
  -> generate.ts, generate-workspace.ts, list.ts, doctor.ts, harnesses.ts
       -> agents/index.ts  (registry + adapters)
       -> gate.ts  (resolveAgentGate: the shared cross-surface enable/disable gate)
       -> mcp/targets.ts, mcp/materialize.ts, mcp/config.ts, mcp/state-projection.ts
            -> artifacts/ledger.ts, artifacts/materialize.ts  (surface-neutral engine)
            -> mcp/validator.ts  (imports only validation.ts)
       -> validation.ts
```

`gate.ts` is a leaf below every planner. It imports only the `AgentId` type from `agents/index.ts` and the `McpTargetPreference` type from `mcp/validator.ts`. The harness planner, the MCP planner (`mcp/targets.ts`), and resolve-state all import `resolveAgentGate` from it, so the gate belongs to no single surface and `mcp/` is not a runtime hub for it.

`mcp/validator.ts` imports only `validation.ts`, so it is a pure config validator with no edge back into `agents/`. `agents/index.ts` imports the per-agent builders, `output-families.ts`, the `McpConfig` type from `mcp/validator.ts`, and `validation.ts`; it does not import `mcp/targets.ts` or `generate.ts`. `mcp/targets.ts` reads `AGENTS` from `agents/index.ts` at module load to derive `MCP_TARGETS`, and its only edge back is a type-only import of `McpConfig`, so nothing forms a runtime cycle.

### One engine, two frontends

The CLI and the browser dashboard are two frontends over one engine. The engine modules (`generate.ts`, `list.ts`, `doctor.ts`) return plain data, and `apply.ts` owns the write transaction: the order of artifact writes, the per-surface ownership-proven materialization, and the single ledger write at the end. `generateWorkspace` assembles every surface (instructions, MCP, harness bridges, skills, custom agents) and applies it through that transaction, and `generate` calls `generateWorkspace` too (passing `dryRun` for a plan), so `cli.ts` only parses argv, formats reports, and sets exit codes. It never writes files itself.

`src/ui.ts` is a loopback-only, token-gated HTTP server that serves the built frontend from `src/ui-dist/` plus a small JSON API: `/state` projects the resolved config, `/config-edit` applies an edit and regenerates the affected surfaces, and `/pick` runs a native folder or file dialog. The frontend source lives in `ui/` (Svelte 5, runes), and vite builds it into the committed `ui-dist/` bundle. Dashboard edits apply immediately, so while it is open it replaces the edit-then-`generate` loop. Launch it with `agentplan ui`; see [the ui command in usage.md](usage.md) for flags and the security model, and [DESIGN.md](../ui/DESIGN.md) for the visual design system.

Editing config is a separate two-phase mutation, not part of the artifact transaction. `config-edit` writes the user's source of truth (`agentplan.jsonc`) first, then regenerates the affected surfaces. The config is what the user asked for; materialization is downstream, so the config write always lands and only regeneration can fail after it. The two failure modes differ. A handled failure (a generator returning `{ ok: false }`, e.g. an invalid skill or a custom-agent safety abort) reports `ok` with `runtimeStale` set, so the dashboard keeps the saved config and flags the stale artifacts. An unexpected generator throw surfaces as an error, by which point the config is already written. Either way, re-running `generate` reconciles the artifacts. So "single write transaction" scopes to artifact materialization; the config write is a separate, source-first step that is never rolled back.

### Design principles

#### Data-object registry, not OOP adapters

`AGENTS` in `agents/index.ts` is a typed plain-object array with one entry per supported tool. The engine projects that array to derive `MCP_TARGETS`, `HARNESSES`, the JSON Schema for `agentplan.schema.json`, the validator's known target-id set, and the lock/list/doctor views. No switch statements scattered across files.

The invariant test in `agent-registry-invariants.test.ts` proves this single-source property:

```ts
expect(Object.keys(HARNESSES)).toEqual(bridgeAgentIds)
expect(Object.keys(MCP_TARGETS)).toEqual(AGENT_MCP_TARGET_IDS)
```

Adding an agent means adding one entry to `AGENTS`. The projections follow automatically.

#### Lock ownership and content-hash drift detection

Agentplan writes MCP artifacts with lock-backed ownership. After each `generate` run, `agentplan.lock.json` records every owned MCP artifact in the unified `artifacts[]` ledger under an `mcp:<surfaceId>` id, carrying its `path` and a SHA-256 `contentHash`. On the next run, `readPreviousMcpTargets` in `generate.ts` reads ownership back via `readUnifiedMcpOwnership` (which also migrates the legacy `mcp.targets[]` section an older lock may carry). `resolveTargetStatus` in `mcp/targets.ts` then compares the file's current hash against the lock:

- Hash matches `previousContentHash`: Agentplan owns the file and may update or remove it.
- Hashes differ: the file has drifted (you edited it) and is preserved with a warning.
- No lock entry: the file is user-owned and is preserved without a warning.

The surface-neutral executor `materializeArtifacts` in `artifacts/materialize.ts` re-checks the on-disk hash against the recorded proof immediately before each write or removal, closing the race between planning and writing. `mcp/materialize.ts` projects the MCP plan into the executor's `ArtifactOperations` via `planToArtifactOperations`, so the MCP surface runs the same proof-checked path as every other surface.

The lock is a ledger, not a report. An entry exists only for owned artifacts and carries exactly `targetId`, `artifactPath`, and `contentHash`. Everything a human wants to know (status, reasons, preferences) is recomputed live by `list` and `doctor`, never persisted.

#### Secret safety

The generated artifact consumes `env`, `headers`, and OAuth values from `mcp` server entries so the tool can start the server, but Agentplan never copies them into `agentplan.lock.json`, `agentplan list` output, `agentplan doctor` output, warnings, or validation error messages. The invariant test in `agent-registry-invariants.test.ts` plants sentinel strings in those fields and asserts they never appear in lock, list, or doctor output.

#### Auto-discovery and the bridge/MCP split

Each `Agent` entry declares `detection.globalConfigPaths`, a list of paths relative to `os.homedir()`. `isAgentInstalled` checks whether any of them exist. When a tool is detected as installed, its instruction and skill bridges auto-activate with no manual opt-in. A root `targets.<agentId>` preference (`"enabled"` or `"disabled"`) can override this either way.

The root `targets` map keyed by `AgentId` gates every surface an agent owns. Bridges have no intrinsic precondition, so the gate alone decides them. The MCP artifact is a behavioral commitment (it makes the tool launch server processes), so it ANDs one precondition on top of the gate: servers must be declared. A target therefore defaults to enabled only when servers are declared and the tool is detected as installed. Base-declared servers count, because extending the shared base config is itself the opt-in: pulling in the base tooling accepts its declared servers, and detection then selects which installed tools receive that config. You keep control through your own config: disable an agent with `targets.<agentId>: "disabled"`, disable one server with a per-server `{ "enabled": false }` override, or declare your own servers. Because the gate composes each surface's own precondition, an agent set to `"enabled"` with no servers still gets its bridges but no empty `.mcp.json`.

An earlier revision kept MCP targets explicit-only (plus an opencode-only default), on the theory that writing server-launching config on mere detection would be surprising. That rule guarded the wrong variable: the opencode exception wrote server config even on machines without opencode installed, while users of every other detected tool got nothing without manual opt-in. The current rule keeps the zero-intent case off entirely and stops writing config for absent tools.

#### Zero npm install

The policy is zero npm install, not zero dependencies, for two reasons:

- Security. Agentplan is a workspace bootstrap tool: `session-start` runs it every session, and it writes files that other tools then execute (MCP servers launch processes). Pulling third-party code into that position through a package manager would make every transitive dependency, and every future published version, a supply-chain vector for the whole workspace.
- Ease of installation. The runtime is bare `node cli.ts`. It works on a fresh clone before any package manager has run; `devDependencies` exist only for tests and formatting. A bootstrap tool must not depend on the thing it bootstraps.

A pinned, reviewed, vendored snapshot satisfies both. It keeps `node cli.ts` working on a fresh clone, and it is safer than an npm dependency because the surface is frozen, reviewed once, never auto-updates, runs no install scripts, and pulls nothing transitively. The bar is deliberately high (load-bearing, maximally trusted source, zero transitive deps, permissive license, battle-tested), and almost nothing clears it. The one current case is `src/vendor/jsonc-parser` (Microsoft, MIT, no deps), the comment-preserving JSONC editor that reads and edits `agentplan.jsonc` in place. Vendored libraries are pinned `devDependencies` bundled into a single committed file by `npm run vendor`; the full policy and how-to is in [vendoring.md](vendoring.md).

Everything below that bar costs owning serialization edge cases: `mcp/validator.ts` hand-rolls validation on `validation.ts` primitives, and the Codex adapter (`agents/codex/toml.ts`) carries a small deterministic TOML writer and subset parser instead of a TOML library. The TOML round-trip self-check and the output validators make that cost visible at generate time rather than in a tool's parser.

### The write pipeline

A single `agentplan generate` call runs this sequence. Every step returns data; no file I/O happens until the end.

1. Parse `agentplan.jsonc` (JSONC) and resolve the base config from `extends`.
2. Merge base and user `mcp` sections via `resolveMcpConfig` in `mcp/config.ts`.
3. Validate the merged config with `validateMcpConfig` in `mcp/validator.ts`.
4. Read previous lock targets and existing on-disk artifact hashes.
5. Build `McpMaterializationPlan` via `buildMcpMaterializationPlan` in `mcp/targets.ts`: one `McpTargetPlan` per registered target, each carrying `status` (`write`, `update`, `unchanged`, `preserve`, `remove`, `skip`) and `reason`.
6. Build `McpArtifact[]` by calling each agent's `buildArtifact` function, then project those plus the plan into the `mcp` surface's `ArtifactOperations`. The harness bridge plan produces the `harness` surface the same way.
7. Assemble `GenerateResult` carrying `surfacePlans` (the `mcp` and `harness` `SurfacePlan` rows, each with its operations, ledger, and diagnostics, in fixed write order) and `mcpPlan` (the planner's desired target state). The result carries no separate `mcpArtifacts` array; the artifacts live inside the `mcp` surface's operations.

`apply.ts` then writes to disk in this order (see `applyGenerateOutputs`):

1. The user config, only when this run created it from the default template.
2. `AGENTS.md`, only when its content actually changed.
3. The pre-lock surfaces in fixed order: `result.surfacePlans` (`mcp`, then `harness`) followed by the optional `customAgents` surface. `assertSurfacesDisjoint` fails loudly if two surfaces target the same path, then each surface runs its own `materializeArtifacts` pass (surface-major: one surface's removals and writes finish before the next begins). There is no surface-specific `materializeMcpArtifacts` / `materializeHarnesses` call; every surface goes through the one surface-neutral executor.
4. The skills runtime (legacy package cleanup plus the runtime ops).
5. `agentplan.lock.json`, the unified ledger merging every surface's ownership records (harness, skills, custom-agent entries). The lock write follows every artifact write, including the skills runtime, so a crash in between never leaves a ledger claiming unwritten files.
6. `agentplan.schema.json`.

Every artifact surface, including the skills runtime, is materialized before the lock, never after it.

`agentplan list` and `agentplan doctor` read the lock and re-run the planning step to produce a `McpMaterializationPlan`, then call the projection functions in `mcp/state-projection.ts` (`projectMcpListArtifactState`, `projectMcpDoctorState`) to map plan status into user-facing state strings. They never reimplement the planning logic.
