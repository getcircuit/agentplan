---
description: ADR for the custom-agents (subagent definitions) surface in agentplan. A typed canonical manifest fans out to each supported harness's native agents directory via per-harness renderers over an allowlisted field set. No verbatim frontmatter passthrough, no cross-harness directory bridging. Codex (TOML) deferred, Pi best-effort.
---

# Design 02: Custom-agents surface

> FROZEN ADR. The living reference for the shipped surface is [../custom-agents.md](../../custom-agents.md); where this ADR disagrees with it or the code, the code wins.

Status: shipped (superseded by living docs + code). Depends on the `surfaces[]` refactor in [design-01](design-01-standalone-extraction.md) and the findings in [harness-capability-matrix.md](harness-capability-matrix.md).

## Goal

Let a workspace declare custom agent / subagent definitions once and materialize the correct per-harness file for every enabled harness that supports custom agents, with the same lock-backed ownership, drift detection, and `doctor` coverage the MCP and skills surfaces already have.

## Why not mirror skills exactly

Skills bridge via a symlink to a canonical `.agents/skills` dir, and several harnesses read that dir directly. The GPT-5.5 review showed custom agents differ in three ways that make a naive symlink wrong:

1. **Identity rules differ**: opencode/Pi derive agent identity from the filename; Claude/Cursor/Junie/Gemini/Copilot use the `name` frontmatter field; Codex uses TOML `name`. A single canonical file cannot satisfy all identity rules unattended.
2. **Frontmatter fields differ and some reject values**: Cursor documents only 5 fields and no `tools`; Copilot CLI rejects array `model`. Unknown-key passthrough risks silent breakage or load failures.
3. **Cross-harness scanning causes double-load**: Cursor reads `.claude/agents` and `.codex/agents`; Junie imports `.cursor`/`.claude`/`.codex`. Symlinking the canonical source into every harness dir produces duplicate identities and import prompts.

So custom agents use a **typed manifest + per-harness renderer**, not a symlink bridge.

## Canonical source

Config declares custom-agent sources as a flat list of globs/paths, e.g. in `agentplan.jsonc`. Unlike skills, custom-agent sources are **global-only**: there is no `scoped` (per-repo namespaced) bucket, because agents are rendered as flat per-harness files with no namespace wrapper. So the value is a flat `string[]`, the same shape as `sources.instructions`, not a `{ global, scoped }` object. A glob still fans out across repos:

```jsonc
{
  "sources": {
    "customAgents": ["./.agents/agents", "*/.agents/agents"], // second entry is the Acme multi-repo fan-out
  },
}
```

Each source dir holds canonical agent files: markdown with YAML frontmatter (the lingua franca format). The canonical frontmatter is the portable core only:

```yaml
---
name: route-reviewer # required; identity; must match the filename stem
description: Reviews route changes # required; matching
readonly: false # optional; capability-restricting (Cursor)
---
<system prompt body>
```

`name`, `description`, and the body are required-renderable everywhere. `model`, `tools`, and `mcpServers` are intentionally NOT accepted: their values are harness-specific namespaced tokens that differ per harness, so raw-copying them across harnesses materializes invalid config. Re-adding any of them requires a real per-harness mapping (a `modelTier` abstraction and tool/server namespace maps), deferred as a future bead.

## Per-harness renderers (allowlist)

Each harness with a `customAgents` surface in the registry declares a renderer. The renderer takes the parsed canonical manifest and emits the harness-native artifact over an allowlisted field set. No unknown keys pass through.

| Harness       | Native dir          | File              | Format  | Allowlisted fields                        | Notes                                                                |
| ------------- | ------------------- | ----------------- | ------- | ----------------------------------------- | -------------------------------------------------------------------- |
| Claude Code   | `.claude/agents/`   | `<name>.md`       | md+yaml | name, description                         |                                                                      |
| opencode      | `.opencode/agents/` | `<name>.md`       | md+yaml | description                               | identity from filename; renderer adds `mode: subagent` default       |
| Cursor        | `.cursor/agents/`   | `<name>.md`       | md+yaml | name, description, readonly               | `readonly` is the one portable capability restriction                |
| Junie         | `.junie/agents/`    | `<name>.md`       | md+yaml | name, description                         |                                                                      |
| Gemini        | `.gemini/agents/`   | `<name>.md`       | md+yaml | name, description                         |                                                                      |
| Copilot (CLI) | `.github/agents/`   | `<name>.agent.md` | md+yaml | name, description                         | `.agent.md` suffix                                                   |
| Pi            | `.pi/agents/`       | `<name>.md`       | md+yaml | name, description                         | best-effort, gated on pi-subagents detection; identity from filename |
| Codex         | `.codex/agents/`    | `<name>.toml`     | TOML    | name, description, developer_instructions | body maps to `developer_instructions`                                |

`model`, `tools`, and `mcpServers` are not in any harness's allowlist. They were removed from the canonical frontmatter (they carry harness-specific namespaced tokens; verbatim copy across harnesses materializes invalid config). Cursor is the only harness that adds `readonly` to its allowlist, because it is a plain bool restriction the renderer can express directly. All other harnesses emit only `name`/`description` (plus the system prompt body).

Renderer responsibilities:

- Emit only allowlisted fields; drop or warn on unmappable canonical fields.
- Map the canonical `model` token (`sonnet`/`opus`/etc.) to the harness's accepted form, single string where required.
- Apply the harness filename rule (`<name>.md` vs `<name>.agent.md`, identity-from-filename for opencode/Pi).
- Body (system prompt) passes through unchanged.

## Ownership, materialization, projection

Reuse the surface-neutral artifact engine exactly as MCP does:

