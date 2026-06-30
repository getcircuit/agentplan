# Junie (JetBrains AI coding agent) config surfaces

Research date: 2026-06-26. All sources are official JetBrains Junie documentation unless noted. Every claim is followed by its source URL and the access date 2026-06-26. Items not confirmed on a fetched official page are explicitly labeled UNCERTAIN.

Junie ships in two forms that share most config surfaces: the IDE plugin and the Junie CLI. The `.junie/` directory is per-project; `~/.junie/` is the user-scope home directory. (https://junie.jetbrains.com/docs/junie-ide-plugin.html, accessed 2026-06-26)

## 1. Instructions (guidelines)

Junie reads guidelines from a layered set of locations. It is NOT a single fixed-location file, and it DOES read `AGENTS.md`.

IDE plugin discovery order (https://junie.jetbrains.com/docs/junie-ide-plugin.html, accessed 2026-06-26):

1. Custom path specified in IDE settings.
2. `.junie/AGENTS.md` (described as "the most preferred standard location").
3. `AGENTS.md` in the project root.
4. Legacy: `.junie/guidelines.md` and the `.junie/guidelines/` directory (still supported).

CLI discovery order (https://junie.jetbrains.com/docs/guidelines-and-memory.html, accessed 2026-06-26):

1. `.junie/AGENTS.md` (project-level, in the Junie directory).
2. `AGENTS.md` (project root).
3. `.junie/guidelines.md` or `.junie/guidelines/` (legacy format, still supported).

Global / user-scope guidelines: `~/.junie/AGENTS.md` on Linux/macOS, `%USERPROFILE%\.junie\AGENTS.md` on Windows. If both global and project guidelines exist, Junie includes both and marks them clearly; project-level guidelines take precedence on conflict; identical content is deduplicated. (https://junie.jetbrains.com/docs/guidelines-and-memory.html, accessed 2026-06-26)

AGENTS.md format: "AGENTS.md is an open file format for guiding coding agents. It's a standard Markdown file with headings, lists, and plain text that the agents can parse to add to the prompt context." (https://junie.jetbrains.com/docs/guidelines-and-memory.html, accessed 2026-06-26)

Custom single-file override via config: the CLI `config.json` supports a `guidelines-location` field, "Path to the guidelines file Junie should use," e.g. `"guidelines-location": "./team-guidelines.md"` (a single file reference). (https://junie.jetbrains.com/docs/junie-cli-configuration.html, accessed 2026-06-26)

UNCERTAIN, not confirmed on a fetched official page: a `.junie/rules/*.md` directory whose Markdown files are concatenated as guidelines, and a `JUNIE_GUIDELINES_FILENAME` environment variable for a custom guidelines filename. Both surfaced only in aggregated web-search summaries on 2026-06-26 and were NOT present in the official `guidelines-and-memory.html` or `junie-cli-configuration.html` pages when fetched directly; treat as unverified. (search aggregation referencing https://junie.jetbrains.com/docs/guidelines-and-memory.html and https://junie.jetbrains.com/docs/environment-variables.html, accessed 2026-06-26)

Ambient: guidelines are NOT a single fixed-location file. They are read from a layered, fixed set of known locations (project `.junie/`, project root, and `~/.junie/` home scope), and Junie explicitly reads `AGENTS.md`. (https://junie.jetbrains.com/docs/guidelines-and-memory.html, accessed 2026-06-26)

## 2. Skills

Yes. Junie supports an agent "skills" concept. (https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)

Paths:

- Project scope: `<projectRoot>/.junie/skills/<skill-name>/` (https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)
- User scope: `~/.junie/skills/<skill-name>/` on macOS/Linux, `%USERPROFILE%\.junie\skills\<skill-name>\` on Windows. (https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)

Project-level skills take precedence over user-level skills with matching names. (https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)

Format: each skill requires a `SKILL.md` file using Markdown with YAML frontmatter. The `name` field is mandatory; `description` is recommended (if omitted, Junie extracts the first paragraph as the description). (https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)

```
---
name: [unique-identifier]
description: [short-summary]
---
[Main documentation body]
```

(https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)

Optional supporting subdirectories inside a skill: `scripts/`, `templates/`, `checklists/`. A minimal skill needs only `SKILL.md`. (https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)

Invocation: Junie matches skills by name and description for relevance, then loads full content on demand rather than reading all skill content continuously. (https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)

This is the same SKILL.md + YAML-frontmatter shape used by Claude-style skills, so it maps cleanly. (https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)

## 3. MCP servers

Config file: `mcp.json`. (https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html, accessed 2026-06-26)

Paths:

- Project scope: `.junie/mcp/mcp.json` at the project root (can be committed and shared). (https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html, accessed 2026-06-26)
- User scope: `~/.junie/mcp/mcp.json` (global across all projects, private to the user). (https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html, accessed 2026-06-26)

The CLI uses the same MCP JSON config as the JetBrains IDE plugin; the IDE plugin stores the global config at `~/.junie/mcp/mcp.json`. (https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html and https://junie.jetbrains.com/docs/junie-ide-plugin.html, accessed 2026-06-26)

Top-level schema key: `mcpServers`. Local servers use `command`, `args`, `env`. Remote servers use `url` and `headers`. (https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html, accessed 2026-06-26)

```json
{
  "mcpServers": {
    "Context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"],
      "env": { "ENV_VAR": "value" }
    },
    "RemoteServer": {
      "url": "https://mcp.example.com/v1",
      "headers": { "Authorization": "Bearer token" }
    }
  }
}
```

(https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html, accessed 2026-06-26)

Enable/disable in-file: NOT supported as an in-file field. The official docs do not document an `enabled` or `disabled` key inside `mcp.json`. Servers are enabled/disabled through the `/mcp` command interface (Enable / Disable actions); manually added configurations are imported and enabled by default. (https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html, accessed 2026-06-26)

## 4. Custom agents / subagents (KEY)

Yes. Junie supports user-defined custom subagents as files. (https://junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26)

Subagents are Markdown files with YAML frontmatter. Search locations (https://junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26):

- Project scope: `<projectRoot>/.junie/agents/` and `<projectRoot>/.agents/`
- User scope: `~/.junie/agents/` (macOS/Linux) or `%USERPROFILE%\.junie\agents\` (Windows)
- User scope: `~/.agents/` (macOS/Linux) or `%USERPROFILE%\.agents\` (Windows)

YAML frontmatter fields (https://junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26):

| Field                 | Type    | Required | Purpose                                          |
| --------------------- | ------- | -------- | ------------------------------------------------ |
| `name`                | String  | No       | Subagent identifier (lowercase, digits, hyphens) |
| `description`         | String  | Yes      | Used for task-delegation matching                |
| `tools`               | List    | No       | Allowlist of permitted tool groups               |
| `disallowedTools`     | List    | No       | Denylist of forbidden tools                      |
| `mcpServers`          | List    | No       | MCP server allowlist                             |
| `model`               | String  | No       | Default model for execution                      |
| `reasoningLevel`      | String  | No       | Reasoning effort override                        |
| `maxTurns`            | Int     | No       | Step limit cap                                   |
| `skills`              | List    | No       | Agent skill IDs to load                          |
| `allowPromptArgument` | Boolean | No       | Exposes the `$prompt` argument                   |

Note: `description` is required for delegation matching; `name` is optional. If `tools` is present and non-empty, only those tool groups are allowed and the rest are banned by default. (https://junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26)

Exact example file (verbatim from the docs):

```markdown
---
description: 'Review a change and propose a safe patch'
name: 'code-review-helper'
tools: ['Read', 'Grep', 'Edit']
disallowedTools: ['Bash', 'WebSearch']
mcpServers: ['github']
model: 'sonnet'
reasoningLevel: 'high'
maxTurns: 20
skills: ['kotlin', 'writerside']
allowPromptArgument: true
---

You are a careful code reviewer. Context:

- File: $path
- Focus area: $focus

Tasks:

1. Explain the issue concisely.
2. Propose a minimal fix.
3. If edits are needed, prepare a small patch.

If you need additional context, ask for it.
```

(https://junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26)

How they work: a subagent extends the main agent with task-specific instructions defining a tailored system prompt, tool restrictions, and model/skill usage. When a task matches a subagent's name and description, Junie delegates to it; the subagent works independently in its own context and returns the result to the main agent. (https://junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26)

Agent import / interop: if a project already has agent files from other tools (`.cursor/agents/`, `.claude/agents/`, `.codex/agents/`), Junie CLI detects them when opening the project and suggests importing them into Junie's `.junie/agents/` directory automatically. (https://junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26)

Caveat: the dedicated subagents doc is positioned under the Junie CLI section. Whether the IDE plugin (not just the CLI) honors user-defined subagent files is not separately confirmed on a fetched IDE-plugin page; treat IDE-plugin subagent support as UNCERTAIN pending the IDE-specific doc. The file format and locations above are confirmed for Junie CLI. (https://junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26)

## 5. Detection signal (home-dir paths)

Home directory: `~/.junie/` (macOS/Linux), `%USERPROFILE%\.junie\` (Windows). Concrete user-scope artifacts that signal Junie:

- `~/.junie/AGENTS.md` (global guidelines). (https://junie.jetbrains.com/docs/guidelines-and-memory.html, accessed 2026-06-26)
- `~/.junie/mcp/mcp.json` (global MCP config, used by both IDE plugin and CLI). (https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html and https://junie.jetbrains.com/docs/junie-ide-plugin.html, accessed 2026-06-26)
- `~/.junie/skills/<skill-name>/` (user-scope skills). (https://junie.jetbrains.com/docs/agent-skills.html, accessed 2026-06-26)
- `~/.junie/agents/` and `~/.agents/` (user-scope subagents). (https://junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26)
- `~/.junie/config.json` (CLI user config). (https://junie.jetbrains.com/docs/junie-cli-configuration.html, accessed 2026-06-26)

Per-project signal: a `.junie/` directory at the repo root (`.junie/AGENTS.md`, `.junie/mcp/mcp.json`, `.junie/skills/`, `.junie/agents/`). (https://junie.jetbrains.com/docs/junie-ide-plugin.html, accessed 2026-06-26)

The IDE plugin is IDE-based (JetBrains IDEs) but its detectable on-disk config still lives under the same `.junie/` (project) and `~/.junie/` (home) paths, so detection is path-based rather than IDE-process-based. (https://junie.jetbrains.com/docs/junie-ide-plugin.html, accessed 2026-06-26)
