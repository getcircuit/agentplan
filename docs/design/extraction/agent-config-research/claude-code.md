# Claude Code: subagent configuration and enablement

Research question: is a standalone `.claude/agents/<name>.md` file enough for a subagent
to work, or does Claude Code also require a config/registration entry (settings.json or
elsewhere)?

Source: official docs, "Create custom subagents" — https://code.claude.com/docs/en/sub-agents
Accessed: 2026-06-27

## Verdict

**The file alone is sufficient.** Materializing only `.claude/agents/<name>.md` (with valid
`name` + `description` frontmatter) fully registers and enables the subagent. There is no
enablement, registration, or allowlist entry required in `settings.json` or anywhere else.
Subagents are enabled-by-default once the file is discovered. settings.json is only used for
the opposite direction — to _restrict_ or _deny_ subagents, or to set an optional session
default agent. Nothing in settings.json is needed to _turn one on_.

One operational caveat: a file edited/created directly on disk loads at session start, so a
running session must be restarted to pick it up. Files created through the `/agents`
interface take effect immediately. This is a load-timing detail, not a registration step.

## 1. DEFINITION — file form vs config form

Subagents are Markdown files with YAML frontmatter. The body is the system prompt. From the
docs: "Subagents are defined in Markdown files with YAML frontmatter."

There is no settings.json form that _defines_ a subagent's prompt/tools/model. The
alternatives to the on-disk markdown file are not settings.json entries:

| Form                | Where                                                                                               | Notes                                                        |
| :------------------ | :-------------------------------------------------------------------------------------------------- | :----------------------------------------------------------- |
| Markdown file       | `.claude/agents/` (project), `~/.claude/agents/` (user), managed-settings dir, plugin `agents/` dir | The canonical form.                                          |
| `--agents` CLI flag | JSON passed at launch                                                                               | Session-only, not saved to disk. Same fields as frontmatter. |
| Managed settings    | markdown files in `.claude/agents/` inside the managed-settings directory                           | Org-deployed; same markdown format.                          |

So: the definition is a **file** (markdown on disk, or transient JSON via `--agents`). There
is no "register this agent" block inside `settings.json`. The `agent` key in settings.json
is not a definition — it only names an already-defined agent as the session default (see §3).

Required frontmatter: only `name` and `description`. Everything else (`tools`,
`disallowedTools`, `model`, `permissionMode`, `skills`, `mcpServers`, `hooks`, `memory`,
`color`, etc.) is optional.

## 2. Is the file SUFFICIENT, or is enablement needed?

Sufficient. Subagents are **enabled by default** the moment the file is discovered. Claude
Code scans `.claude/agents/` and `~/.claude/agents/` recursively at session start and
registers what it finds; identity comes solely from the `name` frontmatter field.

This is unlike MCP servers (which can require `enabledMcpjsonServers` / explicit enablement).
There is no `enabledAgents` allowlist, no disabled-by-default state, and no per-project
"enable" toggle. The docs describe settings.json involvement only as restriction:

- "Built-in subagents are always registered in interactive sessions." To restrict them you
  add `Agent(Name)` to `permissions.deny`, or deny the `Agent` tool entirely.
- To disable a _custom_ subagent: `{"permissions": {"deny": ["Agent(my-custom-agent)"]}}` or
  the `--disallowedTools "Agent(...)"` CLI flag.

Both of those are opt-out, not opt-in. Absent any deny rule, a discovered file is live.

## 3. USAGE — how a subagent is invoked, and config dependence

Invocation does not depend on any config beyond the file:

- **Automatic delegation**: Claude reads the `description` field and delegates when a task
  matches. "use proactively" phrasing encourages it.
- **Natural language**: name the subagent in the prompt ("Use the test-runner subagent...").
- **@-mention**: `@agent-<name>` (or pick from typeahead) guarantees that subagent runs for
  one task.
- **Agent/Task tool**: Claude spawns subagents via the Agent tool (renamed from Task in
  v2.1.63; `Task(...)` still aliases).
- **Session-wide**: `claude --agent <name>` or `{"agent": "<name>"}` in `.claude/settings.json`
  runs the whole session as that agent. This is optional and only sets a default — it is not
  required for the subagent to be available for delegation/@-mention.

Availability is gated only by deny rules / tool restrictions, never by a positive enable
entry. A freshly materialized file with no settings.json changes is immediately delegatable
and @-mentionable (after the session-start load).

## 4. KEY QUESTION — does a tool that writes ONLY the file leave anything missing?

Nothing is missing. A tool that materializes `.claude/agents/<name>.md` and never touches
settings.json produces a fully working, enabled, discoverable, invocable subagent. The file
is the registration. settings.json is needed only if you want to _deny/restrict_ an agent or
set a session-default agent — neither is required for normal operation.

Practical notes for such a tool:

- Ensure valid YAML frontmatter with `name` (lowercase + hyphens, unique across the scope
  tree) and `description`. Those two are the only hard requirements.
- The subagent loads at session start; a direct-on-disk write needs a session restart to
  appear (files written via `/agents` are immediate). If the tool writes files outside the
  `/agents` flow, callers should restart the session.
- Name collisions within one scope are silently resolved (one kept, one discarded), so keep
  `name` unique.
