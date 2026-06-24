---
description: Overview and architecture of Agentplan MCP, the zero-dependency workspace tool that declares MCP servers once and materializes per-tool config safely.
---

# Agentplan MCP

Agentplan MCP is the part of Agentplan that lets a workspace declare MCP servers once in `agentplan.jsonc` and materialize the correct per-tool config file for every agent that is enabled, using lock-backed ownership to avoid clobbering user-modified files.

## The Problem It Solves

Each agent tool (opencode, Claude Code, Codex, Cursor, Junie) reads MCP server config from a different file in a different format. Without coordination, a workspace that uses more than one of these tools must maintain the same server list in several places, in incompatible shapes, with no way to safely update them in sync or detect when one has drifted.

Agentplan solves this by treating the workspace `agentplan.jsonc` as the canonical server registry (the bare `mcp` server map) and a single root `targets` preference map (keyed by `AgentId`) as the switch for which agents to write files for. A single `agentplan generate` run validates the registry, builds each enabled artifact, computes SHA-256 content hashes, and writes only files it can prove it owns. The lock file records the previous hash so subsequent runs can distinguish "file we wrote" from "file the user edited."

## Quickstart

Declare a server in `agentplan.jsonc` and generate:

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

```
agentplan generate
```

With a server declared in your own config and no explicit targets, every tool detected as installed on the machine is materialized: an opencode user gets `opencode.json`, a Claude Code user gets `.mcp.json`, and so on. A root `targets.<agentId>` entry overrides detection in either direction (see [usage.md](usage.md)). Re-running `generate` is idempotent: Agentplan rewrites only files it owns and preserves any you have edited by hand.

## Core Concepts

| Term           | Meaning                                                                                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent          | One entry in `AGENTS` describing a tool: its detection, instruction/skill bridges, and MCP surface. An agent may declare any subset of these.                                                                         |
| Surface        | One capability an agent declares: an instruction bridge, a skill bridge, or an MCP target. Each is an independent nullable field.                                                                                     |
| Target         | An agent's MCP surface specifically: the file Agentplan materializes for that tool (e.g. `.cursor/mcp.json`).                                                                                                         |
| Output family  | The rendering format a target uses (`opencode`, `mcpServers`, or `codexToml`). Multiple targets can share one family.                                                                                                 |
| Materialize    | Write, update, or remove the on-disk artifact for a target according to the plan.                                                                                                                                     |
| Bridge         | A managed instruction copy (e.g. `CLAUDE.md`) or skills symlink (e.g. `.claude/skills`) for a tool that does not read `AGENTS.md` / `.agents/skills` directly.                                                        |
| Harness        | The bridge layer for a specific tool. An agent with instruction or skill bridge surfaces is gated by its `AgentId` under root `targets`; the bridge is managed via `harnesses.ts`.                                    |
| Lock ownership | Agentplan touches an artifact only when its on-disk state matches the recorded proof in `agentplan.lock.json`: a SHA-256 content hash for files, the exact link target for symlinks. A mismatch means you changed it. |
| Drift          | A managed file whose current hash differs from the lock. It is preserved, never clobbered.                                                                                                                            |
| Projection     | Deriving a consumer view (schema, lock, list, verify, materialization plan) from the single `AGENTS` array.                                                                                                           |

## Module Architecture

