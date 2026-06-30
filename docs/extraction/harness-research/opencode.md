# opencode harness research

Coding agent: opencode (opencode.ai, repo sst/opencode). Terminal-first AI coding agent.

Scope: config surfaces for instructions, skills, MCP servers, custom agents/subagents, and home-dir detection signals. Every claim below is followed by its source URL and the access date 2026-06-26. Sources are the official opencode docs unless noted otherwise. Items that could not be pinned down from the official docs are labeled UNCERTAIN.

---

## 1. Instructions

opencode natively and automatically reads a root `AGENTS.md` file. The docs describe `AGENTS.md` as the way to provide custom instructions, included in the model's context. (Source: https://opencode.ai/docs/rules/ , accessed 2026-06-26)

Instruction file locations, loaded and combined together:

- Project root `AGENTS.md` (project-specific instructions). (Source: https://opencode.ai/docs/rules/ , accessed 2026-06-26)
- Global `~/.config/opencode/AGENTS.md` (applies across all opencode sessions). (Source: https://opencode.ai/docs/rules/ , accessed 2026-06-26)

Ambient loading: `AGENTS.md` is applied automatically (ambient), not referenced explicitly. All discovered instruction files are combined together with `AGENTS.md`. (Source: https://opencode.ai/docs/rules/ , accessed 2026-06-26)

Additional instruction files can be declared in `opencode.json` (or the global `~/.config/opencode/opencode.json`) via an `instructions` array. This lets a team reuse existing rule files instead of duplicating them into `AGENTS.md`. Exact shape:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "instructions": [
    "CONTRIBUTING.md",
    "docs/guidelines.md",
    ".cursor/rules/*.md"
  ]
}
```

(Source: https://opencode.ai/docs/rules/ , accessed 2026-06-26)

- Glob patterns are supported in the `instructions` array (e.g. `.cursor/rules/*.md`). (Source: https://opencode.ai/docs/rules/ , accessed 2026-06-26)
- Remote URLs are supported in `instructions`; remote instructions are fetched with a 5 second timeout. (Source: https://opencode.ai/docs/rules/ , accessed 2026-06-26)

Claude Code fallback: opencode can fall back to `~/.claude/CLAUDE.md`. This was reported by the docs-fetch summary of https://opencode.ai/docs/rules/ (accessed 2026-06-26). UNCERTAIN: the exact fallback condition (only when no opencode instruction files exist vs. always merged) was not confirmed verbatim from the page; treat the precise precedence as not fully verified.

Net for instructions: ambient `AGENTS.md` (project root + `~/.config/opencode/AGENTS.md`), plus explicit non-ambient `instructions: []` entries in `opencode.json` (files, globs, remote URLs), all merged.

---

## 2. Skills

opencode supports a "skills" concept. (Source: https://opencode.ai/docs/skills/ , accessed 2026-06-26)

Format: each skill is a directory containing a `SKILL.md` file with YAML frontmatter plus a body. (Source: https://opencode.ai/docs/skills/ , accessed 2026-06-26)

Discovery paths (project):

- `.opencode/skills/<name>/SKILL.md`
- `.claude/skills/<name>/SKILL.md`
- `.agents/skills/<name>/SKILL.md`

Discovery paths (global):

- `~/.config/opencode/skills/<name>/SKILL.md`
- `~/.claude/skills/<name>/SKILL.md`
- `~/.agents/skills/<name>/SKILL.md`

(Source: https://opencode.ai/docs/skills/ , accessed 2026-06-26)

Note: opencode reads Claude-style (`.claude/skills`, `~/.claude/skills`) and `.agents/skills` directories in addition to its own `.opencode/skills`. This means opencode shares the same skill layout used by Claude Code and the AGENTS convention. (Source: https://opencode.ai/docs/skills/ , accessed 2026-06-26)

Frontmatter fields:

- `name` (required)
- `description` (required, 1-1024 characters)
- `license` (optional)
- `compatibility` (optional)
- `metadata` (optional)

Skill name must match the pattern `^[a-z0-9]+(-[a-z0-9]+)*$` (lowercase alphanumeric with single hyphens). (Source: https://opencode.ai/docs/skills/ , accessed 2026-06-26)

Example `SKILL.md` frontmatter:

```yaml
---
name: git-release
description: Create consistent releases and changelogs
license: MIT
compatibility: opencode
metadata:
  audience: maintainers
  workflow: github
---
```

(Source: https://opencode.ai/docs/skills/ , accessed 2026-06-26)

---

## 3. MCP servers

MCP servers are configured under the `mcp` key in the opencode config (`opencode.json` project file, or the global `~/.config/opencode/opencode.json`). JSON and JSONC are both supported. (Sources: https://opencode.ai/docs/mcp-servers/ and https://opencode.ai/docs/config/ , accessed 2026-06-26)

### Local servers

```json
{
  "mcp": {
    "my-local-mcp-server": {
      "type": "local",
      "command": ["npx", "-y", "my-mcp-command"],
      "enabled": true,
      "environment": {
        "MY_ENV_VAR": "my_env_var_value"
      }
    }
  }
}
```

Local server fields:

- `type` (string, required): `"local"`.
- `command` (array, required): command and arguments to launch the server.
- `cwd` (string, optional): working directory for the process.
- `environment` (object, optional): environment variables.
- `enabled` (boolean, optional): enable or disable on startup.
- `timeout` (number, optional): tool-fetch timeout in ms (default 5000).

(Source: https://opencode.ai/docs/mcp-servers/ , accessed 2026-06-26)

### Remote servers

```json
{
  "mcp": {
    "my-remote-mcp": {
      "type": "remote",
      "url": "https://my-mcp-server.com",
      "enabled": true,
      "headers": {
        "Authorization": "Bearer MY_API_KEY"
      }
    }
  }
}
```

Remote server fields:

- `type` (string, required): `"remote"`.
- `url` (string, required): remote server URL.
- `enabled` (boolean, optional): enable or disable on startup.
- `headers` (object, optional): request headers.
- `oauth` (object or `false`, optional): OAuth configuration.
- `timeout` (number, optional): tool-fetch timeout in ms.

(Source: https://opencode.ai/docs/mcp-servers/ , accessed 2026-06-26)

### Enabled vs disabled, and config precedence

- `enabled` is a boolean that turns a server on or off at startup. Set `enabled: false` to temporarily disable a server without removing its config. So both enabled and disabled entries are expressible in the same `mcp` map. (Source: https://opencode.ai/docs/mcp-servers/ , accessed 2026-06-26)
- Global `~/.config/opencode/opencode.json` and project `opencode.json` both feed the `mcp` map; project config overrides global. (Source: https://opencode.ai/docs/config/ , accessed 2026-06-26)
- A "remote config" layer is loaded first as a base; global and project config override those defaults (relevant when an org ships a shared remote config and a user opts a server in with `enabled: true`). (Source: https://opencode.ai/docs/mcp-servers/ , accessed 2026-06-26)

---

## 4. Custom agents / subagents (KEY)

opencode has a first-class agents feature. Agents can be defined two ways: markdown files with YAML frontmatter, or entries under the `agent` key in `opencode.json`. (Source: https://opencode.ai/docs/agents/ , accessed 2026-06-26)

### Markdown definition

Discovery directories per the official docs page (plural `agents/`):

- Global: `~/.config/opencode/agents/`
- Project: `.opencode/agents/`

The markdown file name becomes the agent name (e.g. `review.md` defines an agent named `review`). (Source: https://opencode.ai/docs/agents/ , accessed 2026-06-26)

UNCERTAIN, singular vs plural: there is a real discrepancy in the wild. A GitHub issue reports that the `opencode agent create` CLI writes to `.opencode/agent/` (singular) while the loader/docs use `.opencode/agents/` (plural), causing CLI-created agents to be silently ignored. The singular `agent/` path appears to be a legacy / backwards-compat path. For an integration that must be robust, consider writing to or scanning both `.opencode/agent/` and `.opencode/agents/` (and the `~/.config/opencode/` equivalents). (Sources: https://github.com/anomalyco/opencode/issues/14410 , accessed 2026-06-26; cross-referenced with https://opencode.ai/docs/agents/ , accessed 2026-06-26.) Note: the `anomalyco/opencode` repo path in that issue URL is itself UNVERIFIED against the canonical `sst/opencode` repo; the discrepancy it describes is corroborated by multiple secondary sources but treat the singular/plural detail as not 100 percent settled.

Frontmatter example (YAML frontmatter is the config, the markdown body is the system prompt):

```yaml
---
description: Reviews code for quality and best practices
mode: subagent
model: anthropic/claude-sonnet-4-20250514
temperature: 0.1
permission:
  edit: deny
  bash: deny
---
# Agent system prompt goes here in the markdown body
```

(Source: https://opencode.ai/docs/agents/ , accessed 2026-06-26)

Frontmatter fields:

- `description` (required): explanation of the agent's purpose / when to use it.
- `mode`: one of `primary`, `subagent`, or `all` (default `all` when unspecified).
- `model`: model id, e.g. `anthropic/claude-sonnet-4-20250514`.
- `temperature`: number.
- `tools`: per-tool enable/disable map.
- `permission`: per-action permission map (e.g. `edit: deny`, `bash: deny`).
- `prompt`: system prompt (when not using the markdown body; primarily used in the JSON form).
- `disable`: turn the agent off.

(Source: https://opencode.ai/docs/agents/ , accessed 2026-06-26)

### `mode` values

- `primary`: a main, directly-driven assistant; switchable in the TUI (e.g. via the Tab key).
- `subagent`: a specialized assistant invoked by a primary agent or via `@mention`.
- `all`: usable as either; this is the default when `mode` is omitted.

(Source: https://opencode.ai/docs/agents/ , accessed 2026-06-26)

### JSON definition in opencode.json

Agents can also be declared under the `agent` key (singular `agent` in the JSON config):

```json
{
  "agent": {
    "code-reviewer": {
      "description": "Reviews code for best practices and potential issues",
      "mode": "subagent",
      "model": "anthropic/claude-sonnet-4-20250514",
      "prompt": "You are a code reviewer...",
      "permission": {
        "edit": "deny"
      }
    }
  }
}
```

(Source: https://opencode.ai/docs/agents/ , accessed 2026-06-26)

### CLI helper

`opencode agent create` is an interactive command that guides you through a new agent's description, permissions, and configuration and generates the markdown file. (Source: https://opencode.ai/docs/agents/ , accessed 2026-06-26). See the singular/plural caveat above for where it writes the file.

---

## 5. Detection signals (home-dir paths)

Presence of these paths indicates an opencode install / config and can be used to detect the harness:

- `~/.config/opencode/` (global config directory). (Source: https://opencode.ai/docs/rules/ , accessed 2026-06-26)
- `~/.config/opencode/opencode.json` (global config file). (Source: https://opencode.ai/docs/config/ , accessed 2026-06-26)
- `~/.config/opencode/AGENTS.md` (global instructions). (Source: https://opencode.ai/docs/rules/ , accessed 2026-06-26)
- `~/.config/opencode/agents/` (global agents; legacy singular `agent/` may also exist, see section 4). (Source: https://opencode.ai/docs/agents/ , accessed 2026-06-26)
- `~/.config/opencode/skills/<name>/SKILL.md` (global skills). (Source: https://opencode.ai/docs/skills/ , accessed 2026-06-26)

Project-level signals: a project `opencode.json` (or `opencode.jsonc`), an `AGENTS.md`, a `.opencode/` directory (with `agents/` and/or `skills/`). (Sources: https://opencode.ai/docs/config/ , https://opencode.ai/docs/agents/ , https://opencode.ai/docs/skills/ , all accessed 2026-06-26)

---

## Summary table

| Surface      | Project path                                                                             | Global path                                                                               | Format                                                       | Ambient                                    |
| ------------ | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------ |
| Instructions | `AGENTS.md` (root); `opencode.json` `instructions: []`                                   | `~/.config/opencode/AGENTS.md`; `~/.config/opencode/opencode.json`                        | Markdown (AGENTS.md); JSON array of file/glob/URL            | AGENTS.md ambient; `instructions` explicit |
| Skills       | `.opencode/skills/<name>/SKILL.md` (also `.claude/skills`, `.agents/skills`)             | `~/.config/opencode/skills/<name>/SKILL.md` (also `~/.claude/skills`, `~/.agents/skills`) | Directory + `SKILL.md` with `name`/`description` frontmatter | Model-invoked                              |
| MCP          | `opencode.json` `mcp` key                                                                | `~/.config/opencode/opencode.json` `mcp` key                                              | JSON object; `type` local/remote, `command`/`url`, `enabled` | n/a                                        |
| Agents       | `.opencode/agents/<name>.md` (legacy `.opencode/agent/`); or `opencode.json` `agent` key | `~/.config/opencode/agents/<name>.md`                                                     | Markdown + YAML frontmatter; or JSON                         | Subagents invoked on demand                |

(All paths and formats sourced as cited in the sections above; accessed 2026-06-26.)
