# OpenCode subagent convention

Research snapshot for agentplan's subagent extraction/emission. All claims below are
quoted or paraphrased from the official OpenCode docs (`opencode.ai`), verified by
fetching the raw markdown source on 2026-06-26. Where a third-party source disagrees
with the official docs, the official docs win and the disagreement is flagged.

Sources:

- Agents reference: https://opencode.ai/docs/agents/ (raw: https://opencode.ai/docs/agents.md) — fetched 2026-06-26
- Skills reference: https://opencode.ai/docs/skills/ (raw: https://opencode.ai/docs/skills.md) — fetched 2026-06-26
- Permissions reference: https://opencode.ai/docs/permissions/ — fetched 2026-06-26

## 1. Canonical directory (plural vs singular)

Canonical and current is the **plural** form. The official agents doc lists, verbatim:

```
- Global: `~/.config/opencode/agents/`
- Per-project: `.opencode/agents/`
```

All markdown examples in the doc are titled `~/.config/opencode/agents/review.md`,
`~/.config/opencode/agents/docs-writer.md`, etc. So:

- Project agents: `.opencode/agents/` (plural)
- Global agents: `~/.config/opencode/agents/` (plural)

Caveat on the singular form: a web search summary (DeepWiki, third-party) claimed the
loader also accepts the singular `.opencode/agent/` "for backwards compatibility." The
official docs do not document a singular markdown agents directory. The only place
`agent` (singular) appears in the official docs is the **`agent` key inside
`opencode.json`** config (e.g. `"agent": { "plan": { ... } }`), which is a JSON config
namespace, not a filesystem directory. Treat singular-directory support as **unconfirmed
/ undocumented**. agentplan should emit to the documented plural `.opencode/agents/`.

## 2. Identity from filename

Confirmed: identity comes from the **filename**, not a frontmatter `name` field. Verbatim:

> The markdown file name becomes the agent name. For example, `review.md` creates a
> `review` agent.

There is no `name` frontmatter field documented. The generator must name the file after
the desired agent id (e.g. `code-reviewer.md` -> agent `code-reviewer`).

## 3. tools (deprecated) vs permission (current)

The current capability-restriction mechanism is the **`permission`** field. The legacy
`tools` field is explicitly deprecated. Verbatim from the "Tools (deprecated)" section:

> `tools` is **deprecated**. Prefer the agent's `permission` field for new configs,
> updates and more fine-grained control.

agentplan should emit restricted agents using `permission`, not `tools`.

### Current shape: `permission` (markdown frontmatter)

Each permission key accepts a shorthand action: `"ask"`, `"allow"`, or `"deny"`.
A subset of keys (`read`, `edit`, `glob`, `grep`, `list`, `bash`, `task`,
`external_directory`, `lsp`, `skill`) also accept an object mapping a glob/pattern to an
action for fine-grained control. The remaining keys accept the shorthand only.

Minimal example (from docs):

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
```

Fine-grained example (from docs):

```yaml
---
description: Code review without edits
mode: subagent
permission:
  edit: deny
  bash:
    "*": ask
    "git diff": allow
    "git log*": allow
    "grep *": allow
  webfetch: deny
---
```

Permission keys and the tools they gate (full table, verbatim):

| Key                  | Tools it gates                                                   |
| -------------------- | ---------------------------------------------------------------- |
| `read`               | `read`                                                           |
| `edit`               | `write`, `edit`, `apply_patch`                                   |
| `glob`               | `glob`                                                           |
| `grep`               | `grep`                                                           |
| `list`               | `list`                                                           |
| `bash`               | `bash`                                                           |
| `task`               | `task`                                                           |
| `external_directory` | Any tool that reads or writes files outside the project worktree |
| `todowrite`          | `todowrite`, `todoread`                                          |
| `webfetch`           | `webfetch`                                                       |
| `websearch`          | `websearch`                                                      |
| `lsp`                | `lsp`                                                            |
| `skill`              | `skill`                                                          |
| `question`           | `question`                                                       |
| `doom_loop`          | Recovery prompts when an agent appears stuck                     |

Permission keys are matched as wildcard patterns against the underlying tool name, so the
same syntax works for built-ins, custom tools, and MCP tools. Example from docs:
`"mymcp_*": "deny"` denies every tool from an MCP server; `"mymcp_search": "ask"` targets
one.

### Legacy shape: `tools` (deprecated, JSON config form documented)

Documented only in the `opencode.json` config form (boolean enable/disable, with
wildcards). `true` is equivalent to `{"*": "allow"}` and `false` to `{"*": "deny"}`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "agent": {
    "readonly": {
      "tools": {
        "mymcp_*": false,
        "write": false,
        "edit": false
      }
    }
  }
}
```

