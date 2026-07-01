# OpenAI Codex CLI - Config Surface Research

Harness: OpenAI Codex CLI (`openai/codex`).
Research date / access date for every source below: 2026-06-26.
Method: official OpenAI Codex docs at developers.openai.com plus the openai/codex GitHub repo. Every claim carries a source URL. Items that could not be confirmed against an official page are labeled UNCERTAIN.

## 1. Instructions (auto-loaded files)

Codex auto-loads markdown instruction files named `AGENTS.md` (with a higher-priority `AGENTS.override.md` variant). Source: https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)

Discovery and precedence order, lowest to highest priority (later wins because it appears later in the combined prompt):

1. Global scope, in `$CODEX_HOME` (default `~/.codex/`): `AGENTS.override.md` if present, else `AGENTS.md`. Source: https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)
2. Project scope: Codex walks from the Git project root down to the current working directory. In each directory it checks `AGENTS.override.md`, then `AGENTS.md`, then any names listed in `project_doc_fallback_filenames`. At most one file is taken per directory. Source: https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)

Merge / layering behavior: files combine from root toward the working directory, separated by blank lines. Files closer to the current directory override earlier guidance because they appear later in the combined prompt. Source: https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)

Configurable fallback filenames: set in `~/.codex/config.toml` via `project_doc_fallback_filenames`, for example:

```toml
project_doc_fallback_filenames = ["TEAM_GUIDE.md", ".agents.md"]
```

Per-directory check sequence is then `AGENTS.override.md` -> `AGENTS.md` -> the configured fallback names. Source: https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)

Size limit: combined instructions stop accumulating once they reach `project_doc_max_bytes` (default 32 KiB). Empty files are skipped. Source: https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)

Detection signal for "Codex uses AGENTS.md": presence of `~/.codex/AGENTS.md` or `~/.codex/AGENTS.override.md`, plus repo-local `AGENTS.md` files. The global location is the strongest harness-specific signal because `AGENTS.md` in a repo is a cross-harness convention, not Codex-exclusive. Source: https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)

## 2. Skills

Codex DOES support a skills concept. A skill is a directory containing a `SKILL.md` file plus optional scripts and reference files. Source: https://developers.openai.com/codex/skills (accessed 2026-06-26)

Location: skills live in `$CODEX_HOME/skills` (default `~/.codex/skills`). Each subfolder needs a `SKILL.md` with `name` and `description` frontmatter. Source: https://developers.openai.com/codex/skills (accessed 2026-06-26)

Behavior: progressive disclosure. Codex starts with each skill's name, description, and file path, and loads the full `SKILL.md` only when it decides to use the skill. Source: https://developers.openai.com/codex/skills (accessed 2026-06-26)

Invocation: in the CLI / IDE run `/skills` or type `$` to mention a skill; Codex can also auto-select a skill when a task matches the skill description. Source: https://developers.openai.com/codex/skills (accessed 2026-06-26)

Disable without deleting: use `[[skills.config]]` array-of-tables entries in `~/.codex/config.toml`:

```toml
[[skills.config]]
path = "/path/to/skill/SKILL.md"
enabled = false
```

Source: https://developers.openai.com/codex/skills (accessed 2026-06-26) and https://developers.openai.com/codex/config-reference (accessed 2026-06-26)

Optional skill metadata: an `agents/openai.yaml` file inside a skill can set UI metadata for the Codex app, invocation policy, and declared tool dependencies. Source: https://developers.openai.com/codex/skills (accessed 2026-06-26)

## 3. MCP servers

Config file: MCP servers are configured in Codex's TOML config, at `~/.codex/config.toml` globally, or `.codex/config.toml` for project-scoped settings in trusted projects only. Source: https://developers.openai.com/codex/mcp (accessed 2026-06-26)

Table structure: each server is a `[mcp_servers.<server-name>]` table. Source: https://developers.openai.com/codex/mcp (accessed 2026-06-26)

STDIO server shape:

```toml
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env_vars = ["LOCAL_TOKEN"]

[mcp_servers.context7.env]
MY_ENV_VAR = "MY_ENV_VALUE"
```

- Required: `command`.
- Optional: `args`, `env`, `env_vars`, `cwd`, `experimental_environment`.

Source: https://developers.openai.com/codex/mcp (accessed 2026-06-26)

Streamable HTTP (URL) server shape:

```toml
[mcp_servers.figma]
url = "https://mcp.figma.com/mcp"
bearer_token_env_var = "FIGMA_OAUTH_TOKEN"
http_headers = { "X-Figma-Region" = "us-east-1" }
```

- Required: `url`.
- Optional: `bearer_token_env_var`, `http_headers`, `env_http_headers`.

Source: https://developers.openai.com/codex/mcp (accessed 2026-06-26)

Enabled / disabled expressibility: yes.

- Per-server: `enabled = true` / `enabled = false`. Source: https://developers.openai.com/codex/mcp (accessed 2026-06-26)
- Per-tool: `enabled_tools` (allowlist) and `disabled_tools` (denylist); denylists apply after allowlists. Source: https://developers.openai.com/codex/mcp (accessed 2026-06-26)
- Approval mode per server: `default_tools_approval_mode = "auto" | "prompt" | "approve"`. Source: https://developers.openai.com/codex/mcp (accessed 2026-06-26)

