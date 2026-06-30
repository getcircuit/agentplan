# Codex CLI - Subagent Convention

Harness: OpenAI Codex CLI (`openai/codex`).
Scope: custom agents / subagents only. Broader Codex config surface (instructions, skills, MCP, profiles) lives in `../harness-research/codex.md`.
Research / access date for every source below: 2026-06-26.
Method: official OpenAI Codex docs at developers.openai.com plus the openai/codex GitHub repo. Every claim carries a source URL. Claims not confirmable against an official page are labeled UNCERTAIN.

## 1. Confirmed: custom agents exist, as files

Codex CLI DOES support user-defined custom agents (subagents) defined as files on disk. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Exact locations:

- Personal / global agents: `~/.codex/agents/` (under `$CODEX_HOME`, default `~/.codex`).
- Project-scoped agents: `.codex/agents/`.

Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Format: TOML, one agent per standalone file. Codex identifies the agent by its `name` field; matching the filename to the agent name is a convention only, the `name` field is the source of truth. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Built-in agents that ship with Codex (not user files, listed for disambiguation): `default` (general-purpose fallback), `worker` (execution-focused for implementation and fixes), `explorer` (read-heavy codebase exploration). Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

## 2. TOML structure: flat top-level keys

The agent file is flat top-level TOML keys, NOT nested tables. The body / system prompt is the value of the top-level `developer_instructions` string key (commonly a `"""..."""` multi-line block). There is no `[agent]` wrapper table around the core fields. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

`developer_instructions` is the field that maps to the agent's system-prompt / behavioral instructions. Confirmed against both the official subagents page and the field listing. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Quoted example shape (official subagents page):

```toml
name = "pr_explorer"
description = "Read-only codebase explorer for gathering evidence"
model = "gpt-5.3-codex-spark"
model_reasoning_effort = "medium"
sandbox_mode = "read-only"
developer_instructions = """
Stay in exploration mode. Trace the real execution path,
cite files and symbols, and avoid proposing fixes unless
the parent agent asks for them.
"""
```

Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

The one non-flat sub-structure is `skills.config`, expressed as an array-of-tables `[[skills.config]]`, same shape as in the main `config.toml`:

```toml
[[skills.config]]
path = "/path/to/skill/SKILL.md"
enabled = false
```

Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26) and https://developers.openai.com/codex/config-reference (accessed 2026-06-26)

## 3. Keys: required, optional, and which RESTRICT

Required (must be present in every custom-agent file):

- `name` (string) - identifier Codex uses when spawning the agent. Source of truth for the agent identity.
- `description` (string) - role guidance shown to Codex when it chooses/spawns this agent type.
- `developer_instructions` (string) - core behavioral instructions; the agent's system prompt.

Optional (inherited from the parent session when omitted):

- `nickname_candidates` (array<string>) - display-name pool for spawned instances; cosmetic only.
- `model` (string) - model selection (e.g. `gpt-5.3-codex-spark`).
- `model_reasoning_effort` (`minimal | low | medium | high | xhigh`) - reasoning intensity.
- `sandbox_mode` (`read-only | workspace-write | danger-full-access`) - filesystem/network sandbox policy.
- `mcp_servers` - MCP server / tool integrations available to the agent.
- `skills.config` - per-skill enablement overrides for the agent (array-of-tables, each with `path` + `enabled`).

Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

"Optional fields such as `nickname_candidates`, `model`, `model_reasoning_effort`, `sandbox_mode`, `mcp_servers`, and `skills.config` inherit from the parent session when you omit them." (paraphrased from the subagents page). Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Which keys RESTRICT capability (the agent gets less than the parent unless these are set):

- `sandbox_mode` - the primary capability restrictor. Setting `read-only` denies file writes and network, regardless of the parent's broader sandbox. This is the field to set for a safe read-only reviewer/explorer.
- `mcp_servers` - scopes which MCP servers/tools the agent can reach; narrowing this restricts available tools.
- `skills.config` - with `enabled = false` entries, disables specific skills for the agent.
- `model` / `model_reasoning_effort` - constrain (or upgrade) the model and reasoning budget, but these are capability tuning, not security restriction.

Caveat on restriction: the config reference notes Codex "reapplies the parent turn's live runtime overrides when it spawns a child," including interactively chosen sandbox/approval settings. So a custom agent's declared `sandbox_mode` interacts with live session overrides; treat the per-agent `sandbox_mode` as the agent's declared floor, not an absolute guarantee against a more permissive live session. UNCERTAIN: the exact precedence of agent-declared `sandbox_mode` vs a live, more-permissive parent override is not pinned to a single quoted passage. Source: https://developers.openai.com/codex/config-reference (accessed 2026-06-26)

## 4. Two ways to define an agent (files vs config.toml table)

Codex exposes agents through two surfaces; do not confuse them:

