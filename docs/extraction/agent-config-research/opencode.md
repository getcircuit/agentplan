# OpenCode: agent / subagent configuration

**Sources** (accessed 2026-06-27):

- https://opencode.ai/docs/agents/ (incl. the `#usage` section)
- https://opencode.ai/docs/config/
- Authoritative raw source, English, dev branch: `packages/web/src/content/docs/agents.mdx` in `github.com/sst/opencode` (fetched via GitHub API, 2026-06-27). Used to settle the singular-vs-plural directory question, which the rendered-page summarizer kept normalizing.

## TL;DR

- **File vs config: both work, either alone is enough.** OpenCode supports two equivalent definition forms: a standalone markdown file _or_ an `agent` entry in `opencode.json`. The docs: "Agents can be configured in two ways" (JSON, Markdown). The markdown file carries the same fields in YAML frontmatter that the JSON block carries as keys.
- **Is the file alone sufficient? YES.** A standalone `.opencode/agents/<name>.md` (or `~/.config/opencode/agents/<name>.md`) is discovered and usable with no `opencode.json` `agent` entry, no separate enablement flag, and no registry step. "The markdown file name becomes the agent name." There is no second "register it" action.
- **Verdict for a tool that materializes only files:** Sufficient. Dropping the markdown file into the agents directory fully creates a working agent. The one caveat is `mode`: if frontmatter omits `mode`, it defaults to `all` (selectable as a primary _and_ available as a subagent), which is broader than most subagent use cases intend. If you want it strictly as a subagent (so it does not appear in the Tab primary cycle), set `mode: subagent` in the file's frontmatter. That is a field _inside the same file_, not a separate config-file entry.

## 1. Definition forms