```
features/agentplan/
  cli.ts                         # CLI frontend: arg parsing, output formatting, file I/O
  src/
    agents/                      # agents bundle: registry + per-agent adapters + output families
      index.ts                   # AGENTS registry, Agent type,
      |                          #   detection, target-id derivation
      claude-code.ts             # Claude Code mcpServers artifact builder
      codex/                     # Codex agent adapter (index.ts) + TOML writer/parser (toml.ts)
      cursor.ts                  # Cursor mcpServers artifact builder
      junie.ts                   # Junie mcpServers artifact builder
      mcp-servers.ts             # shared mcpServers family builder + validator
      opencode.ts                # opencode artifact builder + output validator
      output-families.ts         # MCP_OUTPUT_FAMILIES registry
    apply.ts                     # the write transaction: ordering, artifact writes, ledger write
    artifacts/                   # surface-neutral artifact engine
      ledger.ts                  # OwnedArtifact entries + the structural lock parser
      materialize.ts             # materializeArtifacts: FS executor, proof-checked writes/removals, outcomes
      verify.ts                  # disk-state verification for every owned artifact
    mcp/                         # MCP planner: pure data in, pure data out
      validator.ts               # McpConfig type + validateMcpConfig (no agent imports)
      config.ts                  # resolveMcpConfig: base/user merge
      targets.ts                 # MCP_TARGETS derived from registry, buildMcpMaterializationPlan
      materialize.ts             # plan -> ArtifactOperations projection for the executor
      state-projection.ts        # generate/list/verify state projection from McpTargetPlan
    generate.ts                  # Orchestrator: load config, resolve sources, build plan, return GenerateResult
    harnesses.ts                 # HARNESSES registry derived from AGENTS, planHarnessArtifacts
    list.ts                      # list(): reads lock, returns ListResult
    verify.ts                    # verify(): compares live FS state to expected
    validation.ts                # Shared validation primitives + parseJsonc (over the vendored jsonc-parser)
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

The dependency graph is intentionally one-way:

```
cli.ts
  -> generate.ts, list.ts, verify.ts, harnesses.ts
       -> agents/index.ts  (registry + adapters)
       -> mcp/targets.ts, mcp/materialize.ts, mcp/config.ts, mcp/state-projection.ts
            -> artifacts/ledger.ts, artifacts/materialize.ts  (surface-neutral engine)
            -> mcp/validator.ts  (imports only validation.ts + agents/index.ts for target id list)
       -> validation.ts