1. Standalone files in `~/.codex/agents/` or `.codex/agents/` - the primary, documented custom-agent mechanism (sections 1-3 above). One full agent definition per file. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)
2. The `[agents]` table in `config.toml` - orchestration knobs plus per-role config pointers. The config reference documents:
   - `agents.<name>.config_file` (path) - load a TOML config layer for that role.
   - `agents.<name>.description` (string) - role guidance.
   - `agents.<name>.nickname_candidates` (array<string>).
   - `agents.max_threads` (number, default 6), `agents.max_depth` (number, root = depth 0, default 1), `agents.job_max_runtime_seconds` (number, default 1800).
     Source: https://developers.openai.com/codex/config-reference (accessed 2026-06-26)

For Agentplan extraction purposes, the standalone `.codex/agents/*.toml` files are the convention to target. The `[agents]` config table is orchestration/limits plus an optional `config_file` pointer, not the natural home for portable per-agent definitions.

## 5. Profiles vs agents (do not conflate)

"Profiles" are a separate, unrelated feature - named config overlays, NOT a custom-agent mechanism.

- Profiles are separate files named `$CODEX_HOME/profile-name.config.toml` (e.g. `~/.codex/staging.config.toml`) holding top-level config keys, selected via `--profile profile-name`. Older `[profiles.<name>]` tables inside `config.toml` are deprecated in favor of the separate files. Source: https://developers.openai.com/codex/config-advanced (accessed 2026-06-26)
- Agents are spawnable collaborators with their own `developer_instructions`, model, sandbox, etc., defined in `.codex/agents/`. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Summary: profile = static config overlay for a session; agent = a role you spawn within a session. The config reference still lists both `profiles` and `agents` as top-level config tables. Source: https://developers.openai.com/codex/config-reference (accessed 2026-06-26)

## 6. Cross-tool reads (the important part)

### Does Codex read a shared/foreign agents dir (e.g. `.claude/agents`)?

No evidence found. Official Codex docs reference only `~/.codex/agents/` and `.codex/agents/` for custom agents. There is no documented Codex path that reads `.claude/agents/` or any other tool's agent directory. The genuine cross-tool standard Codex shares is `AGENTS.md` (instructions), not agent definitions. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26), https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)

### Does anything else read `.codex/agents/` AND parse the TOML?

This is the subtle one. Cursor's docs LIST `.codex/agents/` as a subagent discovery location, but Cursor does NOT use Codex's TOML format.

- Cursor subagent discovery locations include project `.cursor/agents/`, `.claude/agents/`, `.codex/agents/`, and the home-dir equivalents `~/.cursor/agents/`, `~/.claude/agents/`, `~/.codex/agents/`. Source: https://cursor.com/docs/subagents (accessed 2026-06-26), mirrored in `../harness-research/cursor.md` lines 122-124.
- Cursor's own subagent file format is Markdown with YAML frontmatter: "Each subagent is a markdown file with YAML frontmatter." Source: https://cursor.com/docs/subagents (accessed 2026-06-26)
- Precedence: "When multiple locations contain subagents with the same name, `.cursor/` takes precedence over `.claude/` or `.codex/`." Source: https://cursor.com/docs/subagents (accessed 2026-06-26)

Conclusion: Cursor treats `.codex/agents/` as just another directory to scan for ITS OWN Markdown+YAML subagent files. The Cursor docs nowhere claim to parse Codex's TOML agent schema (`developer_instructions`, etc.). So Cursor effectively co-locates in the `.codex/agents/` path but does not parse Codex's native TOML agents. A TOML file Codex understands would not be a valid Cursor subagent, and vice versa.

UNCERTAIN: Cursor's docs do not explicitly state what happens to a `.toml` file dropped in `.codex/agents/` (silently ignored vs error). The strong reading, from the format spec being Markdown+YAML only, is that Cursor ignores non-Markdown files there. Not confirmed by an explicit doc passage. Source: https://cursor.com/docs/subagents (accessed 2026-06-26)

Net: no tool other than Codex is confirmed to parse Codex's TOML agent format. AGENTS.md (Markdown instructions, not agent definitions) remains the real cross-tool standard.

## 7. Known runtime limitation (repo, not docs)

Custom agents in `.codex/agents/*.toml` are not currently invokable by name from tool-backed / API Codex sessions; the exposed `spawn_agent` tool surface only accepts a generic `agent_type` plus explicit prompt/model overrides and does not auto-load repo-local custom agents. Named invocation works through the app / CLI / TUI. The docs do not currently scope this gap. Source: https://github.com/openai/codex/issues/15250 (accessed 2026-06-26); related: https://github.com/openai/codex/issues/26408, https://github.com/openai/codex/issues/18823 (accessed 2026-06-26)

## Source index (all accessed 2026-06-26)

- https://developers.openai.com/codex/subagents
- https://developers.openai.com/codex/config-reference
- https://developers.openai.com/codex/config-advanced
- https://developers.openai.com/codex/skills
- https://developers.openai.com/codex/guides/agents-md
- https://cursor.com/docs/subagents
- https://github.com/openai/codex/issues/15250
- https://github.com/openai/codex/issues/26408
- https://github.com/openai/codex/issues/18823