A web search summary indicated the markdown frontmatter form of `tools` is a flat
`tool: true|false` map (e.g. `tools:\n  write: false`). This matches the legacy semantics
but is the deprecated path. Do not emit it for new restricted agents.

## 4. Shared / cross-harness agent directories

No. OpenCode does **not** document reading agents from any shared directory such as
`.claude/agents`, `~/.claude/agents`, `.agents/agents`, or `.agents/`. Agent discovery is
limited to the two OpenCode-owned plural directories in section 1.

Important asymmetry: the shared-directory fallback exists for **skills**, not agents.
The skills doc lists these scan locations (cwd walked up to the git worktree for project
paths):

1. `.opencode/skills/<name>/SKILL.md`
2. `~/.config/opencode/skills/<name>/SKILL.md`
3. `.claude/skills/<name>/SKILL.md`
4. `~/.claude/skills/<name>/SKILL.md`
5. `.agents/skills/<name>/SKILL.md`
6. `~/.agents/skills/<name>/SKILL.md`

So OpenCode reads `.agents/skills` and `.claude/skills` for SKILLS, but there is no
equivalent cross-harness fallback for AGENTS. agentplan must place OpenCode subagents in
`.opencode/agents/` (or the global equivalent); it cannot rely on a shared `.agents/`
agents directory the way it can for skills.

## 5. mode and other restricting/visibility fields

### mode

Verbatim:

> The `mode` option can be set to `primary`, `subagent`, or `all`. If no `mode` is
> specified, it defaults to `all`.

- `primary` — top-level agent the user selects directly.
- `subagent` — invoked by another agent via the Task tool (the subagent case).
- `all` — usable as both (default).

For agentplan-emitted subagents, set `mode: subagent`.

### Other documented frontmatter / config fields

Confirmed fields appearing in the agents doc:

- `description` (required)
- `mode` (`primary` | `subagent` | `all`, default `all`)
- `model` (format `provider/model-id`; subagents inherit the invoking primary agent's
  model when omitted)
- `temperature`
- `permission` (current capability mechanism — section 3)
- `tools` (deprecated — section 3)
- `steps` (max iteration steps; the older `maxSteps` is deprecated, use `steps`)
- `disable`
- `hidden` — only applies to `mode: subagent`; affects user visibility in the
  autocomplete menu only. Hidden agents can still be invoked by the model via the Task
  tool if permissions allow.
- `prompt` (the markdown body is the system prompt; a `prompt` file reference is also
  supported)
- plus pass-through provider options (anything else is forwarded to the provider as model
  options, e.g. OpenAI `reasoningEffort`).

Subagent-invocation gating: setting the `task` permission to `deny` for a subagent
removes it from the Task tool description entirely, so the model will not attempt to
invoke it. This is the mechanism that fully hides a subagent from orchestration (distinct
from `hidden`, which only affects the autocomplete menu).

## Summary for the generator

- Emit to `.opencode/agents/<id>.md` (plural). Global equivalent: `~/.config/opencode/agents/<id>.md`.
- Identity = filename. No `name` frontmatter.
- Restrict capability with `permission` (shorthand `ask|allow|deny`, or pattern->action
  objects for the fine-grained keys). Do not use the deprecated `tools` field.
- Set `mode: subagent` for subagents.
- Do NOT rely on any shared `.agents/` or `.claude/` agents directory — that fallback
  exists for skills only.