```

`agents/index.ts` imports the per-agent builders, `output-families.ts`, the `McpConfig` type from `mcp/validator.ts`, and `validation.ts`. It does not import `mcp/targets.ts` or `generate.ts`. `mcp/targets.ts` reads `AGENTS` from `agents/index.ts` to derive `MCP_TARGETS` at module load time. The only edge back into `mcp/` is a type-only import of `McpConfig`, so there is no runtime cycle.

### Dashboard

The browser dashboard is a separate surface over the same engine. `src/ui.ts` is a loopback-only, token-gated HTTP server that serves the built frontend from `src/ui-dist/` plus a small JSON API: `/state` projects the resolved config, `/config-edit` applies an edit and regenerates the affected surfaces, and `/pick` runs a native folder or file dialog. The frontend source lives in `ui/` (Svelte 5, runes), built by vite into the committed `ui-dist/` bundle. Edits made in the dashboard apply immediately, so it replaces the edit-then-`generate` loop while it is open. Launch it with `agentplan ui` or `make agentplan-ui`; see [the ui command in usage.md](usage.md) for flags and the security model, and [DESIGN.md](../../features/agentplan/ui/DESIGN.md) for the visual design system.

The engine modules (`generate.ts`, `list.ts`, `verify.ts`) return plain data structures, and `apply.ts` owns the write transaction: the order of artifact writes, the ownership-proven materialization, and the single ledger write at the end. `cli.ts` is argv parsing, report formatting, and process exit codes; it never writes files itself. A second frontend, such as an MCP server, gets the same crash semantics for free because the transaction lives in the engine.

## Core Design Principles

### Data-object registry, not OOP adapters

`AGENTS` in `agents/index.ts` is a typed plain-object array. Every supported tool is one entry. The engine derives `MCP_TARGETS`, `HARNESSES`, the JSON Schema for `agentplan.schema.json`, the validator's known target-id set, and the lock/list/verify projections by projecting that array: no switch statements scattered across files.

The invariant test in `agent-registry-invariants.test.ts` proves this single-source property explicitly:

```ts
expect(Object.keys(HARNESSES)).toEqual(bridgeAgentIds)
expect(Object.keys(MCP_TARGETS)).toEqual(AGENT_MCP_TARGET_IDS)
```

Adding an agent means adding one entry to `AGENTS`. The projections update automatically.

### Lock ownership and content-hash drift detection

Agentplan writes MCP artifacts with lock-backed ownership. After each `generate` run, `agentplan.lock.json` records `targetId`, `artifactPath`, and a SHA-256 `contentHash` for each target it wrote. On the next run, `readPreviousMcpTargets` in `generate.ts` reads those three fields back. `resolveTargetStatus` in `mcp/targets.ts` then compares:

- If the file's current hash matches the lock's `previousContentHash`, Agentplan owns it and may update or remove it.
- If the hashes differ, the file has drifted (user edited it) and is preserved with a warning.
- If there is no lock entry, the file is user-owned and is preserved without a warning.

`materializeMcpArtifacts` in `mcp/materialize.ts` re-checks the hash immediately before each write or removal to close the race between planning and writing.

The lock is a ledger, not a report: an entry exists only for owned artifacts and carries exactly `targetId`, `artifactPath`, and `contentHash`. Everything a human wants to know (status, reasons, preferences) is recomputed live by `list` and `doctor`, never persisted.

### Secret safety

`env`, `headers`, and OAuth values in `mcp` server entries are consumed by the generated artifact (so the tool can start the server) but are never copied into `agentplan.lock.json`, `agentplan list` output, `agentplan doctor` output, warnings, or validation error messages. The invariant test in `agent-registry-invariants.test.ts` asserts this directly by planting sentinel strings in those fields and verifying they do not appear in lock, list, or verify output.

### Auto-discovery and the bridge/MCP split

Each `Agent` entry declares `detection.globalConfigPaths`: a list of paths relative to `os.homedir()`. `isAgentInstalled` checks whether any of those paths exist on disk. When a tool is detected as installed, its instruction and skill bridge auto-activates; no manual opt-in is needed. A root `targets.<agentId>` preference (`"enabled"` or `"disabled"`) can override this in either direction.

A single root `targets` map keyed by `AgentId` gates every surface an agent owns. The bridges have no intrinsic precondition, so the gate alone decides them. The MCP artifact is a behavioral commitment (it makes the tool launch server processes), so it ANDs one intrinsic precondition on top of the gate: servers must be declared. A target therefore defaults to enabled only when servers are declared and the tool is detected installed. Base-declared servers count: extending the shared base config is itself the opt-in, since pulling in the base tooling is the act of accepting its declared servers, and detection then selects which installed tools receive that config. The user keeps control through their own config: disable an agent with `targets.<agentId>: "disabled"`, disable a single server with a per-server `{ "enabled": false }` override, or declare their own servers. Because the gate composes each surface's own precondition, an agent set to `"enabled"` with no servers still gets its bridges but no empty `.mcp.json`.

An earlier revision kept MCP targets explicit-only (plus an opencode-only default) on the theory that writing server-launching config on mere detection would be surprising. That rule guarded the wrong variable: the opencode exception wrote server config even on machines without opencode installed, while users of every other detected tool got nothing without manual opt-in. The current rule keeps the zero-intent case off entirely and stops writing config for tools that are not present.

### Zero npm install

The policy is **zero npm install**, not zero dependencies, for two reasons:

- **Security.** Agentplan is a workspace bootstrap tool: `session-start` executes it on every session, and it writes files that other tools then execute (MCP servers launch processes). Pulling third-party code into that position through a package manager would make every transitive dependency, and every future published version, a supply-chain vector for the whole workspace.
- **Ease of installation.** The runtime is bare `node cli.ts`. It works on a fresh clone before any package manager has run; `devDependencies` exist only for tests and formatting. A bootstrap tool must not depend on the thing it bootstraps.

A **pinned, reviewed, vendored snapshot** satisfies both: it keeps `node cli.ts` working on a fresh clone, and it is safer than an npm dependency because the surface is frozen, reviewed once, never auto-updates, runs no install scripts, and pulls nothing transitively. The bar is deliberately high (load-bearing, maximally trusted source, zero transitive deps, permissive license, battle-tested) and almost nothing clears it. The one current case is `src/vendor/jsonc-parser` (Microsoft, MIT, no deps), the comment-preserving JSONC editor used to read and edit `agentplan.jsonc` in place. Vendored libraries are pinned `devDependencies` bundled into a single committed file by `npm run vendor`; the full policy and how-to is [vendoring.md](vendoring.md).

For everything below that bar, the accepted cost is owning serialization edge cases: `mcp/validator.ts` hand-rolls validation on `validation.ts` primitives, and the Codex adapter (`agents/codex/toml.ts`) carries a small deterministic TOML writer and subset parser rather than a TOML library. The TOML round-trip self-check and the output validators exist to make that cost visible at generate time instead of in a tool's parser.

## The Materialization Pipeline

A single `agentplan generate` call runs the following sequence (all return data; no file I/O until the end):

1. Parse `agentplan.jsonc` (JSONC) and resolve the base config from `extends`.
2. Merge base and user `mcp` sections via `resolveMcpConfig` in `mcp/config.ts`.
3. Validate the merged config with `validateMcpConfig` in `mcp/validator.ts`.
4. Read previous lock targets and existing on-disk artifact hashes.
5. Build `McpMaterializationPlan` via `buildMcpMaterializationPlan` in `mcp/targets.ts`: one `McpTargetPlan` per registered target, each carrying `status` (`write`, `update`, `unchanged`, `preserve`, `remove`, `skip`) and `reason`.
6. Build `McpArtifact[]` by calling each agent's `buildArtifact` function.
7. Assemble `GenerateResult` including `mcpPlan` and `mcpArtifacts`.
8. Write files in order: `AGENTS.md`, the MCP artifacts (via `materializeMcpArtifacts`), `agentplan.lock.json`, `agentplan.schema.json`, then harness bridges (via `materializeHarnesses`).

`agentplan list` and `agentplan doctor` read the lock and re-run the planning step to produce a `McpMaterializationPlan`, then call the projection functions in `mcp/state-projection.ts` (`projectMcpListArtifactState`, `projectMcpDoctorState`) to map plan status into user-facing state strings. They never reimplement the planning logic.

## Where to Go Next

Start from what you are trying to do:

| I want to...                                         | Go to                                                  |
| ---------------------------------------------------- | ------------------------------------------------------ |
| Add an MCP server to my workspace                    | [usage.md](usage.md) (config reference + recipes)      |
| Enable a specific tool's config file                 | [usage.md](usage.md) (worked recipes)                  |
| Understand why a file was preserved or not rewritten | [lifecycle.md](lifecycle.md) (ownership state machine) |
| Add a new agent or change detection                  | [harnesses.md](harnesses.md) (adding a new agent)      |
| Change how a tool's config is rendered               | [output-families.md](output-families.md)               |
| Read the design decisions and failure model          | [usage.md](usage.md#decisions-and-failure-model)       |

Or by document:

| Doc                                      | What it covers                                                                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [harnesses.md](harnesses.md)             | The `Agent` type, every registered agent, detection logic, and how to add a new agent                                                                |
| [lifecycle.md](lifecycle.md)             | The full MCP materialization pipeline, lock ownership, drift detection, and artifact cleanup                                                         |
| [output-families.md](output-families.md) | The three output families (`opencode`, `mcpServers`, `codexToml`), how per-agent adapters map `McpConfig` to artifact content, and output validation |
| [usage.md](usage.md)                     | CLI commands and flags, config reference (`agentplan.jsonc` shape), base/user merge rules, testing approach                                          |

## See Also

- [Agentplan MCP Contract](../agentplan-mcp-contract.md): design decisions, target selection rules, and the merge/ownership contract
- [Agentplan Harness Packages](../agentplan-harness-packages.md): architecture contract for the agent model and adding agents
