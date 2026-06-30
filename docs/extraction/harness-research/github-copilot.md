# GitHub Copilot - Config Surface Research

Harness: GitHub Copilot, covering the standalone Copilot CLI (npm `@github/copilot`, binary `copilot`), the Copilot coding agent (cloud agent on github.com), and VS Code Copilot customization.
Research date / access date for every source below: 2026-06-26.
Method: official GitHub docs at docs.github.com and VS Code docs at code.visualstudio.com, plus the github/copilot-cli repo. Every claim carries a source URL. Items that could not be confirmed against an official page are labeled UNCERTAIN.

Important framing: "GitHub Copilot" is not one tool. It is at least three distinct config surfaces (VS Code IDE, the github.com coding/cloud agent, and the Copilot CLI) that share most file conventions but differ on MCP key names, config locations, and a few field semantics. Differences are flagged inline and summarized at the end.

## 1. Instructions (custom instruction files)

Copilot reads several markdown instruction file types. The set and locations are largely shared across surfaces, with the CLI adding a personal/global home-dir path.

### Repository-wide

`.github/copilot-instructions.md` at the repository root applies to the whole repo regardless of which file is open. Markdown; whitespace between entries is ignored. Source: https://docs.github.com/en/copilot/how-tos/configure-custom-instructions-in-your-ide/add-repository-instructions-in-your-ide (accessed 2026-06-26)

### Path-scoped (`applyTo` frontmatter)

Files matching `.github/instructions/**/*.instructions.md` (filename must end in `.instructions.md`; subdirectories under `.github/instructions` are supported for organization). Each file carries optional YAML frontmatter with an `applyTo` glob that controls when it applies. Source: https://docs.github.com/en/copilot/how-tos/configure-custom-instructions-in-your-ide/add-repository-instructions-in-your-ide (accessed 2026-06-26)

Frontmatter shape:

```markdown
---
applyTo: 'app/models/**/*.rb'
---
```

Multiple globs are comma-separated, e.g. `applyTo: "**/*.ts,**/*.tsx"`. Glob semantics: `*` matches files in the current directory, `**` or `**/*` matches recursively, `src/**/*.py` matches `.py` under `src` recursively. Source: https://docs.github.com/en/copilot/how-tos/configure-custom-instructions-in-your-ide/add-repository-instructions-in-your-ide (accessed 2026-06-26)

An optional `excludeAgent` keyword can keep an instructions file from being applied by a specific Copilot agent. Values: `"code-review"` or `"cloud-agent"`. Source: https://docs.github.com/en/copilot/how-tos/configure-custom-instructions-in-your-ide/add-repository-instructions-in-your-ide (accessed 2026-06-26)

```markdown
---
applyTo: '**'
excludeAgent: 'code-review'
---
```

### AGENTS.md support

Copilot supports `AGENTS.md`. One or more `AGENTS.md` files can live anywhere in the repository tree. The `AGENTS.md` at the repo root is treated as primary instructions; when both `AGENTS.md` and `.github/copilot-instructions.md` exist at the root, the instructions in both files are used. When Copilot is working in a subtree, the nearest `AGENTS.md` in the directory tree takes precedence. Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions (accessed 2026-06-26)

The Copilot CLI also recognizes agent-specific instruction files `CLAUDE.md` and `GEMINI.md` at the repo root as agent instructions. Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions (accessed 2026-06-26). UNCERTAIN whether the VS Code and cloud-agent surfaces honor `CLAUDE.md`/`GEMINI.md`; this was confirmed only on the CLI custom-instructions page.

UNCERTAIN: AGENTS.md support outside the workspace root may be disabled by default in VS Code; reported by the VS Code custom-instructions docs but not pinned to an exact toggle name here. Source: https://code.visualstudio.com/docs/agent-customization/custom-instructions (accessed 2026-06-26)

### Personal vs repository

