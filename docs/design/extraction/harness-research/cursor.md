# Cursor config surfaces research

Harness: Cursor (the AI code editor) and its agent/CLI.
Research date: 2026-06-26. Every claim below is followed by its source URL and that access date.
Note: as of this research, the canonical docs host is `cursor.com/docs`. The older `docs.cursor.com/...` URLs issue 308 permanent redirects to `cursor.com/docs`. (Observed: WebFetch on `https://docs.cursor.com/context/rules` returned a 308 redirect to `https://cursor.com/docs`, 2026-06-26.)

## 1. Instructions (rules)

### AGENTS.md

- Cursor reads `AGENTS.md`. Docs describe it as "Agent instructions in markdown format. Simple alternative to `.cursor/rules`." Source: https://cursor.com/docs/context/rules (accessed 2026-06-26).
- Placement: project root and any subdirectory. "Cursor supports AGENTS.md in the project root and subdirectories" and "You can place `AGENTS.md` files in any subdirectory of your project." Source: https://cursor.com/docs/context/rules (accessed 2026-06-26).
- Precedence: "Instructions from nested `AGENTS.md` files are combined with parent directories, with more specific instructions taking precedence." Source: https://cursor.com/docs/context/rules (accessed 2026-06-26).

### Project rules: `.cursor/rules/*.mdc`

- Project rules live in `.cursor/rules` as `.mdc` files and are version-controlled. Source: https://cursor.com/docs/context/rules (accessed 2026-06-26).
- The `.mdc` extension is required: "Project rules must use the `.mdc` extension. A plain `.md` file in `.cursor/rules` is ignored by the rules system because it has no frontmatter." Source: https://cursor.com/docs/context/rules (accessed 2026-06-26).
- Nested rules: rule files can be placed in `.cursor/rules` directories throughout the project and are scoped/applied based on their config. Source: https://docs.cursor.com/context/rules (search excerpt, accessed 2026-06-26).

### Frontmatter fields

Three metadata fields control how a rule is applied. Source: https://cursor.com/docs/context/rules (accessed 2026-06-26).

- `description` (string): summarizes the rule's purpose for the Agent's relevance decision.
- `globs` (string / glob patterns): file path patterns that drive auto-attachment, e.g. `src/components/**/*.tsx`.
- `alwaysApply` (boolean): whether the rule applies universally to every session.

Exact frontmatter example shown in the docs (verbatim). Source: https://cursor.com/docs/context/rules (accessed 2026-06-26):

```markdown
---
description: 'This rule provides standards for frontend components and API validation'
alwaysApply: false
---
```

### Rule types (application methods)

Four application methods, governed by the frontmatter combination. Source: https://cursor.com/docs/context/rules (accessed 2026-06-26):

- Always Apply — `alwaysApply: true`; included in every session.
- Apply Intelligently — Agent evaluates `description` and pulls the rule when relevant.
- Apply to Specific Files — triggered when a file matches a `globs` pattern.
- Apply Manually — user @-mentions the rule in chat (e.g. `@my-rule`).

### User / global rules

- "User Rules" are global preferences defined in Customize -> Rules that apply across all projects. They apply only to Agent (Chat), not Inline Edit or Cursor Tab. Source: https://cursor.com/docs/context/rules (accessed 2026-06-26).

### `.cursorrules` (legacy)

- The current rules page does NOT mention `.cursorrules` at all (no support statement, no deprecation note). Source: https://cursor.com/docs/context/rules (accessed 2026-06-26).
- Uncertain: this research did not find a current official page documenting `.cursorrules`. Historically Cursor supported a single root `.cursorrules` file, but the live docs no longer reference it; treat its current status as undocumented / not officially surfaced. Label: uncertain (no current source found, 2026-06-26).

## 2. Skills

Cursor DOES support a "skills" concept (Agent Skills). Source: https://cursor.com/docs/skills (accessed 2026-06-26).