CLI management: `codex mcp add ...` and related `codex mcp` subcommands edit the server entries stored in `~/.codex/config.toml`, e.g. `codex mcp add context7 -- npx -y @upstash/context7-mcp`. Source: https://developers.openai.com/codex/mcp (accessed 2026-06-26)

UNCERTAIN: the exact precedence of `enabled = false` versus an allowlist mechanism (whether a project allowlist of server name plus identity can override a per-server `enabled` flag) was described in search summaries but not pinned to a single quoted doc passage; treat the per-server `enabled` flag as the authoritative on/off control. Source: https://developers.openai.com/codex/config-reference (accessed 2026-06-26)

## 4. Custom agents / subagents (KEY)

Codex CLI DOES support user-defined custom agents (subagents) as files. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Locations:

- Personal agents: `~/.codex/agents/`
- Project-scoped agents: `.codex/agents/`

Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Format: TOML, one agent per standalone file. Codex identifies the agent by its `name` field; matching the filename to the agent name is a convention but the `name` field is the source of truth. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Required fields:

- `name` - identifier Codex uses when spawning the agent.
- `description` - guidance for when to deploy this agent.
- `developer_instructions` - core behavioral instructions.

Optional fields:

- `nickname_candidates` - display-name pool for spawned instances.
- `model` - model selection.
- `model_reasoning_effort` - reasoning intensity.
- `sandbox_mode` - execution restriction (e.g. `read-only`).
- `mcp_servers` - tool/server integrations.
- `skills.config` - skill enablement for the agent.

Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Example agent file (quoted shape):

```toml
name = "reviewer"
description = "PR reviewer focused on correctness and security"
developer_instructions = "Review code like an owner..."
model = "gpt-5.4"
sandbox_mode = "read-only"
nickname_candidates = ["Atlas", "Delta"]
```

Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Invocation: developers request a subagent explicitly in a prompt by its name; Codex handles spawning, routing, and result consolidation, and supports parallel orchestration (e.g. "spawn one agent per point"). Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)

Known limitation (from the repo, not the docs): custom agents in `.codex/agents/*.toml` are not invokable by name from tool-backed / API Codex sessions; the `spawn_agent` tool surface does not auto-load repo-local custom agents. Named invocation works through the app / CLI / TUI. The docs do not currently scope this. Source: https://github.com/openai/codex/issues/15250 (accessed 2026-06-26)

### Profiles (config.toml layering, distinct from agents)

Codex also has a "profiles" feature, but it is NOT a custom-agent mechanism; it is named config overlays.

- Current shape: separate files named `$CODEX_HOME/profile-name.config.toml` (e.g. `~/.codex/staging.config.toml`), holding top-level config keys directly (not nested under a table). Source: https://developers.openai.com/codex/config-advanced (accessed 2026-06-26)
- Selection: `--profile profile-name`. Codex loads the base `~/.codex/config.toml`, then overlays the profile file. Profile settings beat base user config but are subordinate to project config and CLI flags. Source: https://developers.openai.com/codex/config-advanced (accessed 2026-06-26)
- Profile names allow letters, numbers, hyphens, underscores. Source: https://developers.openai.com/codex/config-advanced (accessed 2026-06-26)
- Legacy note: older `[profiles.<name>]` tables inside `config.toml` are deprecated in favor of separate `profile-name.config.toml` files. Source: https://developers.openai.com/codex/config-advanced (accessed 2026-06-26)

The config reference still lists `profiles` and `agents` as top-level config tables. Source: https://developers.openai.com/codex/config-reference (accessed 2026-06-26)

## 5. Detection signal (home-dir paths)

Default home: `$CODEX_HOME`, defaulting to `~/.codex`. Source: https://developers.openai.com/codex/config-basic (accessed 2026-06-26)

Codex-specific filesystem markers, strongest to weakest:

- `~/.codex/config.toml` - user-level Codex config (strong, Codex-exclusive). Source: https://developers.openai.com/codex/config-basic (accessed 2026-06-26)
- `~/.codex/agents/` (personal custom agents) and `.codex/agents/` (project) - custom-agent TOML files. Source: https://developers.openai.com/codex/subagents (accessed 2026-06-26)
- `~/.codex/skills/` with `SKILL.md` subfolders. Source: https://developers.openai.com/codex/skills (accessed 2026-06-26)
- `~/.codex/profile-name.config.toml` - profile overlays. Source: https://developers.openai.com/codex/config-advanced (accessed 2026-06-26)
- `~/.codex/AGENTS.md` / `~/.codex/AGENTS.override.md` - global instructions. Source: https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)
- Project-scoped `.codex/config.toml` (loaded only when the project is trusted; closest-to-cwd file wins). Source: https://developers.openai.com/codex/config-advanced (accessed 2026-06-26)

Note: repo-level `AGENTS.md` alone is a cross-harness convention and is NOT a reliable Codex-only signal; rely on `~/.codex/` paths and `.codex/` directories to detect Codex specifically. Source: https://developers.openai.com/codex/guides/agents-md (accessed 2026-06-26)

## Source index (all accessed 2026-06-26)

- https://developers.openai.com/codex/guides/agents-md
- https://developers.openai.com/codex/skills
- https://developers.openai.com/codex/mcp
- https://developers.openai.com/codex/subagents
- https://developers.openai.com/codex/config-basic
- https://developers.openai.com/codex/config-advanced
- https://developers.openai.com/codex/config-reference
- https://github.com/openai/codex/issues/15250