- VS Code: workspace instructions live in `.github/` as above. User-level instructions exist (instruction files can be stored in the VS Code user profile, and a user `mcp.json` exists; see MCP section). Source: https://code.visualstudio.com/docs/agent-customization/custom-instructions (accessed 2026-06-26)
- JetBrains IDEs: workspace `.github/copilot-instructions.md`; global `global-copilot-instructions.md` in an OS-specific directory (macOS `~/.config/github-copilot/intellij/`, Windows `C:\Users\<user>\AppData\Local\github-copilot\intellij\`). Source: https://docs.github.com/en/copilot/how-tos/configure-custom-instructions-in-your-ide/add-repository-instructions-in-your-ide (accessed 2026-06-26)
- Copilot CLI: personal/global instructions live at `$HOME/.copilot/copilot-instructions.md`, applied across all CLI sessions. Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions (accessed 2026-06-26)

### Copilot CLI search locations and precedence

The CLI searches, at repo root / current working directory:

- `.github/copilot-instructions.md` (repository-wide)
- `.github/instructions/**/*.instructions.md` (path-specific)
- `AGENTS.md` (one or more; root one is primary)
- `CLAUDE.md` or `GEMINI.md` (root)

Plus the home directory `$HOME/.copilot/copilot-instructions.md`, and any directories listed in `COPILOT_CUSTOM_INSTRUCTIONS_DIRS`. Primary instructions (root `AGENTS.md`) are weighted more heavily than additional instructions. Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions (accessed 2026-06-26)

`COPILOT_CUSTOM_INSTRUCTIONS_DIRS` is CONFIRMED: a comma-separated list of directories. For each, the CLI looks for an `AGENTS.md` file and any `.github/instructions/**/*.instructions.md` files. Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions (accessed 2026-06-26)

### Prompt files (related, distinct from instructions)

`.github/prompts/NAME.prompt.md` are reusable prompt files, available in VS Code, Visual Studio, and JetBrains IDEs. These are user-invoked prompts, not ambient instructions. Source: https://docs.github.com/en/copilot/how-tos/configure-custom-instructions-in-your-ide/add-repository-instructions-in-your-ide (accessed 2026-06-26)

## 2. Skills

Copilot DOES support a skills concept (added in April 2026), implementing the open Agent Skills specification shared with Claude Code, Codex CLI, Cursor, and other agents. A skill is a folder containing a `SKILL.md` file plus optional scripts and resources. Source: https://docs.github.com/en/copilot/concepts/agents/about-agent-skills (accessed 2026-06-26)

Supported surfaces: Copilot cloud agent, Copilot code review, the Copilot CLI, the GitHub Copilot app, and agent mode in VS Code and JetBrains IDEs. Source: https://docs.github.com/en/copilot/concepts/agents/about-agent-skills (accessed 2026-06-26)

### Skill directory locations

Project skills (repository-specific), any of:

- `.github/skills`
- `.claude/skills`
- `.agents/skills`

Personal skills (shared across projects), any of:

- `~/.copilot/skills`
- `~/.agents/skills`

Source: https://docs.github.com/en/copilot/concepts/agents/about-agent-skills (accessed 2026-06-26)

### Skill layout and frontmatter

Each skill is its own subdirectory containing a `SKILL.md`. Subdirectory names should be lowercase with hyphens for spaces.

```
.github/skills/skill-name/
  SKILL.md
  (optional scripts, examples, resources)
```

`SKILL.md` is markdown with YAML frontmatter. Fields:

- `name` (required): unique identifier, lowercase, hyphens for spaces.
- `description` (required): what the skill does and when Copilot should use it.
- `license` (optional): license that applies to the skill.
- `allowed-tools` (optional): tools Copilot may use without per-use confirmation.

```yaml
---
name: skill-identifier
description: What this skill does and when to use it
license: MIT
allowed-tools: [shell, bash]
---
```

Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills (accessed 2026-06-26)

Note the close overlap with the Claude Code / Anthropic SKILL.md format. The `.claude/skills` and `~/.agents/skills` paths are honored directly, so a workspace that already ships Claude-style skills is partly portable to Copilot without a separate copy. UNCERTAIN: whether Copilot fully honors all Anthropic-specific SKILL.md frontmatter keys beyond `name`/`description`/`license`/`allowed-tools`.

## 3. MCP servers

Three surfaces, two top-level key conventions. The headline distinction: VS Code uses `servers`; both the github.com coding agent and the Copilot CLI use `mcpServers`.

### VS Code Copilot MCP

File paths:

- Workspace: `.vscode/mcp.json` (commit to share with team).
- User/global: an `mcp.json` in the VS Code user profile folder, opened via the command "MCP: Open User Configuration". UNCERTAIN: docs say "user profile folder" without pinning an OS-specific absolute path.

Source: https://code.visualstudio.com/docs/copilot/customization/mcp-servers (accessed 2026-06-26)

Top-level key is `servers` (NOT `mcpServers`). Other top-level keys: `inputs` (array) and `sandbox` (object). Source: https://code.visualstudio.com/docs/agents/reference/mcp-configuration (accessed 2026-06-26)

```json
{
  "servers": {
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp"
    },
    "playwright": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@microsoft/mcp-server-playwright"]
    }
  },
  "inputs": [],
  "sandbox": {}
}
```

Stdio server fields: `type: "stdio"`, `command` (required), `args`, `cwd`, `env`, `envFile`, `dev`, `sandboxEnabled`. `type` may be omitted in shorthand when `command` is present. HTTP/SSE server fields: `type: "http"` or `"sse"`, `url` (required), `headers`, `oauth`. Source: https://code.visualstudio.com/docs/agents/reference/mcp-configuration (accessed 2026-06-26)

`inputs` array (secret/prompt handling) exists. Each entry: `id`, `type` (`"promptString"` | `"pickString"` | `"command"`), `description`, `password` (boolean), `default`. Referenced from server config via `${input:ID}`; environment via `${env:VAR}`. Source: https://code.visualstudio.com/docs/agents/reference/mcp-configuration (accessed 2026-06-26)

```json
{
  "type": "promptString",
  "id": "api-key",
  "description": "API key",
  "password": true
}
```

Enable/disable: servers can be enabled/disabled, but via UI, not a JSON field. The enable/disable state is stored separately from the server configuration in `mcp.json`, so enabled/disabled is NOT expressible inside `mcp.json`. Methods: right-click in "MCP SERVERS - INSTALLED" in the Extensions view, "MCP: List Servers" from the Command Palette, or the Agent Customizations editor. Source: https://code.visualstudio.com/docs/copilot/customization/mcp-servers (accessed 2026-06-26)

### Copilot coding agent (cloud agent on github.com)

Configured through the repository settings UI (Settings > Copilot > coding agent > MCP servers), where JSON is pasted into an "MCP configuration" box and saved. There is no committed repo file for this; it is repo settings, not a tracked file. Source: https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/extend-coding-agent-with-mcp (accessed 2026-06-26)

Top-level key is `mcpServers` (each key is a server name). Per-server fields:

- `type` (required): `"local"`, `"stdio"`, `"http"`, or `"sse"`.
- `tools` (required): array of tool names, or `["*"]` for all.
- Local/stdio: `command` (required), `args` (required), `env` (optional).
- Remote (http/sse): `url` (required), `headers` (optional).

```json
{
  "mcpServers": {
    "sentry": {
      "type": "local",
      "command": "npx",
      "args": ["@sentry/mcp-server@latest", "--host=$SENTRY_HOST"],
      "tools": ["*"],
      "env": {
        "SENTRY_HOST": "https://contoso.sentry.io",
        "SENTRY_ACCESS_TOKEN": "$COPILOT_MCP_SENTRY_ACCESS_TOKEN"
      }
    }
  }
}
```

Secrets: stored as Copilot Agents secrets/variables that must be prefixed `COPILOT_MCP_`; only those are exposed to the MCP config. Referenced via `$COPILOT_MCP_NAME` or `${COPILOT_MCP_NAME:-fallback}`. Substitution works on all string / string[] fields except `tools` and `type`. Source: https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/extend-coding-agent-with-mcp (accessed 2026-06-26)

Enable/disable: no general per-server on/off toggle. Exposure is scoped through the `tools` allowlist (and MCP tools can be disabled specifically for code review). So enabled/disabled is NOT expressible as a per-server field. Source: https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/extend-coding-agent-with-mcp (accessed 2026-06-26)

### Copilot CLI MCP

Config file: `~/.copilot/mcp-config.json` (default), overridable via the `COPILOT_HOME` environment variable. Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers (accessed 2026-06-26)

Top-level key is `mcpServers`. Per-server fields: `type`, `command`, `args`, `env`, `tools` (local); `type`, `url`, `headers`, `tools` (remote). Transports / `type` values: `"local"` or `"stdio"`, `"http"` (Streamable HTTP), `"sse"` (Server-Sent Events, deprecated but supported). Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers (accessed 2026-06-26)

```json
{
  "mcpServers": {
    "playwright": {
      "type": "local",
      "command": "npx",
      "args": ["@playwright/mcp@latest"],
      "env": {},
      "tools": ["*"]
    },
    "context7": {
      "type": "http",
      "url": "https://mcp.context7.com/mcp",
      "headers": { "CONTEXT7_API_KEY": "YOUR-API-KEY" },
      "tools": ["*"]
    }
  }
}
```

Enable/disable: no persistent `enabled`/`disabled` boolean in the JSON. It is a runtime/session command: `/mcp enable SERVER-NAME` and `/mcp disable SERVER-NAME` (disabled = stays configured but unused for the session). Management: interactive `/mcp add`, `/mcp edit SERVER-NAME`, `/mcp delete SERVER-NAME`; non-interactive `copilot mcp add SERVER-NAME -- COMMAND` and `copilot mcp remove SERVER-NAME`. Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers (accessed 2026-06-26) and https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference (accessed 2026-06-26)

### MCP cross-surface summary

|                  | VS Code                                      | Coding agent (github.com)                                 | Copilot CLI                                            |
| ---------------- | -------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------ | ---------------------------- |
| Path             | `.vscode/mcp.json` + user-profile `mcp.json` | Repo UI: Settings > Copilot > coding agent (no repo file) | `~/.copilot/mcp-config.json` (`COPILOT_HOME` override) |
| Top-level key    | `servers`                                    | `mcpServers`                                              | `mcpServers`                                           |
| Transports       | `stdio`, `http`, `sse`                       | `local`/`stdio`, `http`, `sse`                            | `local`/`stdio`, `http`, `sse`                         |
| `tools` field    | No                                           | Yes (required)                                            | Yes (`["*"]`)                                          |
| `inputs` array   | Yes                                          | No (uses `COPILOT_MCP_` secrets)                          | No (raw `env`/`headers`)                               |
| Secret mechanism | `${input:...}`, `${env:...}`                 | `COPILOT_MCP_`-prefixed secrets, `$VAR`/`${VAR:-default}` | plain `env`/`headers` values                           |
| Enable/disable   | UI only (state outside `mcp.json`)           | No toggle; scope via `tools`                              | `/mcp enable                                           | disable` (session, not JSON) |

## 4. Custom agents / subagents

Copilot has a "custom agents" concept distinct from the old "chat modes". Custom agents are the current name; chat modes are the retired predecessor.

### File location and naming

Workspace: `.github/agents/` folder, with files ending in `.agent.md` (for example `accessibility.agent.md`). VS Code detects any `.md` files in `.github/agents` as custom agents. Filenames may only contain `.`, `-`, `_`, `a-z`, `A-Z`, `0-9`. For organization/enterprise-level agents, the path is `agents/` at the repository root (without `.github/`). Sources: https://code.visualstudio.com/docs/agent-customization/custom-agents (accessed 2026-06-26) and https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/create-custom-agents (accessed 2026-06-26)

Copilot CLI personal/global custom agents: `~/.copilot/agents/`. Source: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference (accessed 2026-06-26). UNCERTAIN: whether VS Code reads a user-profile agents folder at an exact OS path; the VS Code docs reference a user-profile location without pinning an absolute path.

### Relationship to chat modes (.chatmode.md)

Custom agents replaced the older chat modes. Per the VS Code docs: "Custom agents were previously known as custom chat modes. The functionality remains the same, but the terminology has been updated." Existing `.chatmode.md` files should be renamed to `.agent.md`. The docs do NOT indicate that `.chatmode.md` files are still recognized. Source: https://code.visualstudio.com/docs/agent-customization/custom-agents (accessed 2026-06-26)

Practical takeaway for a harness integration: target `.github/agents/*.agent.md`. Treat `.github/chatmodes/*.chatmode.md` as legacy/deprecated, not the current format.

### Frontmatter format

An agent profile is a markdown file with YAML frontmatter, then the agent prompt body (max 30,000 characters per the cloud-agent reference). Fields below, consolidated from the VS Code and GitHub docs; field availability differs by surface (flagged inline).

| Field                      | Type            | Notes                                                                                          |
| -------------------------- | --------------- | ---------------------------------------------------------------------------------------------- |
| `name`                     | string          | Optional; defaults to filename without the `.agent.md`/`.md` suffix                            |
| `description`              | string          | Required; shown as the chat input placeholder                                                  |
| `tools`                    | list/string     | Tools the agent can access; comma-separated or YAML array. Omitting grants all available tools |
| `model`                    | string or array | Model to use. Array = prioritized list, tried in order until one is available                  |
| `target`                   | string          | `vscode` or `github-copilot`; defaults to both                                                 |
| `mcp-servers`              | object/array    | Per-agent MCP servers. Not used in VS Code/IDE agents; for GitHub Copilot targets              |
| `agents`                   | array           | Allowed subagents (`*` for all, `[]` for none). VS Code                                        |
| `handoffs`                 | array           | Sequential workflow transitions to other agents. VS Code; not supported on cloud agent         |
| `argument-hint`            | string          | User-interaction hint. VS Code; not supported on cloud agent                                   |
| `user-invocable`           | boolean         | Show in agents dropdown; default `true`                                                        |
| `disable-model-invocation` | boolean         | Prevent the model from auto-invoking this as a subagent; default `false`                       |
| `hooks`                    | object          | Agent-scoped hook commands. VS Code; behind a feature flag                                     |
| `metadata`                 | object          | Not used in VS Code/IDE agents                                                                 |
| `infer`                    | (retired)       | Replaced by `user-invocable` + `disable-model-invocation`                                      |

Sources: https://docs.github.com/en/copilot/reference/custom-agents-configuration (accessed 2026-06-26) and https://code.visualstudio.com/docs/agent-customization/custom-agents (accessed 2026-06-26)

Example frontmatter (VS Code surface, with model array and handoffs):

```yaml
---
description: Generate an implementation plan for new features or refactoring existing code.
name: Planner
tools: ['web/fetch', 'search/codebase', 'search/usages']
model: ['Claude Opus 4.5', 'GPT-5.2']
handoffs:
  - label: Implement Plan
    agent: agent
    prompt: Implement the plan outlined above.
    send: false
---
```

### model field array gotcha (CLI vs VS Code)

The `model` field accepts an array of model names in VS Code, JetBrains, Eclipse, and Xcode (tried in priority order). The Copilot CLI rejects array syntax for `model`; this is a known incompatibility between the CLI and VS Code Copilot Chat for the same `.agent.md` file. A portable agent definition that must run in the CLI should use a single-string `model` (or omit it). Source: https://github.com/github/copilot-cli/issues/2133 (accessed 2026-06-26). The cloud-agent reference also notes `model` and `target` apply specifically to VS Code, JetBrains, Eclipse, and Xcode. Source: https://docs.github.com/en/copilot/reference/custom-agents-configuration (accessed 2026-06-26)

### Surface differences for custom agents

- `mcp-servers` and `metadata` are not used by VS Code/IDE agents; they are for GitHub Copilot (cloud) targets. Source: https://docs.github.com/en/copilot/reference/custom-agents-configuration (accessed 2026-06-26)
- `argument-hint` and `handoffs` from VS Code/IDE agents are not supported by the cloud agent on github.com. Source: https://docs.github.com/en/copilot/reference/custom-agents-configuration (accessed 2026-06-26)
- `model` as an array is VS Code/JetBrains/Eclipse/Xcode only; the CLI rejects arrays (see gotcha above).

## 5. Detection signal (Copilot CLI install)

Primary signal: the directory resolved as `process.env.COPILOT_HOME ?? ~/.copilot/`. The standalone Copilot CLI creates and uses `~/.copilot/` (`$HOME\.copilot\` on Windows) for all config/state, overridable via the `COPILOT_HOME` environment variable. A robust detector should resolve `COPILOT_HOME` first, then fall back to `~/.copilot/`. Source: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference (accessed 2026-06-26)

Files/dirs inside `~/.copilot/` (per the official config-dir reference):

- `config.json` (managed app state: auth, plugins, trusted directories)
- `settings.json` (primary user preferences)
- `copilot-instructions.md` (personal global instructions)
- `mcp-config.json` (user-level MCP servers)
- `lsp-config.json`, `permissions-config.json`
- `session-store.db` (SQLite)
- subdirectories: `agents/`, `skills/`, `instructions/`, `extensions/`, `installed-plugins/`, `plugin-data/`, `hooks/`, `ide/`, `logs/`, `session-state/`, `mcp-oauth-config/`, `mcp-secrets/`

Source: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference (accessed 2026-06-26)

Strongest corroborating in-directory files for a detector: `mcp-config.json`, `config.json`, `settings.json`, `session-store.db`. UNCERTAIN: the exact file set varies by CLI version (earlier versions stored settings and state together in `config.json` before `settings.json` was split out); `~/.copilot/` itself plus `mcp-config.json` are the most stable signals. Sources: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers (accessed 2026-06-26) and third-party https://inventivehq.com/knowledge-base/copilot/where-configuration-files-are-stored (accessed 2026-06-26).

Do NOT use `~/.config/github-copilot/` as the standalone-CLI signal. That path is the IDE/editor Copilot plugin location (for example `~/.config/github-copilot/apps.json`, and the JetBrains `intellij/` global-instructions subfolder), NOT the standalone CLI. The standalone CLI uses `~/.copilot/` exclusively. UNCERTAIN: `~/.config/github-copilot/` was confirmed via JetBrains global-instructions docs and a third-party KB rather than a single canonical page, so treat its presence as a signal of the editor extension / legacy `gh copilot`, not the CLI. Sources: https://docs.github.com/en/copilot/how-tos/configure-custom-instructions-in-your-ide/add-repository-instructions-in-your-ide (accessed 2026-06-26) and https://inventivehq.com/knowledge-base/copilot/where-configuration-files-are-stored (accessed 2026-06-26).

### Install / package facts

- npm package: `@github/copilot`; install `npm install -g @github/copilot`; binary `copilot`; prereq Node.js 22+ (also installable via Homebrew, WinGet, or install script). Sources: https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli (accessed 2026-06-26) and https://www.npmjs.com/package/@github/copilot (accessed 2026-06-26)
- This is distinct from the legacy `gh copilot` gh-extension, which is not the standalone CLI and does not use `~/.copilot/`.

## Cross-surface quick reference

| Surface                   | Instructions                                                                                         | Skills                                                                                                | MCP key + path                                    | Custom agents                                                                    | Home signal                        |
| ------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------- |
| VS Code                   | `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md` (`applyTo`), `AGENTS.md` | `.github/skills` / `.claude/skills` / `.agents/skills`; user `~/.copilot/skills` / `~/.agents/skills` | `servers` in `.vscode/mcp.json` + user `mcp.json` | `.github/agents/*.agent.md` (model array OK)                                     | n/a                                |
| Coding agent (github.com) | same repo files; `excludeAgent: cloud-agent` to scope out                                            | same skill paths (cloud agent)                                                                        | `mcpServers` via repo Settings UI                 | `.github/agents/*.agent.md` (no `handoffs`/`argument-hint`)                      | n/a                                |
| Copilot CLI               | same repo files + `~/.copilot/copilot-instructions.md` + `COPILOT_CUSTOM_INSTRUCTIONS_DIRS`          | same paths incl. `~/.copilot/skills`                                                                  | `mcpServers` in `~/.copilot/mcp-config.json`      | `.github/agents/*.agent.md` + `~/.copilot/agents/` (model must be single string) | `~/.copilot/` (or `$COPILOT_HOME`) |
