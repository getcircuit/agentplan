# Cursor: Custom Agents / Subagents Configuration

Research question: when a tool materializes only `.cursor/agents/<name>.md`, is the
subagent fully usable, or is enablement UI-only so the file is not enough?

Sources (accessed 2026-06-27):

- https://cursor.com/docs/subagents
- https://cursor.com/docs/subagents.md
- https://cursor.com/changelog/2-4 (Cursor 2.4: Subagents)
- https://cursor.com/changelog/customize (Customize page, 2026-06-22)
- https://docs.cursor.com/chat/custom-modes (custom modes)

## 1. Definition: file form vs config-file form vs UI registry

Subagents are **file-based**. A subagent is a markdown file with YAML frontmatter
(`name`, `description`, then the prompt body). Cursor discovers them from:

- Project: `.cursor/agents/`, and it also reads `.claude/agents/` and `.codex/agents/`
- User: `~/.cursor/agents/`, `~/.claude/agents/`, `~/.codex/agents/`

Precedence: project over user; within a level, `.cursor/` wins over `.claude/` or
`.codex/` on name conflicts.

There is **no separate config-file form** (no JSON/registry that lists subagents) and
**no required UI-managed registry**. The Customize page (added 2026-06-22) can _manage_
subagents alongside skills/MCPs/rules/commands/hooks, but it is a management surface, not
a prerequisite for discovery. The file is the source of truth.

Frontmatter fields: `name`, `description`, `model` (default `inherit`), `readonly`
(default `false`), `is_background` (default `false`). All optional.

## 2. Is the file alone sufficient, or is a UI enable step required?

**The file alone is sufficient.** Docs state "Agent includes all custom subagents in its
available tools." There is no enablement toggle, no settings entry, and no Customize-page
step gating discovery — dropping a valid markdown file in one of the directories makes the
subagent available. File-defined subagents are auto-enabled.

This is **different from MCP servers in Cursor**, where enable/disable is a UI-only action
not expressible in the file. Subagents have no such gate.

## 3. Usage / invocation

Three invocation paths, all available from the file alone:

- Explicit: `/name` syntax in the prompt.
- Natural language: mention the subagent by name.
- Auto-delegation: Agent delegates based on task scope and the subagent `description`
  (phrases like "use proactively" / "always use for" improve auto-routing).

Availability does **not** depend on any UI/settings state beyond the file existing in a
discovered directory.

Built-in subagents (`explore`, `bash`, `browser`) require no configuration.

### Custom modes are separate and UI-managed

Custom **modes** are a distinct feature from subagents. They are created/enabled through
Cursor's UI (Settings -> Chat -> Custom Modes; beta), where you pick tool combinations and
instructions. Modes are not the `.cursor/agents/*.md` mechanism and are not relevant to
file-only subagent materialization.

## 4. Verdict

- File vs config/UI: **file-based**. No config-file registry; UI (Customize page) is
  optional management, not required for discovery.
- Is file sufficient: **YES.** Nothing else is missing — no enable toggle, no settings
  entry. File-defined subagents are auto-enabled and immediately usable via `/name`,
  natural language, or auto-delegation.
- Materializing only `.cursor/agents/<name>.md` (or `.claude/agents/`, `.codex/agents/`):
  **fully works.** Enablement is NOT UI-only for subagents, so the file is enough.
  (Contrast: MCP enable/disable IS UI-only; custom _modes_ ARE UI-only. Subagents are not.)