- Format: each skill is a folder containing a `SKILL.md` file with YAML frontmatter, plus optional subdirectories for scripts, references, and assets. Source: https://cursor.com/docs/skills (accessed 2026-06-26).
- Discovery directories (project-level): `.agents/skills/` and `.cursor/skills/`. Source: https://cursor.com/docs/skills (accessed 2026-06-26).
- Discovery directories (user-level / global): `~/.agents/skills/` and `~/.cursor/skills/`. Source: https://cursor.com/docs/skills (accessed 2026-06-26).
- Backward compatibility: also reads `.claude/skills/`, `.codex/skills/`, and their home-directory equivalents. Source: https://cursor.com/docs/skills (accessed 2026-06-26).
- Discovery: "When Cursor starts, it automatically discovers skills from skill directories and makes them available to Agent." Skills can also be manually invoked by typing `/` followed by the skill name. Source: https://cursor.com/docs/skills (accessed 2026-06-26).
- Required frontmatter: `name` (lowercase, hyphens/numbers allowed; must match folder name) and `description`. Optional: `paths` (file scoping), `disable-model-invocation`, `metadata`. Source: https://cursor.com/docs/skills (accessed 2026-06-26).
- Skills are an open cross-agent standard ("Agent Skills") and are portable and version-controlled. Source: https://cursor.com/docs/skills (accessed 2026-06-26).
- Cursor ships a built-in skill to scaffold new ones: type `/create-skill` in chat. Source: https://cursor.com/docs/skills (search excerpt, accessed 2026-06-26).
- Supported in both editor and CLI. Source: https://cursor.com/changelog/2-4 (accessed 2026-06-26).

Example folder layout from the docs. Source: https://cursor.com/docs/skills (accessed 2026-06-26):

```
.agents/
└── skills/
    └── deploy-app/
        ├── SKILL.md
        ├── scripts/
        │   ├── deploy.sh
```

## 3. MCP servers

- Project config file: `.cursor/mcp.json` in the project root. Source: https://cursor.com/docs/context/mcp (accessed 2026-06-26).
- Global config file: `~/.cursor/mcp.json` in the home directory. Source: https://cursor.com/docs/context/mcp (accessed 2026-06-26).
- Top-level key: `mcpServers` (object of named server definitions). Source: https://cursor.com/docs/context/mcp (accessed 2026-06-26).

### STDIO / local server shape

- Required: `command`. Optional: `args`, `env`, `envFile`. Source: https://cursor.com/docs/context/mcp (accessed 2026-06-26).

```json
{
  "mcpServers": {
    "server-name": {
      "command": "python",
      "args": ["mcp-server.py"],
      "env": {
        "API_KEY": "value"
      }
    }
  }
}
```

Source: https://cursor.com/docs/context/mcp (accessed 2026-06-26).

### Remote / HTTP server shape

- Required: `url`. Optional: `headers`, `type`, `auth`. Source: https://cursor.com/docs/context/mcp (accessed 2026-06-26).

```json
{
  "mcpServers": {
    "server-name": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "API_KEY": "value"
      }
    }
  }
}
```

Source: https://cursor.com/docs/context/mcp (accessed 2026-06-26).

### Enabled / disabled in-file

- No in-file enable/disable field exists. The docs describe toggling servers on/off via the Customize UI sidebar only ("Toggle servers on/off without removing them"); the config file requires manual add/remove. Source: https://cursor.com/docs/context/mcp (accessed 2026-06-26).
- Uncertain: a community thread suggests Cursor may also look at `~/.config/cursor/mcp.json` as an additional global location, but this is NOT confirmed in the official MCP docs page; treat as uncertain. Source (community, not official): https://forum.cursor.com/t/what-are-the-capabilities-of-mcp-json/63130 (accessed 2026-06-26).

## 4. Custom agents / subagents (KEY)

Cursor DOES support user-defined custom subagents as files. Source: https://cursor.com/docs/subagents (accessed 2026-06-26).

### File locations

- Project-level: `.cursor/agents/`, `.claude/agents/`, or `.codex/agents/`. Source: https://cursor.com/docs/subagents (accessed 2026-06-26).
- User-level / global: `~/.cursor/agents/`, `~/.claude/agents/`, or `~/.codex/agents/`. Source: https://cursor.com/docs/subagents (accessed 2026-06-26).
- Precedence: "Project subagents take precedence when names conflict. When multiple locations contain subagents with the same name, `.cursor/` takes precedence over `.claude/` or `.codex/`." Source: https://cursor.com/docs/subagents (accessed 2026-06-26).
- Files are markdown (`.md`) with YAML frontmatter. Source: https://cursor.com/docs/subagents (accessed 2026-06-26).

### Frontmatter fields

Only these fields are documented. Source: https://cursor.com/docs/subagents (accessed 2026-06-26):

- `name` (string, optional, default derived from filename)
- `description` (string, optional)
- `model` (string, optional, default `inherit`; value is `inherit` or a specific model ID)
- `readonly` (boolean, optional, default `false`; "If true, the subagent runs with restricted write permissions (no file edits, no state-changing shell commands).")
- `is_background` (boolean, optional, default `false`)

### Tools

- There is NO `tools` frontmatter field. "Subagents inherit all tools from the parent, including MCP tools from configured servers." There is no per-subagent mechanism to scope which tools a subagent can access. Source: https://cursor.com/docs/subagents (accessed 2026-06-26).

### Exact example file (verbatim)

