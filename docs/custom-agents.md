---
description: How Agentplan's custom-agents surface works: one canonical agent file per agent, per-harness renderers, the portable-core frontmatter, capability-restriction safety, cross-read overlap guard, and per-file lock ownership.
---

# Agentplan Custom Agents

A custom agent (subagent) is authored once as a single canonical Markdown file and materialized into each enabled harness's native subagent directory. Every agent in the registry (`features/agentplan/src/agents/index.ts`) declares a `customAgents` surface, so this is a fully shipped surface across all eight harnesses, not an opt-in. The surface mirrors the MCP and skills surfaces: lock-backed ownership, drift detection, and `doctor` coverage.

The engine code lives in `features/agentplan/src/custom-agents/`. This doc is the living reference; where it disagrees with the code, the code wins.

## The model: one canonical file, per-harness renderers

The author writes one Markdown file per agent. The file is parsed once into a typed `CanonicalAgent` (`custom-agents/parse.ts`), then each enabled harness's renderer emits the harness-native file over an allowlisted field set. There is no shared subagent directory every tool reads (unlike skills, which symlink from `.agents/skills/`): the Codex TOML target and the per-harness field differences make a single shared location impossible, so agentplan generates one file per harness instead of symlinking.

### The portable core only

The canonical frontmatter is the PORTABLE core: `name`, `description`, and `readonly`, plus the Markdown body (the system prompt). `CANONICAL_FRONTMATTER_KEYS` in `parse.ts` is exactly `{ name, description, readonly }`.

```yaml
---
name: my-agent
description: When to delegate to this agent.
readonly: true        # optional restriction; see the readonly support note below
---

The system prompt body goes here.
```

- `name` is the identity. It is required, and a duplicate `name` across two source files is a hard error (`custom-agent-duplicate-name`).
- `description` is the matching/delegation text. Required.
- `readonly` is the one portable capability restriction (a plain bool). Optional.
- The body is the system prompt. An empty body is an error (`custom-agent-missing-body`).

`model`, `tools`, and `mcpServers` are REJECTED. The parser raises `custom-agent-unknown-field` for any key outside the portable core. The reason is portability: those fields carry harness-specific namespaced tokens (a Claude `model: sonnet` means nothing to opencode, which wants a provider id; Gemini, Copilot, and Codex name models differently; tool names and MCP server ids differ per harness too), so raw-copying them across harnesses would materialize invalid config. Unknown keys are rejected rather than silently dropped because a dropped key could be a capability-restricting field (Junie `disallowedTools`, opencode `permission`, Pi `inheritProjectContext`), and silently dropping such a field would render an agent MORE capable than its author declared. Re-adding `model`/`tools`/`mcpServers` would require a real per-harness mapping (a `modelTier` abstraction plus tool/server namespace maps), tracked as separate future work, not a verbatim copy.

### Identity must match the filename

The source filename stem must equal the frontmatter `name` (`my-agent` -> `my-agent.md`, or Copilot-style `my-agent.agent.md`). A mismatch is a hard error (`custom-agent-name-filename-mismatch`). This is what lets filename-identity harnesses (opencode, Pi) and name-identity harnesses (Claude, Cursor, Junie, Gemini, Codex, Copilot) resolve the same agent identity.

## Sources

Custom-agent sources are global-only directories (optionally one glob segment to fan out across repos). There is no scoped or namespaced exposure: agents render as flat per-harness files with no namespace wrapper.

Two source kinds combine, base-first then user, deduplicated by path:

