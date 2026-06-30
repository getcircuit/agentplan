# Subagent conventions: GitHub Copilot, Gemini CLI, Pi

Extraction date: 2026-06-26. All citations carry the URL and that date. Where a claim
could not be confirmed from an official or primary source, it is labelled UNCERTAIN.
No em dashes used.

This document captures, for each harness: the subagent directory and file format, the
frontmatter fields and which ones restrict capability, the identity rule (filename vs
frontmatter name), whether any shared or cross directory is read, and whether discovery
is recursive.

---

## GitHub Copilot (custom agents)

### Directory and file format

- Directory: `.github/agents/` at the repository level. Organization or enterprise level
  agents live in an `agents/` directory in the designated config repo.
- File suffix: `.agent.md`. The docs also accept plain `.md`; for deduplication the name
  used is the filename minus `.md` or `.agent.md`. Treat `.agent.md` as the canonical,
  recommended suffix.
- Format: Markdown with YAML frontmatter; the body is the agent prompt (max 30,000
  characters).

### Frontmatter fields and which restrict capability

| Field                      | Restricts?   | Notes                                                                                                                                                                                          |
| -------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                     | no           | Optional display name and identifier.                                                                                                                                                          |
| `description`              | no           | Required.                                                                                                                                                                                      |
| `tools`                    | YES          | List of allowed tools. If omitted, the agent gets all available tools (built-in and MCP). If a list is given, the agent can only use those tools.                                              |
| `mcp-servers`              | YES (scopes) | MCP server configuration; tools referenced with namespacing such as `custom-mcp/tool-1`.                                                                                                       |
| `model`                    | no (selects) | Selects the model. Can be a single string or a string array of fallbacks, for example `['Claude Opus 4.5', 'GPT-5.2']`; the system tries them in order. Entry format is `Model Name (vendor)`. |
| `target`                   | scopes       | `vscode` or `github-copilot`; controls where the agent is available.                                                                                                                           |
| `disable-model-invocation` | behavior     | Whether the model can auto-invoke the agent.                                                                                                                                                   |
| `user-invocable`           | behavior     | Whether a user can invoke it directly.                                                                                                                                                         |
| `mcp-servers`              | YES          | (See above.)                                                                                                                                                                                   |
| `metadata`                 | no           | Free-form.                                                                                                                                                                                     |
| `handoffs`                 | behavior     | Defines handoff targets (target agent, button label, optional prompt).                                                                                                                         |
| `infer`                    | retired      | Listed as retired.                                                                                                                                                                             |

Capability-restricting fields: `tools` (allowlist), `mcp-servers` (which MCP tools are
available), and `target` (where the agent runs). `model` selects rather than restricts.

### Identity rule

Filename-derived by default. If `name` is omitted, the identifier and default display
name come from the filename without the `.md` or `.agent.md` suffix. When `name` is
present it provides the display name; the filename (minus suffix) is what is used for
deduplication across hierarchy levels, with the lowest level winning.

### Shared or cross directory

No. The docs describe only `.github/agents/` (repo) and the org/enterprise `agents/`
directory. There is no documented reading of `.claude/agents`, `.agents/agents`, or any
other harness directory.

### Recursive scan

UNCERTAIN. The reference docs do not state recursive subdirectory scanning. Treat as
flat (`.github/agents/*.agent.md`) unless confirmed otherwise.

### Citations

- About custom agents, https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-custom-agents (2026-06-26)
- Creating custom agents, https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/create-custom-agents (2026-06-26)
- Custom agents configuration reference, https://docs.github.com/en/copilot/reference/custom-agents-configuration (2026-06-26)
- Custom Agent Developer Guide (Copilot Academy), https://copilot-academy.github.io/workshops/copilot-customization/custom_agent_developer_guide (2026-06-26)

---

## Gemini CLI (subagents)

### Directory and file format

- Project level: `.gemini/agents/*.md` (team shared, committed with the repo).
- User level: `~/.gemini/agents/*.md` (personal).
- Format: Markdown that MUST start with YAML frontmatter enclosed in triple dashes
  (`---`). The Markdown body becomes the subagent system prompt.