Source: https://cursor.com/docs/subagents (accessed 2026-06-26):

```markdown
---
name: code-reviewer
description: Reviews code for correctness and style.
model: inherit
---

Review the code changes for bugs, style issues, and edge cases.
```

### Invocation

Source: https://cursor.com/docs/subagents (accessed 2026-06-26):

- Explicit: `/name` syntax (e.g. `/verifier confirm the auth flow`).
- Natural language: "Use the verifier subagent to confirm...".
- Automatic delegation: the Agent proactively delegates based on task complexity and subagent descriptions.

### Modes vs subagents (distinct concepts)

- Separately, Cursor has "Modes" (Agent, Plan, Ask), rotated with Shift+Tab. Custom Modes are a distinct, largely UI-configured feature (Cursor Settings -> Chat -> Custom Modes), historically beta. This is separate from file-defined subagents above. Source (modes): https://cursor.com/docs/agent/plan-mode (accessed 2026-06-26). Source (custom modes UI, beta): https://docs.cursor.com/zh-Hant/agent/modes (search excerpt, accessed 2026-06-26).
- Conclusion: custom AGENTS are file-definable (`.cursor/agents/*.md`). Custom MODES are a separate, primarily UI-configured concept; this research did not confirm a stable file-based custom-mode definition format. Label that specific point uncertain (2026-06-26).

## 5. Detection signal (home-dir paths)

Home-directory (`~/.cursor`) artifacts that signal a Cursor install / config:

- `~/.cursor/mcp.json` — global MCP servers. Source: https://cursor.com/docs/context/mcp (accessed 2026-06-26).
- `~/.cursor/agents/` — global custom subagents. Source: https://cursor.com/docs/subagents (accessed 2026-06-26).
- `~/.cursor/skills/` — global skills (also `~/.agents/skills/`). Source: https://cursor.com/docs/skills (accessed 2026-06-26).
- `~/.cursor/cli-config.json` — global CLI config (macOS/Linux); on Windows `%USERPROFILE%\.cursor\cli-config.json`. Stores schema version, editor settings, permissions (allow/deny), and optional release channel, model, notifications, sandbox, network, attribution. Source: https://cursor.com/docs/cli/reference/configuration (accessed 2026-06-26).
- CLI env overrides: `CURSOR_CONFIG_DIR` and `XDG_CONFIG_HOME`. Source: https://cursor.com/docs/cli/reference/configuration (accessed 2026-06-26).
- Project-level CLI permissions file: `<project>/.cursor/cli.json` (permissions only). Source: https://cursor.com/docs/cli/reference/configuration (accessed 2026-06-26).

### CLI vs editor surface sharing

- The CLI "automatically detects and respects your mcp.json configuration file." Source: https://cursor.com/docs/cli/using (search excerpt, accessed 2026-06-26).
- Agent Skills are explicitly supported in the CLI as well as the editor. Source: https://cursor.com/changelog/2-4 (accessed 2026-06-26).
- Uncertain: the CLI configuration reference page itself does not restate whether the CLI reads `.cursor/rules`, `AGENTS.md`, `.cursor/agents`, or `.cursor/skills`; it focuses on `cli-config.json`. Subagents and skills docs are agent-wide (not editor-only), so they apply to the CLI agent, but the CLI config page does not enumerate them. Label: partially uncertain (2026-06-26).

## Summary table

| Surface                             | Supported        | File-definable                          | Primary path(s)                                                                       |
| ----------------------------------- | ---------------- | --------------------------------------- | ------------------------------------------------------------------------------------- |
| Instructions: AGENTS.md             | Yes              | Yes                                     | project root + any subdir                                                             |
| Instructions: project rules         | Yes              | Yes                                     | `.cursor/rules/*.mdc`                                                                 |
| Instructions: user rules            | Yes              | UI only (Customize -> Rules)            | n/a (global preference)                                                               |
| Instructions: `.cursorrules` legacy | Undocumented now | (historically yes)                      | root `.cursorrules` (uncertain)                                                       |
| Skills                              | Yes              | Yes                                     | `.cursor/skills/`, `.agents/skills/`, global `~/.cursor/skills/`, `~/.agents/skills/` |
| MCP servers                         | Yes              | Yes                                     | `.cursor/mcp.json`, `~/.cursor/mcp.json`                                              |
| MCP enable/disable in-file          | No               | n/a (UI toggle only)                    | n/a                                                                                   |
| Custom subagents                    | Yes              | Yes                                     | `.cursor/agents/*.md`, `~/.cursor/agents/*.md`                                        |
| Custom modes                        | Yes              | UI-configured (file format unconfirmed) | Settings -> Chat -> Custom Modes                                                      |
