# Pi Coding Agent: Harness Research

Research date: 2026-06-26. Every claim below is followed by its source URL and that access date.

## Identification and Confidence

**Confidence: HIGH.** The "Pi" referenced alongside Claude Code, opencode, Codex, Cursor, Junie, Gemini, and GitHub Copilot is the **Pi Coding Agent** by Mario Zechner, a customizable terminal AI coding agent harness. Its CLI command is `pi`, its homepage is `pi.dev`, and its source lives at `github.com/earendil-works/pi`. The local skill ecosystem's "Pi engine" and "pi-subagents package" references map directly to this harness and to the `pi-subagents` Pi extension. Source: https://pi.dev/ (accessed 2026-06-26); https://github.com/earendil-works/pi (accessed 2026-06-26); https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).

Pi is described as "a customizable terminal AI coding agent harness that provides a coding agent, tool-calling runtime, unified model API, TUI components, and package system." Source: https://pi.dev/ (accessed 2026-06-26).

The npm package was historically published as `@mariozechner/pi-coding-agent` and is now also published under the `@earendil-works/` scope (`@earendil-works/pi-coding-agent`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`, `@earendil-works/pi-tui`). Source: https://www.npmjs.com/package/@mariozechner/pi-coding-agent (accessed 2026-06-26); https://github.com/earendil-works/pi (accessed 2026-06-26).

Pi ships a minimal four-tool core (Read, Write, Edit, Bash) and is provider-agnostic / bring-your-own-key, running the same agent loop against Claude, GPT, Gemini, Grok, or local models. Source: https://www.llmreference.com/agents/pi (accessed 2026-06-26); https://pi.dev/ (accessed 2026-06-26).

### Candidates considered and rejected

- **Pi by Inflection AI** — a consumer chat assistant, not a coding CLI. Rejected; does not match the subagent/CLI signal. (General knowledge; not the harness in scope.)
- **oh-my-pi** (`github.com/can1357/oh-my-pi`) — a well-known fork/superset of Pi with built-in subagents, LSP, DAP, 40+ providers. It is a downstream of Pi, not Pi itself. Source: https://github.com/can1357/oh-my-pi (accessed 2026-06-26).
- Multiple `pi-subagents` / `pi-subagent` npm packages exist (`pi-subagents`, `@tintinweb/pi-subagents`, `@oh-my-pi/subagents`, `mjakl/pi-subagent`, `pi-sub-agent`). The canonical one matching the local reference is `pi-subagents` (nicobailon). Source: https://www.npmjs.com/package/pi-subagents (accessed 2026-06-26); https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).

## 1. Instructions (auto-loaded files)

Pi auto-loads `AGENTS.md` project instructions at startup. Discovery walks, in order: `~/.pi/agent/AGENTS.md` (global), parent directories from cwd upward, and the current directory. "All matching files are concatenated." Source: https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26); https://pi.dev/ (accessed 2026-06-26).

System prompt control via dedicated files:

- `.pi/SYSTEM.md` (project) and `~/.pi/agent/SYSTEM.md` (global) replace the default system prompt.
- `APPEND_SYSTEM.md` appends to the default system prompt without replacing it.

Source: https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26); https://pi.dev/ (accessed 2026-06-26).

## 2. Skills

Pi supports Skills as "capability packages with instructions and tools, loaded on-demand." Source: https://pi.dev/ (accessed 2026-06-26).

Skill discovery directories (searched from cwd up through parents, plus global):

- `~/.pi/agent/skills/`
- `~/.agents/skills/`
- `.pi/skills/`
- `.agents/skills/`

Format: "Markdown files following the Agent Skills standard." Each skill lives in its own directory with a `SKILL.md` file (e.g. `~/.pi/agent/skills/my-skill/SKILL.md`). Skills are invoked via `/skill:name`. Source: https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26).

Pi self-extends at runtime through TypeScript Extensions, Skills, Prompt Templates, and Themes. Source: https://www.llmreference.com/agents/pi (accessed 2026-06-26).

## 3. MCP Servers

**Pi has no built-in MCP support in its core.** The documentation states you should "build CLI tools with READMEs (see Skills), or build an extension that adds MCP support." There is no native MCP config file, JSON schema, or enable/disable mechanism in core Pi. Source: https://pi.dev/ (accessed 2026-06-26); https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26).

MCP reaches Pi only through extensions. Notably, the `pi-subagents` extension lets an agent's `tools` field select direct MCP tools via an `mcp:` prefix (e.g. `mcp:chrome-devtools`), implying MCP tools are surfaced once an MCP-providing extension is installed. Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).

## 4. Custom Agents / Subagents (KEY)

Core Pi does **not** ship native subagents. The docs say: "There's many ways to do this. Spawn pi instances via tmux, or build your own with extensions, or install a package that does it your way." Source: https://pi.dev/ (accessed 2026-06-26); https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26).

The canonical subagent layer is the **`pi-subagents`** extension (nicobailon), which brings Claude Code-style autonomous subagents to Pi: each runs in an isolated session with its own tools, system prompt, model, and thinking level; foreground or background; steerable mid-run; resumable; with user-definable custom agent types. Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26); https://www.npmjs.com/package/pi-subagents (accessed 2026-06-26).

### Install / register

```bash
pi install npm:pi-subagents
```

The package auto-registers as a Pi extension. Installed packages can also expose agents via `package.json`:

```json
{ "pi-subagents": { "agents": ["./agents"] } }
```

or

```json
{ "pi": { "subagents": { "agents": ["./agents"] } } }
```

Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).

### Agent discovery (priority order, lowest to highest)

1. Builtin: `~/.pi/agent/extensions/subagent/agents/`
2. Installed packages: `package.json` key `pi-subagents.agents` or `pi.subagents.agents`
3. User: `~/.pi/agent/agents/**/*.md`
4. Project: `.pi/agents/**/*.md` (standard Pi config directory)

Nested subdirectories are recursively discovered. Project definitions override user/builtin agents with matching names. Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).

### Agent definition format

Markdown with YAML frontmatter, body is the system prompt. Verbatim documented example:

```markdown
---
name: scout
package: code-analysis
description: Fast codebase recon
tools: read, grep, find, ls, bash, mcp:chrome-devtools
model: claude-haiku-4-5
fallbackModels: openai/gpt-5-mini, anthropic/claude-sonnet-4
thinking: high
systemPromptMode: replace
inheritProjectContext: false
inheritSkills: false
skills: safe-bash, chrome-devtools
output: context.md
defaultReads: context.md
defaultProgress: true
completionGuard: false
interactive: true
maxSubagentDepth: 1
---

Your system prompt goes here.
```

Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).

### Frontmatter fields

| Field                    | Purpose                                                                         |
| ------------------------ | ------------------------------------------------------------------------------- |
| `name`                   | Agent identifier                                                                |
| `package`                | Optional namespace; runtime name becomes `{package}.{name}`                     |
| `description`            | Human-readable summary                                                          |
| `tools`                  | Comma-separated builtin tool allowlist; `mcp:` prefixes select direct MCP tools |
| `extensions`             | Extension allowlist; empty means none; omitted means normal extensions          |
| `subagentOnlyExtensions` | Extension paths loaded only in spawned child sessions                           |
| `model`                  | Default model ID                                                                |
| `fallbackModels`         | Ordered backup models for provider failures                                     |
| `thinking`               | Appended as `:level` suffix (e.g. `:high`)                                      |
| `systemPromptMode`       | `replace` (default) or `append` to keep Pi's base prompt                        |
| `inheritProjectContext`  | Boolean; preserve project instruction files (AGENTS.md)                         |
| `inheritSkills`          | Boolean; inherit Pi's discovered skills                                         |
| `defaultContext`         | Default context for the agent                                                   |
| `skills`                 | Specific skills added regardless of `inheritSkills`                             |
| `output`                 | Default single-agent output file path                                           |
| `defaultReads`           | Files to read before chain/parallel execution                                   |
| `defaultProgress`        | Maintain `progress.md` during execution                                         |
| `completionGuard`        | Set `false` for non-implementation advisors using mutation tools                |
| `interactive`            | Allow mid-run interaction/clarification                                         |
| `maxSubagentDepth`       | Tightens nested delegation limits                                               |

Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).

Design note: subagents are narrow by default, starting with a clean system prompt and only intentionally-given context, without auto-inheriting Pi's whole base prompt, project instruction files, or skills catalog. Source: https://www.npmjs.com/package/pi-subagents (accessed 2026-06-26).

### Built-in agents

`scout`, `researcher`, `planner`, `worker`, `reviewer`, `context-builder`, `oracle`, `delegate`. Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).

### Orchestration commands

- `/chain agent1 "task1" -> agent2 "task2"` — sequential.
- `/parallel agent1 "task1" -> agent2 "task2"` — concurrent.

Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26); https://silenceper.com/en/article/2026-05-27-pi-coding-agent-harness/ (accessed 2026-06-26).

## 5. Detection Signal (install / config paths)

- CLI command: `pi`. Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).
- Primary config / home directory: **`~/.pi/agent/`** (holds `AGENTS.md`, `SYSTEM.md`, `skills/`, `agents/`, `extensions/`). Source: https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26).
- Override env var for the config dir: **`PI_CODING_AGENT_DIR`**. Source: https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26).
- Project-level config directory: **`.pi/`** (with `.pi/skills/`, `.pi/agents/`, `.pi/SYSTEM.md`). Source: https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26).
- Shared cross-harness dirs honored: `~/.agents/skills/` and `.agents/skills/`. Source: https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26).
- Subagent builtin dir (when the extension is installed): `~/.pi/agent/extensions/subagent/agents/`. Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).
- npm install: `npm install -g @mariozechner/pi-coding-agent` (also published under `@earendil-works/pi-coding-agent`). Auth via `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY` env vars or `/login`. Source: https://www.llmreference.com/agents/pi (accessed 2026-06-26); https://github.com/earendil-works/pi (accessed 2026-06-26).

**Most reliable single detection signal:** presence of a `~/.pi/agent/` directory (global) or a `.pi/` directory in the project root, optionally combined with the `pi` binary on PATH and/or the `PI_CODING_AGENT_DIR` env var.

## Caveats

- `~/.pi/agent/` (with the `agent` subdir) is the documented path; treat any bare `~/.pi/` or `~/.config/pi/` claim as unconfirmed. The README consistently uses `~/.pi/agent/`. Source: https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md (accessed 2026-06-26).
- Subagents and MCP are extension-provided, not core. Any agentplan harness bridge for Pi subagents should target the `pi-subagents` extension's `.pi/agents/**/*.md` project path and its frontmatter, not a core Pi feature. Source: https://pi.dev/ (accessed 2026-06-26); https://github.com/nicobailon/pi-subagents (accessed 2026-06-26).
- The npm page for `pi-subagents` returned HTTP 403 to automated fetch on 2026-06-26; subagent details here are sourced from the GitHub README and the search-surfaced npm summary. Source: https://www.npmjs.com/package/pi-subagents (accessed 2026-06-26).