- **Configured sources**: the `customAgents` source roots declared in config (and inherited through the `extends` chain, so a config that only extends a base still resolves the base's sources).
- **The implicit global source**: `.agentplan/agents` (`IMPLICIT_CUSTOM_AGENT_SOURCE` in `custom-agents/sources.ts`) is always prepended, tool-owned and read regardless of config. It is a single flat dir (never recursive), deduped so configuring it explicitly does not double it.

A source file whose basename collides with an ambient instruction filename (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) is a `custom-agent-reserved-file` error: those names are force-loaded as always-on instructions by AGENTS-convention harnesses, so they cannot also be agent definitions.

## Per-harness registry

Each harness's `customAgents` surface declares its output directory, file format, identity rule, the frontmatter fields it documents, and any sibling dirs it cross-reads. These values are pulled directly from the `customAgents({...})` call sites in `agents/index.ts`.

| Agent id     | Output dir         | File format       | Identity    | Allowed fields              | Cross-reads          | readonly expression        |
| ------------ | ------------------ | ----------------- | ----------- | --------------------------- | -------------------- | -------------------------- |
| `opencode`   | `.opencode/agents` | md+YAML           | filename    | `description`               | none                 | `permission: { edit: deny, bash: deny }` |
| `claudeCode` | `.claude/agents`   | md+YAML           | frontmatter | `name`, `description`       | none                 | (skipped)                  |
| `codex`      | `.codex/agents`    | TOML (`.toml`)    | frontmatter | `name`, `description`       | none                 | (skipped)                  |
| `cursor`     | `.cursor/agents`   | md+YAML           | frontmatter | `name`, `description`, `readonly` | `.claude/agents`, `.codex/agents` | native `readonly: true` |
| `junie`      | `.junie/agents`    | md+YAML           | frontmatter | `name`, `description`       | none                 | (skipped)                  |
| `gemini`     | `.gemini/agents`   | md+YAML           | frontmatter | `name`, `description`       | none                 | (skipped)                  |
| `copilot`    | `.github/agents`   | md+YAML (`.agent.md`) | frontmatter | `name`, `description`   | none                 | (skipped)                  |
| `pi`         | `.pi/agents`       | md+YAML           | filename    | `description`               | none                 | (skipped)                  |

Notes, each verified against the registry:

- **Identity rule.** Frontmatter-identity harnesses keep `name` in the rendered frontmatter. Filename-identity harnesses (opencode, Pi) derive identity from the file basename and OMIT `name` from frontmatter, so `name` is not in their allowlist.
- **opencode default frontmatter.** opencode declares `mode: subagent` as `defaultFrontmatter`, emitted verbatim after the allowlisted fields. `mode` is opencode-internal, not a canonical-accepted field, so it lives on the surface, not in the manifest. No other harness declares a default.
- **`readonly` support.** Cursor is the only harness whose `allowedFields` includes `readonly` natively. opencode has no native `readonly` field but expresses the read-only-reviewer pattern via a `permission` frontmatter map (`readonlyFrontmatter: { permission: { edit: 'deny', bash: 'deny' } }`); when an agent sets `readonly: true`, the renderer emits that map instead of skipping. Every other harness omits `readonly` entirely, which drives the capability-restriction skip below.
- **Codex is TOML.** Codex emits `.codex/agents/<name>.toml`, a flat top-level TOML document (`renderers/codex-toml.ts`). The renderer emits `name`, `description`, and the canonical body mapped to `developer_instructions`. It does NOT emit `model` or `tools` (those are no longer canonical). The TOML writer is shared with the Codex MCP path and adds a round-trip self-check: it parses the emitted TOML back and asserts `developer_instructions` survived escaping intact, skipping the agent rather than writing a corrupted file.
- **Copilot suffix.** Copilot reads `.github/agents/<name>.agent.md` (note the `.agent.md` suffix).
- **Pi is extension-gated.** Pi subagents are extension-provided (`pi-subagents`), not core. Pi's surface declares an `extensionSignal` (home env var `PI_CODING_AGENT_DIR`, default home `.pi/agent`, signal path `extensions/subagent/agents`). When the signal is absent the Pi target is skipped with a reason (status `not-detected`), never an error.

For per-harness provenance (the documented directories, identity rules, and cross-read precedence with source URLs and access dates), see the research under `extraction/harness-research/` and `extraction/subagent-convention/`. That tree is frozen; this doc owns the citations going forward.

## Capability-restriction safety

A field is capability-restricting when it can narrow what a subagent may do. The portable core has exactly one: `readonly` (`CAPABILITY_RESTRICTING_FIELDS` in `agents/index.ts`). It restricts ONLY at the value `readonly: true`; `readonly: false` is the permissive default and restricts nothing (`RESTRICTING_FIELD_ACTIVE` in `renderers/markdown.ts` pairs the field with its value-test).

When a canonical agent ACTIVELY sets a restriction the target harness cannot express (e.g. `readonly: true` on a harness whose allowlist lacks `readonly` AND that has no `readonlyFrontmatter` alternative), emitting the agent anyway would grant MORE capability than declared. The renderer refuses: `renderAgent` runs a format-agnostic capability gate before either format renderer and returns a skip with a loud reason. The planner records the pair as `skipped-capability` and emits a `custom-agent-capability-dropped` warning (`runtime-artifacts.ts`). This is a NOTICE, not a silent drop and not a hard failure: that one (agent, harness) pair is dropped, the rest of the generate proceeds, and the notice is surfaced to the user (`generate-workspace.ts`).

**opencode's alternative mechanism.** opencode lacks a native `readonly` field but CAN express read-only behavior via its `permission` frontmatter map (from the opencode docs read-only-reviewer example). Its surface declares `readonlyFrontmatter: { permission: { edit: 'deny', bash: 'deny' } }`, so the capability gate passes for opencode and the renderer emits that map when `readonly: true` is set, rather than skipping the agent. The rendered frontmatter for a readonly opencode agent looks like:

```yaml
permission:
  edit: deny
  bash: deny
```

A hard ERROR is different. A `custom-agent-reader-conflict` (see below), an unknown frontmatter field, a duplicate name, or a single-definition conformance failure aborts the WHOLE generate before any write. `generateWorkspace` gathers every diagnostic so the cause is reported, then finishes nonzero with NOTHING applied: writing an agent the safety model rejected would put a more-capable-than-declared file on disk, so the safe outcome is to write nothing.

## Cross-read overlap guard

Some harnesses auto-load sibling harness directories in addition to their own. Cursor reads `.claude/agents` and `.codex/agents` alongside `.cursor/agents` (`crossReadsSurfaceIds` on the Cursor surface). The scan-graph (`scan-graph.ts`) resolves each declared surfaceId to its registered `dir`, so the cross-read fact lives on the harness that does the reading, not as a literal in the engine.

Two invariants ride on this graph:

- **Single effective definition.** Writing each enabled harness's own native dir, combined with own-dir precedence (`ownDirWins`, true for every supported harness), guarantees each harness resolves exactly one effective definition per agent: its own correctly-rendered file shadows any same-name copy in a cross-read sibling dir. `checkSingleDefinition` asserts this against what was actually written; a foreign-only definition (no own-dir copy) or a duplicate without precedence is a hard error.
- **Reader-aware capability safety.** Writing a restriction-bearing agent into dir D exposes it to EVERY enabled harness that reads D, not just D's owner. If a cross-reader of D cannot express the restriction, it would run a more-capable agent than declared, and own-dir precedence does NOT save this (the cross-reader's own copy was skipped precisely because it cannot express the restriction, so nothing shadows the sibling copy). `readerCapabilityConflicts` detects this and the planner raises `custom-agent-reader-conflict`, a hard error that aborts the generate. The fix the error suggests: disable the cross-reading target, or remove the restriction from the agent.

Separately, the **source/output overlap guard** (`overlap-guard.ts`) is a hard error before any scan or plan runs: a configured SOURCE directory must never overlap a harness OUTPUT directory (same dir, or one nested under the other), comparing both lexical and symlink-resolved paths. Sources are read-only; outputs are owned and may be rewritten or removed. An overlap would let agentplan read and write the same folder and clobber the user's source files, so `custom-agent-source-output-overlap` aborts with an empty plan and writes nothing.

## Lock ownership

Each rendered file is locked independently. The lock id is `custom-agent:<surfaceId>:<agentName>` (`ownedArtifactId` in `runtime-artifacts.ts`). One `OwnedArtifact` per rendered file means a user-edited agent file is preserved (the executor re-proves the content hash at write time) and a stale generated file is removed independently when its agent or harness no longer resolves. The native dirs (`.claude/agents`, `.cursor/agents`) are shared homes the user may keep their own agents in, so they are never claimed or pruned wholesale.

## See also

- [harnesses.md](harnesses.md): the agent registry, surface kinds, and detection
- [lifecycle.md](lifecycle.md): the full generate/materialize pipeline
- [output-families.md](output-families.md): MCP output families
- `extraction/`: frozen research and design history behind this surface
