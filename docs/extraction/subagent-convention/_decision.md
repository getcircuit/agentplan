---
description: Decision record for the custom-agents canonical source location and rendering model in agentplan, grounded in the subagent-convention research and a GPT-5.5 ideation pass. Conclusion: keep a tool-owned source and render per target; this is the idiomatic pattern, not a deviation from standards.
---

# Decision: custom-agents source location and model

Date 2026-06-26. Inputs: ideation (step-back + acme-ideation rotation + GPT-5.5), and the per-harness research in this directory (`_standard.md`, `claude-code.md`, `opencode.md`, `codex.md`, `cursor.md`, `junie.md`, `copilot-gemini-pi.md`).

## Question

Should the canonical custom-agent source live under the universal `.agents/` root (e.g. `.agents/agents/`, symmetric with `.agents/skills/`) to be idiomatic, instead of the tool-owned `.agentplan/agents/`?

## Findings (decisive)

1. **There is no shared subagent standard.** `AGENTS.md` (instructions) and Agent Skills (`.agents/skills/SKILL.md`) are real cross-tool standards, and both explicitly exclude subagents. No neutral body publishes a subagent file spec.
2. **`.agents/agents/` is not a convention. It is unused.** No tool documents or reads it. Inventing it would be inventing, not following.
3. **Bare `.agents/` is Junie's.** Junie reads project `.agents/*.md` (top level) as its own native subagent dir (JUNIE-2381 chose flat `.agents/` over `.agents/agents/`). So `.agents/` is no longer a neutral root for agents; it is partly Junie-owned. Junie's glob is `*.md` (top-level), so `.agents/agents/foo.md` is very likely NOT read by Junie, but Junie is closed-source so this is "very likely safe", not guaranteed.
4. **Formats diverge, so a single shared source file cannot be read natively by all.** Codex is TOML (`developer_instructions`); Copilot needs `.agent.md`; opencode keys identity off the filename and uses `permission` (its `tools` field is deprecated); Cursor has no `tools` field. Skills converged on one format; subagents did not.
5. **The idiomatic pattern for a multi-harness subagent generator already exists: tool-owned source plus generate-per-target.** The existing market tool (Ruler) uses `.ruler/agents/` and renders per target, including MD-to-TOML for Codex. `.agentplan/agents/` mirrors `.ruler/agents/`.
6. **The raw canonical file is executable agent behavior, not metadata.** If a harness ingested the raw superset source it would bypass per-harness format translation and capability-safety. Accidental ingestion is a capability bug. So the source MUST sit outside every harness scan root. `.agentplan/` is read by no harness; `.agents/` is read by Junie; `.claude/agents` is scanned recursively by Claude.

## Decision (final implementation state)

The canonical source is **`.agentplan/agents/`**, an implicit always-on built-in source that agentplan reads regardless of config (`IMPLICIT_CUSTOM_AGENT_SOURCE` in `src/custom-agents/sources.ts`). It is additive with user-configured `sources.customAgents`, which is **global-only** (globs allowed; no `scoped`/namespaced bucket, since agents render as flat per-harness files).

This differs from an earlier design-review draft that chose `.agents/agents/` (mirroring skills under the workspace source root). That revision was not carried into implementation. The final reasons for preferring `.agentplan/agents/`:

1. **Tool-owned, safe via the overlap guard.** `.agentplan/` is not scanned by any harness for agents or instructions, so the overlap guard (which rejects any source that collides with a materialized dir) is easy to satisfy. No harness accidentally ingests the raw canonical file.
2. **Source vs materialized is clear by convention.** `.agentplan/` is already the tool's state dir (lock, the UI assets). Keeping the implicit source there makes the dir layout consistent: tool-owned inputs and outputs in one place, user-defined sources in `agentplan.jsonc` `sources.customAgents`.
3. **`.agents/agents/` avoids Junie ambiguity.** Junie's subagent glob is top-level `.agents/*.md`; `.agents/agents/foo.md` (a subdirectory) is very likely not picked up. But "very likely" is not a guarantee (Junie is closed-source), so the tool-owned path avoids the question.

The `.agents/agents/` location remains safe to use as a user-configured source and is a reasonable choice for users who want symmetry with `.agents/skills/`. The decision between the two is user-configurable via `sources.customAgents`; the built-in implicit source stays at `.agentplan/agents/`.

Rationale, in one line: `.agentplan/agents/` is the implicit global source (tool-owned, safe from accidental harness ingestion), rendered per target into each harness's native dir. User-defined sources add to it via `sources.customAgents`, a flat `string[]` that mirrors `sources.instructions` (custom agents have no `scoped` bucket, so no `{ global, scoped }` wrapper).

Residual caveat: if a real shared subagent standard ever emerges, switch the implicit default and ship a one-shot `agentplan migrate` rather than a permanent compatibility branch.

## Corrected harness facts (update the matrix / renderers)

- **opencode**: `tools` is DEPRECATED; the current restriction mechanism is the `permission` map (`ask|allow|deny`, with per-tool pattern objects). Canonical dir is plural `.opencode/agents/`; identity is the filename. IMPROVEMENT: today agentplan capability-skips opencode for a `tools` agent (safe but conservative); it could instead translate the canonical `tools` allowlist into an opencode `permission` map. Tracked as a follow-up.
- **Claude**: scans `.claude/agents/` RECURSIVELY (subfolders allowed); identity from frontmatter `name`; duplicate `name` in one scope is silently deduped. Confirms the source must not live under any `.claude/agents` tree.
- **Cursor**: loads `.claude/agents` and `.codex/agents` (precedence `.cursor` > `.claude` > `.codex`) but reads them as markdown+YAML; it does NOT parse Codex TOML. So treating Cursor as a reader of `.codex/agents` is over-conservative for TOML files (safe, but a Codex-only agent never actually exposes to Cursor via TOML). No `tools` field; restriction is `readonly: true`.
- **Codex**: TOML, flat top-level keys, `developer_instructions`; restricting fields are `sandbox_mode`, `mcp_servers`, `skills.config`. No other tool parses Codex TOML.
- **Copilot**: `.github/agents/*.agent.md`; identity is the FILENAME (frontmatter `name` is a display override); `model` may be a single string OR an array of fallbacks in VS Code, but the CLI rejects arrays, so a single string is the portable choice.
- **Gemini**: `.gemini/agents/*.md`; identity from frontmatter `name`; `tools` array.
- **Pi**: multiple divergent `pi-subagents` forks with different conventions (`.pi/agents/` flat vs `.agents/**` recursive in another fork). Pin a fork or keep Pi best-effort and gated on the specific extension signal. Current gated best-effort approach is appropriate.

## Lingua franca

For the canonical superset FORMAT (not location), Claude Code's markdown+YAML is the de-facto reference. The portable canonical frontmatter is `name`, `description`, and `readonly` only. `model`, `tools`, and `mcpServers` are intentionally NOT accepted: their values are harness-specific namespaced tokens (model ids, tool names, MCP server ids that differ per harness), so accepting them and raw-copying them across harnesses would materialize invalid config. Re-adding any of them requires a real per-harness mapping (a `modelTier` abstraction and tool/server namespace maps), deferred as a future bead. The source file must set `name` explicitly (the value must also match the filename stem, since filename-based harnesses derive identity from the file basename).
