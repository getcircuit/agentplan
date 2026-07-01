# Gemini CLI: Subagent Configuration and Usage

Research target: `google-gemini/gemini-cli`, `main` branch. Accessed 2026-06-27.

Key question: is a standalone `.gemini/agents/<name>.md` file enough for Gemini CLI to
discover and use a subagent, or is a `settings.json` entry / separate enablement file /
registration also required?

## Sources

- Official docs, Subagents: <https://github.com/google-gemini/gemini-cli/blob/main/docs/core/subagents.md> (accessed 2026-06-27)
- Mirror of docs: <https://geminicli.com/docs/core/subagents/> (accessed 2026-06-27)
- Source, agent loader: <https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/agents/agentLoader.ts> (accessed 2026-06-27)
- Source, storage paths: <https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/storage.ts> (accessed 2026-06-27)

## 1. Definition: file vs config vs separate enablement

Subagents are defined as Markdown files with YAML frontmatter:

- Project level: `.gemini/agents/*.md`
- User level: `~/.gemini/agents/*.md`

Frontmatter: `name` (required), `description` (required), plus optional `kind`, `tools`,
`mcpServers`, `model`, `temperature`, `max_turns`, `timeout_mins`. The markdown body is the
system prompt.

There is **no `agents.json` registry form and no `settings.json` definition form**. You
cannot define a subagent inside `settings.json`. `settings.json` only carries:

- `experimental.enableAgents` (boolean, default true) — a global on/off kill switch for the
  whole subagent feature, not a per-agent registration.
- `agents.overrides` — optional per-agent override block to tweak or disable an
  _already-discovered_ agent's run config. This is an override layer, not the source of truth
  and not required for an agent to exist or be used.

### The `agents.json` seen in storage.ts — what it actually is

`storage.ts` exposes `getAcknowledgedAgentsPath()` →
`~/.gemini/acknowledgments/agents.json`. This is **not** a registry and **not** an
enablement file. It is a security/trust acknowledgment ledger (records which agents the user
has consented to, analogous to a first-run trust prompt). It does not list, enable, or gate
which agent files get loaded. Discovery does not read it to decide what to load.

This is the analog you were probing for, and the answer is: it is NOT analogous to MCP's
`~/.gemini/mcp-server-enablement.json`. There is **no per-agent enablement file** that mirrors
MCP enablement. MCP servers are toggled on/off via a separate enablement store; file-defined
subagents are not — they have no equivalent gate.

Relevant storage methods confirmed in source:

- `getProjectAgentsDir()` → `<project>/.gemini/agents`
- `getUserAgentsDir()` (static) → `~/.gemini/agents`
- `getAcknowledgedAgentsPath()` (static) → `~/.gemini/acknowledgments/agents.json` (trust ledger)

## 2. Is the file alone sufficient? Enabled by default?

**Yes — the file alone is sufficient.** The loader (`agentLoader.ts`,
`loadAgentsFromDirectory`) discovers agents purely by scanning the agents directories for
`.md` files (ignoring files starting with `_` and non-`.md` extensions), parsing frontmatter,
and validating via zod. It consults **no** registry, settings, or enablement JSON to decide
which files to load.

Subagents are **enabled by default**. Unlike MCP servers (opt-in per server via
`/mcp enable` and the enablement store), file-defined subagents are **active on discovery**
with no per-agent toggle required. There is no `/agents enable <name>` registration step that
a file needs before it works. The only gating is the global `experimental.enableAgents`
switch, which defaults to on.

## 3. Usage / invocation

Once a valid file exists in `.gemini/agents/` or `~/.gemini/agents/`, the agent is available:

- Automatic delegation: the main agent decides when to route a task to it.
- Explicit: `@<subagent_name> <task>`.

The `/agents` command provides interactive management (list, create, reload, override) but is
a convenience, not a prerequisite. `/agents reload` rescans the directories. Availability does
**not** depend on any separate enablement file the way MCP tool availability depends on MCP
enablement.

## 4. Verdict: is materializing only the file enough?

**Yes.** If a tool writes only `.gemini/agents/<name>.md` (valid frontmatter: `name` +
`description` minimum) and never touches `settings.json` or any other file, the subagent is
fully functional: discovered, enabled by default, and invocable via `@name` or auto-delegation
on the next load / `/agents reload`.

Nothing is missing. Specifically:

- No `settings.json` entry is required (it would only be needed to _disable_ via
  `enableAgents: false` or to _override_ via `agents.overrides`).
- No separate per-agent enablement file exists or is needed. The MCP-style
  `mcp-server-enablement.json` has no subagent counterpart.
- `agents.json` (acknowledgments) is a trust ledger, irrelevant to discovery/registration; a
  consent prompt may appear once for sensitive agents (e.g. browser agent) but plain custom
  subagents do not require pre-registration there.

Caveat: the only thing that can block a freshly materialized file is the global kill switch
`experimental.enableAgents: false`. Under default settings it is on, so file-only
materialization works.

## Contrast with MCP (the thing you were checking against)

| Aspect                             | MCP servers                                 | File-defined subagents              |
| ---------------------------------- | ------------------------------------------- | ----------------------------------- |
| Definition source                  | `settings.json` (`mcpServers`)              | `.gemini/agents/*.md` file          |
| Separate enablement file           | Yes: `~/.gemini/mcp-server-enablement.json` | **No equivalent**                   |
| Default state                      | Per-server enablement gate (`/mcp enable`)  | **Enabled by default on discovery** |
| Is a file/definition alone enough? | Needs enablement entry                      | **Yes, file alone**                 |