- Each rendered file is an owned artifact with a SHA-256 content hash recorded in `agentplan.lock.json` (`targetId`, `artifactPath`, `contentHash`).
- On re-generate: hash match -> owned, may update/remove; mismatch -> drifted, preserved with a warning; no lock entry -> user-owned, preserved.
- Re-check hash immediately before write/remove (close the plan-write race), same as `materializeMcpArtifacts`.
- `list` and `doctor` re-run planning and project state via state-projection functions; nothing persisted beyond the ledger.
- Secret-safety invariant extends to custom agents: no field values leak into lock/list/doctor/warnings (agents carry no secrets today, but the invariant test should cover the surface).

## Gating (which targets materialize)

A `customAgents` surface materializes only when: (a) the root `targets.<agentId>` gate resolves to enabled (explicit `"enabled"` wins; explicit `"disabled"` loses; otherwise detection via `globalConfigPaths` decides), AND (b) at least one canonical agent resolved from the configured sources. Pi additionally requires the `pi-subagents` extension signal to be present on the host; if absent, the surface is skipped with a `not-detected` status rather than an error. A surface skipped for any reason records the skip status in the projection but does not fail generation.

## Guards

- **Reserved-file guard**: a canonical agent file must not be named to collide with an ambient instruction basename (AGENTS.md/CLAUDE.md/GEMINI.md) and must not be placed where a harness would force-load it as instructions. Extend the existing reserved-file derivation.
- **No cross-harness bridging**: write only each enabled harness's own native dir. Never write into a dir another enabled harness scans. If two enabled harnesses would both read a shared dir, the renderer still writes each harness's native dir; it does not rely on cross-reading.
- **Name uniqueness**: duplicate canonical `name` across source files is a validation error (identity collision).

## Module shape (mirrors `src/skills/`)

```
src/custom-agents/
  index.ts                 # surface registration glue
  sources.ts               # resolve canonical agent files from config sources (globs/paths)
  parse.ts                 # parse + validate canonical frontmatter (typed, no blind cast)
  renderers/
    markdown.ts            # shared md+yaml renderer with per-harness field allowlist + filename rule
    (codex-toml.ts)        # deferred
  runtime-artifacts.ts     # plan owned artifacts feeding artifacts/materialize.ts
  doctor-custom-agents.ts  # doctor checks for the surface
  *.test.ts                # colocated tests incl. golden per-harness output
```

## v1 scope vs deferred

- **v1**: markdown harnesses (Claude, opencode, Cursor, Junie, Gemini, Copilot-CLI, Pi best-effort); typed manifest; allowlisted renderers; lock ownership; list/doctor/UI projection; golden conformance tests.
- **Deferred**: Codex TOML renderer (its own bead); field-translation beyond the allowlist; VS Code/cloud Copilot agent targets; importing existing harness agent dirs into the canonical source (an `agentplan adopt` flow).

## Corrections from GPT-5.5 design review (override above where conflicting)

1. **opencode dir is plural `.opencode/agents/`.** Official docs use plural; singular `agent/` is a CLI discrepancy/legacy path that the loader may ignore. Write plural in v1; detect/adopt/warn about singular if present, but do not write both by default. (Update the renderer table: opencode native dir = `.opencode/agents/`.)

2. **Double-load prevention needs a scan-graph, not just "native dirs only".** "Write only native dirs" is insufficient: Cursor natively reads `.cursor/agents` AND `.claude/agents` AND `.codex/agents`; Junie imports `.cursor`/`.claude`/`.codex`. If Claude and Cursor are both enabled and we write both `.claude/agents/foo.md` and `.cursor/agents/foo.md`, Cursor sees foo twice. Required rule: model each harness's set of scanned dirs and precedence, then guarantee each enabled harness sees EXACTLY ONE generated definition per canonical agent. Concretely: when harness B natively reads harness A's dir and both are enabled, do not also write B's own dir for the same agent (let B read A's), or pick one owner per (agent, reading-harness) pair. If a configuration cannot guarantee single-definition-per-harness, suppress the redundant target or emit an error requiring an explicit target choice. This scan-graph planner is the first thing to build in the custom-agents bead.

3. **Per-file lock ownership, not per-dir.** Custom agents are many files per target dir (unlike MCP's one file per target). One `OwnedArtifact` per rendered file, id like `custom-agent:${surfaceId}:${agentName}`. A user-edited agent file is preserved independently; a stale generated file is removed independently; never claim or wipe the whole native dir. The executor (artifacts/materialize.ts) is reusable as-is; the planner and ledger granularity change.

4. **Never silently drop a capability-restricting field.** If the canonical manifest sets a field that RESTRICTS capability (`tools`, `readonly`, permission constraints) and a target cannot express it, do NOT drop it and emit a more capable agent. Fail that target (or skip it with a loud reason) unless the field is explicitly marked advisory/target-specific. Correction to the allowlist table: Cursor DOES support `readonly` (add it to Cursor's allowlist); the earlier omission would have silently dropped a restriction.

5. **Restated allowlist note.** The allowlist is the set of fields a renderer EMITS, but the safety rule in (4) governs fields it cannot emit: emit allowlisted fields, and for any non-emittable field that restricts capability, fail/skip rather than weaken. Non-restrictive unmappable fields may be dropped with a warning.

## Test plan (feeds bead .8)

- Per-harness golden: a fixture canonical agent renders to the exact expected path + content for each harness.
- Identity-from-filename (opencode/Pi) vs identity-from-frontmatter (others) both correct.
- Copilot `.agent.md` suffix + single-string model enforced; array model rejected.
- Ownership: edit a generated file -> preserved with drift warning; delete a source -> owned file removed.
- Gating: no source -> no target; harness not detected -> skip; Pi without extension -> skip with reason.
- Secret-safety invariant covers the surface.
- Duplicate `name` -> validation error.