### Frontmatter fields and which restrict capability

| Field          | Restricts?   | Notes                                                                                                                                                                                                                                                                      |
| -------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`         | no           | Required. Slug used as the tool name for the agent (identity).                                                                                                                                                                                                             |
| `description`  | no           | Required.                                                                                                                                                                                                                                                                  |
| `kind`         | scopes       | Optional, `local` or `remote`.                                                                                                                                                                                                                                             |
| `tools`        | YES          | Array of allowed tool names. Supports wildcards: `*` (all built-in and discovered tools), `mcp_*` (all MCP server tools), `mcp_<server>_*` (one server). Omitting it inherits all tools. Main-agent tool grants do NOT flow to subagents; each subagent must list its own. |
| `mcpServers`   | YES          | Inline MCP server definitions isolated to that agent. (Note the camelCase here, distinct from Copilot's `mcp-servers`.)                                                                                                                                                    |
| `model`        | no (selects) | Single string. Overrides the session model; defaults to `inherit`.                                                                                                                                                                                                         |
| `temperature`  | behavior     | 0.0 to 2.0, default 1.                                                                                                                                                                                                                                                     |
| `max_turns`    | limit        | Conversation turn limit, default 30.                                                                                                                                                                                                                                       |
| `timeout_mins` | limit        | Execution time ceiling, default 10.                                                                                                                                                                                                                                        |

Capability-restricting fields: `tools` (per-subagent allowlist, no inheritance from the
main agent) and `mcpServers` (isolated MCP scope). `model` selects.

### Identity rule

Frontmatter `name`. The `name` field is the unique slug used as the tool name for the
agent, not the filename. This is the opposite of Copilot and Pi, which default to the
filename.

### Shared or cross directory

No. Only `.gemini/agents/` (project) and `~/.gemini/agents/` (user) are documented. No
reading of `.claude/agents` or other harness directories.

### Recursive scan

UNCERTAIN, likely flat. The docs use the glob `.gemini/agents/*.md` (single `*`, not
`**`), which points to a flat scan of that one directory. No recursion is documented.

### Citations

- Subagents, Gemini CLI docs, https://geminicli.com/docs/core/subagents/ (2026-06-26)
- subagents.md source, https://github.com/google-gemini/gemini-cli/blob/main/docs/core/subagents.md (2026-06-26)
- Subagents have arrived (Google Developers Blog), https://developers.googleblog.com/subagents-have-arrived-in-gemini-cli/ (2026-06-26)

---

## Pi (pi-subagents extension)

Pi (the Pi Coding Agent by Mario Zechner / Earendil, npm `@mariozechner/pi-coding-agent`
or `@earendil-works/pi-coding-agent`) ships no built-in subagents; multi-agent support is
an extension. There are MULTIPLE community forks named `pi-subagents` with DIVERGENT
conventions. The canonical reference here is `tintinweb/pi-subagents` ("Sub-agents for pi
with Claude Code look and feel, parallel execution, custom agent types"), because it is
the fork that matches the description in this task. Details below are read directly from
its source (`src/custom-agents.ts`), not just prose docs.

IMPORTANT FORK DIVERGENCE: other forks differ. For example, a separate fork's docs
describe reading legacy `.agents/**/*.md` recursively with an `agentScope: user | project
| both` field and `.pi/agents/` winning name collisions. `tintinweb/pi-subagents` does
NOT do this. If agentplan must support a specific fork, pin the fork; do not assume one
shared convention across all `pi-subagents` packages.

### Directory and file format (tintinweb/pi-subagents)

From `src/custom-agents.ts` header and `loadFromDir`:

- Project level: `<cwd>/.pi/agents/*.md`.
- Global level: `$PI_CODING_AGENT_DIR/agents/*.md` (default `~/.pi/agent/agents/*.md`).
- Format: Markdown with YAML frontmatter; the body is the agent prompt.
- Discovery is `readdirSync(dir).filter(f => f.endsWith(".md"))`, a FLAT scan. No
  recursion.

Precedence: global loads first (lower priority), then project overwrites by name
(higher priority). Project agents override global agents of the same name, and any name
may override built-in defaults such as `Explore`.

### Frontmatter fields and which restrict capability (tintinweb)

| Field                                                                      | Restricts?                  | Notes                                                                                                                                                                                            |
| -------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `display_name`                                                             | no                          | UI-only label. Identity is still the filename.                                                                                                                                                   |
| `description`                                                              | no                          | Defaults to the agent name if omitted.                                                                                                                                                           |
| `tools`                                                                    | YES                         | Allowlist. Built-in names, `*` / `all` (all built-ins), `none`, or `ext:<extension>` selectors. With `tools:` present and only `ext:` entries, zero built-ins are granted (use `*` to get them). |
| `disallowed_tools`                                                         | YES                         | CSV denylist applied after `extensions:`; "exclude wins" even if an extension provides the tool.                                                                                                 |
| `extensions` (alias `inherit_extensions`)                                  | YES                         | Which extensions load: `true` (inherit all), `false`, or an explicit list, including `["*", "/path"]`. Gates MCP and other extension tools.                                                      |
| `exclude_extensions`                                                       | YES                         | Denylist applied after `extensions:`.                                                                                                                                                            |
| `isolated`                                                                 | YES                         | Hermetic specialist mode: forces `extensions: false` plus `skills: false` and drops `ext:` selectors.                                                                                            |
| `model`                                                                    | no (selects, authoritative) | `provider/modelId` or a fuzzy name. Frontmatter is authoritative and cannot be overridden by the caller.                                                                                         |
| `isolation`                                                                | scopes FS                   | `"worktree"` for filesystem sandboxing (separate from tool capability).                                                                                                                          |
| `thinking`                                                                 | behavior                    | off / minimal / low / medium / high / xhigh.                                                                                                                                                     |
| `max_turns`                                                                | limit                       | Agentic turn limit; `0` or omitted means unlimited.                                                                                                                                              |
| `memory`, `prompt_mode`, `inherit_context`, `run_in_background`, `enabled` | no                          | Behavior, not capability restriction.                                                                                                                                                            |

Capability-restricting fields: `tools`, `disallowed_tools`, `extensions`,
`exclude_extensions`, and `isolated`. `model` selects (and is authoritative over the
caller).

### Identity rule (tintinweb)

Filename. Source: `const name = basename(file, ".md")` and `agents.set(name, { name, ...
})`. The `.md` filename is the canonical agent type name; `display_name` is a UI-only
label and does not change identity.

### Shared or cross directory (tintinweb)

No shared or legacy directory. It reads only `.pi/agents/` (project) and
`$PI_CODING_AGENT_DIR/agents/` (global). It does NOT read `.agents/`, `.agents/agents/`,
or `.claude/agents/`. (The legacy `.agents/**` behavior belongs to a different fork; see
the fork divergence note above.)

### Recursive scan (tintinweb)

No. `readdirSync` on the single directory, filtered to `*.md`. Flat only.

### Extension signal / load path

The extension registers via Pi's standard extension loading mechanism. Its RPC layer
emits a `subagents:ready` signal once handlers are available; other extensions listen for
that and call RPC methods (events emitted via `pi.events.emit()`). Cross-extension wiring
lives in `src/cross-extension-rpc.ts`. UNCERTAIN on the exact public event contract
beyond `subagents:ready`; confirm against `src/cross-extension-rpc.ts` if agentplan needs
to hook it.

### Citations

- tintinweb/pi-subagents repo (default branch `master`), https://github.com/tintinweb/pi-subagents (2026-06-26)
- tintinweb/pi-subagents discovery source `src/custom-agents.ts`, read via GitHub API, https://github.com/tintinweb/pi-subagents/blob/master/src/custom-agents.ts (2026-06-26)
- pi-subagents on npm (fork index, divergent docs), https://www.npmjs.com/package/pi-subagents (2026-06-26)
- nicobailon/pi-subagents (divergent fork, legacy `.agents` + `agentScope`), https://github.com/nicobailon/pi-subagents (2026-06-26)
- Pi coding agent overview, https://pi.dev/ and https://github.com/earendil-works/pi (2026-06-26)