> "Agents can be configured in two ways:" (## Configure)

### a. `opencode.json` `agent` key (verbatim)

```json title="opencode.json"
{
  "$schema": "https://opencode.ai/config.json",
  "agent": {
    "build": {
      "mode": "primary",
      "model": "anthropic/claude-sonnet-4-20250514",
      "prompt": "{file:./prompts/build.txt}",
      "permission": {
        "edit": "allow",
        "bash": "allow"
      }
    },
    "plan": {
      "mode": "primary",
      "model": "anthropic/claude-haiku-4-20250514",
      "permission": {
        "edit": "deny",
        "bash": "deny"
      }
    },
    "code-reviewer": {
      "description": "Reviews code for best practices and potential issues",
      "mode": "subagent",
      "model": "anthropic/claude-sonnet-4-20250514",
      "prompt": "You are a code reviewer. Focus on security, performance, and maintainability.",
      "permission": {
        "edit": "deny"
      }
    }
  }
}
```

### b. Standalone markdown file (verbatim)

> "You can also define agents using markdown files. Place them in:
>
> - Global: `~/.config/opencode/agents/`
> - Per-project: `.opencode/agents/`"

```markdown title="~/.config/opencode/agents/review.md"
---
description: Reviews code for quality and best practices
mode: subagent
model: anthropic/claude-sonnet-4-20250514
temperature: 0.1
permission:
  edit: deny
  bash: deny
---

You are in code review mode. Focus on:
...
```

> "The markdown file name becomes the agent name. For example, `review.md` creates a `review` agent."

### Singular vs plural directory

**Current docs use PLURAL `agents/` everywhere** — both global and per-project, in every code sample (`~/.config/opencode/agents/`, `.opencode/agents/`). Confirmed against the raw dev-branch source on 2026-06-27, not just the rendered page. Singular `agent/` does not appear in the current agents doc. (Older OpenCode releases historically accepted singular `agent/`; agentplan should treat current docs as authoritative and emit **`agents/`**.)

Note the asymmetry: the markdown **directory** is plural (`agents/`), but the **JSON config key** is singular (`"agent"`).

## 2. What the `agent` config block / frontmatter controls

The same field set is available in both the JSON block and the markdown frontmatter:

| Field         | Meaning                                                                                                                                                                                                                                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description` | **Required.** "a brief description of what the agent does and when to use it." Drives automatic subagent selection.                                                                                                                                                                                                                     |
| `mode`        | `primary` \| `subagent` \| `all`. "If no `mode` is specified, it defaults to `all`." Determines how the agent can be used (Tab-selectable primary, @-mentionable subagent, or both).                                                                                                                                                    |
| `model`       | Overrides the model. Unspecified: primary agents use the globally configured model; subagents inherit the invoking primary's model.                                                                                                                                                                                                     |
| `prompt`      | System prompt. JSON uses `{file:./prompts/x.txt}` (path relative to the config file); markdown uses the body below the frontmatter.                                                                                                                                                                                                     |
| `temperature` | 0.0–1.0 randomness. Unspecified: model-specific default (≈0, 0.55 for Qwen).                                                                                                                                                                                                                                                            |
| `top_p`       | Alternative diversity control, 0.0–1.0.                                                                                                                                                                                                                                                                                                 |
| `steps`       | Max agentic iterations before forced text-only response. (Legacy `maxSteps` deprecated.)                                                                                                                                                                                                                                                |
| `permission`  | Per-tool gating: `ask` \| `allow` \| `deny`, with glob/bash-pattern granularity. Keys: `read`, `edit`, `glob`, `grep`, `list`, `bash`, `task`, `external_directory`, `todowrite`, `webfetch`, `websearch`, `lsp`, `skill`, `question`, `doom_loop`. `permission.task` controls which subagents this agent may invoke via the Task tool. |
| `tools`       | **Deprecated** — "Prefer the agent's `permission` field." `true`/`false` per tool maps to `{"*":"allow"}`/`{"*":"deny"}`.                                                                                                                                                                                                               |
| `disable`     | `true` disables the agent entirely.                                                                                                                                                                                                                                                                                                     |
| `hidden`      | `true` hides a subagent from the `@` autocomplete menu (still invokable via Task tool). Only applies to `mode: subagent`.                                                                                                                                                                                                               |
| `color`       | UI appearance (hex or theme color).                                                                                                                                                                                                                                                                                                     |
| _additional_  | Any other keys pass through to the provider as model options (e.g. `reasoningEffort`, `textVerbosity`).                                                                                                                                                                                                                                 |

**What the config block controls that a bare file does NOT:** nothing structural — the bare markdown file carries all of these fields in its YAML frontmatter. The JSON `agent` block and the markdown frontmatter are two encodings of the same option set. There is no capability available only via `opencode.json`.

## 3. Usage (`#usage`, verbatim)

> "1. For primary agents, use the **Tab** key to cycle through them during a session. You can also use your configured `switch_agent` keybind.
>
> 2. Subagents can be invoked:
>    - **Automatically** by primary agents for specialized tasks based on their descriptions.
>    - Manually by **@ mentioning** a subagent in your message. For example.
>      ```
>      @general help me search for this function
>      ```
> 3. **Navigation between sessions**: When subagents create child sessions, use `session_child_first` ... to enter the first child session from the parent."

So the three invocation paths are: **Tab** (cycle primary agents), **@mention** (manually invoke a subagent), and **automatic** invocation by a primary agent via the Task tool (subagents only).

### Does availability depend on config beyond the definition file?

Only via fields that themselves live inside the definition (file or JSON):

- `mode` gates _which_ invocation paths apply. `primary` → Tab-selectable, not @-mentionable as a subagent. `subagent` → @-mentionable / Task-invokable, not in the Tab cycle. `all` (default) → both.
- `disable: true` removes the agent entirely.
- `hidden: true` removes a subagent from `@` autocomplete (still Task-invokable).
- `permission.task` on the _calling_ agent can deny invoking a given subagent via the Task tool. Note: "Users can always invoke any subagent directly via the `@` autocomplete menu, even if the agent's task permissions would deny it."

None of these require a _separate_ file. They are all expressible in the agent's own frontmatter.

## 4. The key question — is materializing only the file enough?

**Yes, fully.** If a tool writes only `.opencode/agents/<name>.md` (or the global `~/.config/opencode/agents/<name>.md`) and never touches `opencode.json`:

- The agent **is discovered** — OpenCode loads agents from those directories; the filename is the agent name. No registry/enablement entry exists or is needed.
- The agent **is usable** — invokable per its `mode`.
- **Nothing is missing**, with one behavioral nuance: if the frontmatter omits `mode`, it defaults to **`all`**, meaning the agent shows up in the primary Tab cycle _and_ is @-mentionable as a subagent. For a tool that wants a pure subagent, that default is too broad — write `mode: subagent` in the file's frontmatter to keep it out of the Tab cycle. Likewise `description` is documented as **required**, so the materialized file must include it (drives auto-selection). Both are fields in the same file; neither implies an `opencode.json` entry.

So: file-only materialization is sufficient. The only thing a tool must get right is the frontmatter content (especially `mode` and `description`), not a second config-file write. `opencode.json` `agent` entries are an _alternative_ place to define/override agents, plus the only place to layer cross-agent concerns like a calling agent's `permission.task` — not a prerequisite for a file-defined agent to work.
