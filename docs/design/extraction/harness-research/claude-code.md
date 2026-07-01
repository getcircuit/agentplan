# Claude Code config surfaces (harness research)

Research target: Claude Code, Anthropic's official CLI.
Every factual claim below is followed by a source URL and the access date.
Access date for all sources: 2026-06-26.

Note on docs host: as of the access date, `docs.claude.com/en/docs/claude-code/*` issues a 301 redirect to `code.claude.com/docs/en/*`. The canonical host is now `code.claude.com`. (Source: HTTP 301 observed fetching https://docs.claude.com/en/docs/claude-code/memory which redirected to https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

---

## 1. Instructions (memory) files

### Which file(s) are auto-loaded

Claude Code reads `CLAUDE.md`, not `AGENTS.md`. "Claude Code reads `CLAUDE.md`, not `AGENTS.md`. If your repository already uses `AGENTS.md` for other coding agents, create a `CLAUDE.md` that imports it." (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

So `AGENTS.md` is NOT auto-loaded ambiently. The documented bridge is an `@AGENTS.md` import inside `CLAUDE.md`, or a symlink `ln -s AGENTS.md CLAUDE.md` (symlink on Windows needs admin/Developer Mode, so the import is preferred there). (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

The auto-loaded filenames are `CLAUDE.md` and `CLAUDE.local.md`. (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

### Canonical paths and scopes (broadest to most specific load order)

| Scope                | Location                                                                                                                                              | Source                                                      |
| :------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------- |
| Managed policy       | macOS: `/Library/Application Support/ClaudeCode/CLAUDE.md`; Linux/WSL: `/etc/claude-code/CLAUDE.md`; Windows: `C:\Program Files\ClaudeCode\CLAUDE.md` | https://code.claude.com/docs/en/memory, accessed 2026-06-26 |
| User instructions    | `~/.claude/CLAUDE.md`                                                                                                                                 | https://code.claude.com/docs/en/memory, accessed 2026-06-26 |
| Project instructions | `./CLAUDE.md` or `./.claude/CLAUDE.md`                                                                                                                | https://code.claude.com/docs/en/memory, accessed 2026-06-26 |
| Local instructions   | `./CLAUDE.local.md` (gitignore it)                                                                                                                    | https://code.claude.com/docs/en/memory, accessed 2026-06-26 |

Managed policy content can alternatively be embedded directly via the `claudeMd` key inside `managed-settings.json` rather than a separate file. (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

### Ambient / recursive loading behavior

It is partially ambient. Claude Code walks UP the directory tree from the working directory and loads every `CLAUDE.md` and `CLAUDE.local.md` between the filesystem root and the working directory, concatenated (root-down ordering, so the file closest to the launch dir is read last). "Claude Code reads CLAUDE.md files by walking up the directory tree from your current working directory, checking each directory along the way for `CLAUDE.md` and `CLAUDE.local.md` files." (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

Files in SUBDIRECTORIES below the working directory are NOT loaded at launch; they load on demand when Claude reads a file in that subdirectory. "Claude also discovers `CLAUDE.md` and `CLAUDE.local.md` files in subdirectories under your current working directory. Instead of loading them at launch, they are included when Claude reads files in those subdirectories." (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

So: ancestor dirs = loaded in full at launch; descendant dirs = lazy-loaded on file access. Not "loaded from anywhere in the tree" unconditionally.

### Import / memory syntax

Imports use `@path/to/import` syntax. "CLAUDE.md files can import additional files using `@path/to/import` syntax." Relative and absolute paths allowed; relative paths resolve against the importing file, not the cwd. Recursive imports allowed up to a max depth of four hops. Imports inside Markdown code spans / fenced code blocks are skipped, so wrap a path in backticks to mention it literally. Home-dir imports such as `@~/.claude/my-project-instructions.md` are supported. (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

### Related: path-scoped rules and auto memory

`.claude/rules/*.md` (and `~/.claude/rules/` for user-level) hold modular instructions; rules without `paths` frontmatter load at launch with the same priority as `.claude/CLAUDE.md`, and rules WITH a `paths:` glob list load only when matching files are touched. (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

Auto memory (Claude writes it itself) lives at `~/.claude/projects/<project>/memory/` with a `MEMORY.md` entrypoint; first 200 lines or 25KB of `MEMORY.md` load each session. Requires Claude Code v2.1.59+. (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

---

## 2. Skills

### Directory paths and scope

| Location   | Path                                     | Applies to           | Source                                                      |
| :--------- | :--------------------------------------- | :------------------- | :---------------------------------------------------------- |
| Enterprise | managed settings dir                     | All users in org     | https://code.claude.com/docs/en/skills, accessed 2026-06-26 |
| Personal   | `~/.claude/skills/<skill-name>/SKILL.md` | All your projects    | https://code.claude.com/docs/en/skills, accessed 2026-06-26 |
| Project    | `.claude/skills/<skill-name>/SKILL.md`   | This project only    | https://code.claude.com/docs/en/skills, accessed 2026-06-26 |
| Plugin     | `<plugin>/skills/<skill-name>/SKILL.md`  | Where plugin enabled | https://code.claude.com/docs/en/skills, accessed 2026-06-26 |

Precedence when names clash: enterprise > personal > project, and any of these overrides a bundled skill of the same name. Plugin skills use a `plugin-name:skill-name` namespace and cannot conflict. (Source: https://code.claude.com/docs/en/skills, accessed 2026-06-26.)

Nested `.claude/skills/` directories below the working dir are also discovered on demand (monorepo support); a nested same-named skill is exposed under a directory-qualified name like `apps/web:deploy`. (Source: https://code.claude.com/docs/en/skills, accessed 2026-06-26.)

Note: custom commands have been merged into skills. A file at `.claude/commands/deploy.md` and a skill at `.claude/skills/deploy/SKILL.md` both create `/deploy`; existing `.claude/commands/` files keep working. (Source: https://code.claude.com/docs/en/skills, accessed 2026-06-26.)

Claude Code skills follow the Agent Skills open standard (agentskills.io), extended with invocation control, subagent execution, and dynamic context injection. (Source: https://code.claude.com/docs/en/skills, accessed 2026-06-26.)

### SKILL.md format

A skill is a directory whose required entrypoint is `SKILL.md`: YAML frontmatter between `---` markers, then markdown instructions. Optional supporting files (templates, examples, scripts, reference docs) may sit alongside. (Source: https://code.claude.com/docs/en/skills, accessed 2026-06-26.)

### Frontmatter fields (all optional; only `description` recommended)

(Source for entire list: https://code.claude.com/docs/en/skills, accessed 2026-06-26.)

- `name` - Display name in listings. Defaults to the directory name. (Does NOT set the invocation command except for a plugin-root SKILL.md.)
- `description` - What the skill does and when to use it. Combined `description` + `when_to_use` truncated at 1,536 chars in the listing.
- `when_to_use` - Extra trigger context, appended to `description`, counts toward the 1,536-char cap.
- `argument-hint` - Autocomplete hint, e.g. `[issue-number]`.
- `arguments` - Named positional args for `$name` substitution. Space-separated string or YAML list.
- `disable-model-invocation` - `true` blocks automatic loading (manual `/name` only). Default `false`.
- `user-invocable` - `false` hides from the `/` menu (Claude-only). Default `true`.
- `allowed-tools` - Tools usable without a permission prompt while active. String or YAML list.
- `disallowed-tools` - Tools removed from the pool while active. String or YAML list.
- `model` - Model while active. Same values as `/model`, or `inherit`.
- `effort` - `low`, `medium`, `high`, `xhigh`, `max` (model-dependent).
- `context` - `fork` to run in a forked subagent context.
- `agent` - Which subagent type to use when `context: fork`.
- `hooks` - Hooks scoped to the skill lifecycle.
- `paths` - Glob patterns limiting auto-activation. Comma string or YAML list.
- `shell` - `bash` (default) or `powershell` for inline `` !`command` `` blocks.

Note: the open-standard `allowed-tools` is the documented field name (hyphenated), distinct from the subagent `tools` field. (Source: https://code.claude.com/docs/en/skills, accessed 2026-06-26.)

---

## 3. MCP servers

### Config file paths and scopes

| Scope           | Loads in             | Shared with team      | Stored in                                    | Source                                                   |
| :-------------- | :------------------- | :-------------------- | :------------------------------------------- | :------------------------------------------------------- |
| Local (default) | Current project only | No                    | `~/.claude.json` (under that project's path) | https://code.claude.com/docs/en/mcp, accessed 2026-06-26 |
| Project         | Current project only | Yes (version control) | `.mcp.json` in project root                  | https://code.claude.com/docs/en/mcp, accessed 2026-06-26 |
| User            | All your projects    | No                    | `~/.claude.json`                             | https://code.claude.com/docs/en/mcp, accessed 2026-06-26 |

Local-scope servers are nested under `projects.<path>.mcpServers` inside `~/.claude.json`; user-scope servers also live in `~/.claude.json`. Project scope is a standalone `.mcp.json` at the repo root. (Source: https://code.claude.com/docs/en/mcp, accessed 2026-06-26.)

Enterprise: a managed `managed-mcp.json` deployed by admins, with `allowedMcpServers` / `deniedMcpServers` policy lists. (Source: https://code.claude.com/docs/en/managed-mcp via https://code.claude.com/docs/en/mcp, accessed 2026-06-26.)

Precedence (highest first): Local, Project, User, plugin-provided, claude.ai connectors. The whole server entry from the highest-precedence source is used; fields are NOT merged across scopes. (Source: https://code.claude.com/docs/en/mcp, accessed 2026-06-26.)

### Schema key and shape

The top-level key is `mcpServers`, a map of server-name to config. Standardized `.mcp.json` shape (Source: https://code.claude.com/docs/en/mcp, accessed 2026-06-26):

```json
{
  "mcpServers": {
    "shared-server": {
      "command": "/path/to/server",
      "args": [],
      "env": {}
    }
  }
}
```

HTTP example with a `type` and auth header (Source: https://code.claude.com/docs/en/mcp, accessed 2026-06-26):

```json
{
  "mcpServers": {
    "api-server": {
      "type": "http",
      "url": "${API_BASE_URL:-https://api.example.com}/mcp",
      "headers": { "Authorization": "Bearer ${API_KEY}" }
    }
  }
}
```

Env var expansion (`${VAR}` and `${VAR:-default}`) is supported in `command`, `args`, `env`, `url`, and `headers`. A required unset variable with no default causes a parse failure. (Source: https://code.claude.com/docs/en/mcp, accessed 2026-06-26.)

Other documented per-server fields: `timeout` (ms, per-tool-call hard limit), `alwaysLoad` (bool, exempts the server's tools from tool-search deferral; needs v2.1.121+), `headers`, `headersHelper` (command generating headers at connect time), and an `oauth` object (`clientId`, `callbackPort`, `scopes`, `authServerMetadataUrl`). (Source: https://code.claude.com/docs/en/mcp, accessed 2026-06-26.)

### Transport types

stdio, http (alias `streamable-http`), sse (deprecated), and ws (WebSocket). The `type` field selects the transport. The `claude mcp add --transport` flag accepts `http`, `sse`, `stdio` but NOT `ws` (WebSocket is JSON-only). (Source: https://code.claude.com/docs/en/mcp, accessed 2026-06-26.)

### Disabled/enabled entries expressible in-file

The `.mcp.json` entry itself does NOT carry an enabled/disabled flag. Enable/disable of project `.mcp.json` servers is expressed in settings (`settings.json`), not in `.mcp.json`:

- `enableAllProjectMcpServers` - auto-approve all servers in project `.mcp.json` files.
- `enabledMcpjsonServers` - list of specific `.mcp.json` servers to approve, e.g. `["memory", "github"]`.
- `disabledMcpjsonServers` - list of specific `.mcp.json` servers to reject, e.g. `["filesystem"]`.

(Source: https://code.claude.com/docs/en/settings, accessed 2026-06-26.)

UNCERTAIN: the exact default value of `enableAllProjectMcpServers` (a search summary reported `true`, but the project-scope section of the MCP doc says project servers prompt for approval before use, which implies the safer default is approval-required). Treat the default as unconfirmed pending a direct read of the settings reference table. (Sources: https://code.claude.com/docs/en/settings and https://code.claude.com/docs/en/mcp, accessed 2026-06-26.)

---

## 4. Custom agents / subagents (KEY)

### Directories and discovery

Subagents are Markdown files with YAML frontmatter. Storage locations and priority (Source: https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26):

| Location                                            | Scope                | Priority    | Source                                                          |
| :-------------------------------------------------- | :------------------- | :---------- | :-------------------------------------------------------------- |
| Managed settings (`.claude/agents/` in managed dir) | Org-wide             | 1 (highest) | https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26 |
| `--agents` CLI flag (JSON)                          | Current session      | 2           | https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26 |
| `.claude/agents/`                                   | Current project      | 3           | https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26 |
| `~/.claude/agents/`                                 | All your projects    | 4           | https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26 |
| Plugin `agents/` dir                                | Where plugin enabled | 5 (lowest)  | https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26 |

When multiple subagents share a `name`, the higher-priority location wins. Project subagents are discovered by walking up from the cwd, scanning every `.claude/agents/` to the repo root; as of v2.1.178, when nested dirs define the same `name`, the definition closest to the cwd wins. Both `.claude/agents/` and `~/.claude/agents/` are scanned recursively, so subfolders are allowed, but identity comes ONLY from the `name` frontmatter field, not the path (except plugin agents, where a subfolder becomes part of the scoped identifier, e.g. `my-plugin:review:security`). Subagents load at session start; editing a file on disk needs a session restart (the `/agents` UI takes effect immediately). (Source: https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26.)

### File format (quoted)

The canonical example file (Source: https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26):

```markdown
---
name: code-reviewer
description: Reviews code for quality and best practices
tools: Read, Glob, Grep
model: sonnet
---

You are a code reviewer. When invoked, analyze the code and provide
specific, actionable feedback on quality, security, and best practices.
```

The markdown body becomes the subagent's system prompt. Subagents receive only this system prompt plus basic environment details, not the full Claude Code system prompt. (Source: https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26.)

### EXACT frontmatter schema (quoted)

Only `name` and `description` are required. (Source for the entire field list: https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26.)

- `name` (Yes) - "Unique identifier using lowercase letters and hyphens. Hooks receive this value as `agent_type`. The filename does not have to match."
- `description` (Yes) - "When Claude should delegate to this subagent."
- `tools` (No) - "Tools the subagent can use. Inherits all tools if omitted. To preload Skills into context, use the `skills` field rather than listing `Skill` here." Accepts comma-separated tool names; supports `mcp__<server>` / `mcp__<server>__*` patterns and `Agent(type1, type2)` allowlist syntax.
- `disallowedTools` (No) - "Tools to deny, removed from inherited or specified list." Applied before `tools`.
- `model` (No) - "Model to use: `sonnet`, `opus`, `haiku`, `fable`, a full model ID (for example, `claude-opus-4-8`), or `inherit`. Defaults to `inherit`."
- `permissionMode` (No) - "`default`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`, or `plan`. Ignored for plugin subagents."
- `maxTurns` (No) - "Maximum number of agentic turns before the subagent stops."
- `skills` (No) - "Skills to preload into the subagent's context at startup. The full skill content is injected, not just the description."
- `mcpServers` (No) - "MCP servers available to this subagent. Each entry is either a server name referencing an already-configured server (e.g., `"slack"`) or an inline definition... Ignored for plugin subagents." Inline entries use the same `.mcp.json` schema (`stdio`, `http`, `sse`, `ws`) keyed by server name.
- `hooks` (No) - "Lifecycle hooks scoped to this subagent. Ignored for plugin subagents."
- `memory` (No) - "Persistent memory scope: `user`, `project`, or `local`. Enables cross-session learning." (`user` -> `~/.claude/agent-memory/<name>/`; `project` -> `.claude/agent-memory/<name>/`; `local` -> `.claude/agent-memory-local/<name>/`.)
- `background` (No) - "Set to `true` to always run this subagent as a background task. Default: `false`."
- `effort` (No) - "Effort level when this subagent is active... Options: `low`, `medium`, `high`, `xhigh`, `max`; available levels depend on the model."
- `isolation` (No) - "Set to `worktree` to run the subagent in a temporary git worktree... The worktree is automatically cleaned up if the subagent makes no changes."
- `color` (No) - "Display color... Accepts `red`, `blue`, `green`, `yellow`, `purple`, `orange`, `pink`, or `cyan`."
- `initialPrompt` (No) - "Auto-submitted as the first user turn when this agent runs as the main session agent (via `--agent` or the `agent` setting)... Prepended to any user-provided prompt."

(All field quotes above: https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26.)

### CLI / JSON form

The `--agents` flag accepts JSON with the same fields, using `prompt` as the system-prompt key (equivalent to the markdown body): `description`, `prompt`, `tools`, `disallowedTools`, `model`, `permissionMode`, `mcpServers`, `hooks`, `maxTurns`, `skills`, `initialPrompt`, `memory`, `effort`, `background`, `isolation`, and `color`. (Source: https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26.)

### Plugin restriction note

For security, plugin subagents do not support `hooks`, `mcpServers`, or `permissionMode` (ignored when loaded from a plugin). (Source: https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26.)

### Built-in subagents

Explore (Haiku, read-only), Plan (inherits model, read-only), general-purpose (inherits, all tools), plus statusline-setup (Sonnet) and claude-code-guide (Haiku). Explore and Plan skip CLAUDE.md and git status; every other built-in and custom subagent loads both. (Source: https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26.)

---

## 5. Detection signal (install footprint)

Home-directory paths that signal a Claude Code install (all from the docs above, accessed 2026-06-26):

- `~/.claude/` - the per-user config dir. Holds `CLAUDE.md`, `skills/`, `agents/`, `rules/`, `settings.json`, `agent-memory/`, and `projects/<project>/memory/`. (Sources: https://code.claude.com/docs/en/memory and https://code.claude.com/docs/en/skills and https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26.)
- `~/.claude.json` - the JSON store for local-scope and user-scope MCP servers. (Source: https://code.claude.com/docs/en/mcp, accessed 2026-06-26.)
- `~/.claude/settings.json` - user settings file. (Source: https://code.claude.com/docs/en/settings, accessed 2026-06-26.)

Per-project markers inside a repo: `./.mcp.json`, `./.claude/` (with `settings.json`, `settings.local.json`, `CLAUDE.md`, `agents/`, `skills/`, `rules/`, `commands/`), and `./CLAUDE.md` / `./CLAUDE.local.md`. (Sources: https://code.claude.com/docs/en/memory, https://code.claude.com/docs/en/mcp, https://code.claude.com/docs/en/skills, https://code.claude.com/docs/en/sub-agents, accessed 2026-06-26.)

Managed-policy markers (org installs): macOS `/Library/Application Support/ClaudeCode/CLAUDE.md`; Linux/WSL `/etc/claude-code/CLAUDE.md`; Windows `C:\Program Files\ClaudeCode\CLAUDE.md`. (Source: https://code.claude.com/docs/en/memory, accessed 2026-06-26.)

---

## Uncertain / flagged items

- Default value of `enableAllProjectMcpServers` not confirmed by direct read of the settings table; flagged in section 3. (Sources: https://code.claude.com/docs/en/settings, https://code.claude.com/docs/en/mcp, accessed 2026-06-26.)
- The enterprise/managed skill path is referenced as "see managed settings" rather than a single literal path in the skills doc; not quoted as an exact path here. (Source: https://code.claude.com/docs/en/skills, accessed 2026-06-26.)
