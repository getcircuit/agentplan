# Codex CLI custom agents: file vs config.toml

Research date: 2026-06-27. Sources are OpenAI's official Codex docs plus one
confirming `openai/codex` GitHub issue. URLs and access date at the bottom.

## TL;DR

- **Standalone `.codex/agents/<name>.toml` files are the definition mechanism
  and are auto-discovered.** A file alone is enough for Codex to discover and
  spawn the agent in app/CLI/TUI sessions. No `config.toml` entry is required to
  register it.
- **`config.toml`'s `[agents]` table sets only global orchestration limits**
  (`max_threads`, `max_depth`, `job_max_runtime_seconds`). It does not register
  or enable individual agents. Those limits have working defaults, so omitting
  the table is fine.
- **`[agents.<name>]` entries exist in the config reference** (`description`,
  `config_file`, `nickname_candidates`) as an _optional_ alternate registration
  path that points at a config layer. They are not the required way to define an
  agent; the standalone-file path is what the Subagents guide documents and uses
  in every example.
- **The one real gap is session type, not config:** tool-backed / API sessions
  do not auto-load repo-local custom agents by name. That is a runtime
  limitation, not something a `config.toml` entry would fix.

## 1. Definition forms and their relationship

### Standalone files (the documented primary path)

From the Subagents guide:

> "To define your own custom agents, add standalone TOML files under
> `~/.codex/agents/` for personal agents or `.codex/agents/` for project-scoped
> agents."

> "Each file defines one custom agent. Codex loads these files as configuration
> layers for spawned sessions, so custom agents can override the same settings
> as a normal Codex session config."

Required fields in each file: `name`, `description`, `developer_instructions`.
Optional: `nickname_candidates`, `model`, `model_reasoning_effort`,
`sandbox_mode`, `mcp_servers`, `skills.config` (inherited from parent when
omitted).

> "Codex identifies the custom agent by its `name` field. Matching the filename
> to the agent name is the simplest convention, but the `name` field is the
> source of truth."

### config.toml `[agents]` table (global limits only)

From the same guide:

> "Global subagent settings still live under `[agents]` in your configuration."

| Field                            | Default | Purpose                                                                                                    |
| -------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------- |
| `agents.max_threads`             | `6`     | Concurrent open agent thread cap.                                                                          |
| `agents.max_depth`               | `1`     | Spawned agent nesting depth (root session starts at 0; `1` allows a direct child but no deeper recursion). |
| `agents.job_max_runtime_seconds` | `1800`  | Default per-worker timeout for `spawn_agents_on_csv` jobs.                                                 |

Every official example pairs a standalone agent file with a `config.toml` that
contains only limits and **no `[agents.<name>]` entries**, e.g.:

```toml
# .codex/config.toml
[agents]
max_threads = 6
max_depth = 1
```

```toml
# .codex/agents/reviewer.toml
name = "reviewer"
description = "PR reviewer focused on correctness, security, and missing tests."
developer_instructions = """..."""
```

So in the canonical pattern, the `[agents]` table neither registers nor
references the agent files. It only governs how many can run and how deep they
nest.

### config.toml `[agents.<name>]` entries (optional alternate path)

The Configuration Reference documents these keys, which the Subagents guide does
not use:

> `agents.<name>.description` — "Role guidance shown to Codex when choosing and
> spawning that agent type."

> `agents.<name>.config_file` — "Path to a TOML config layer for that role;
> relative paths resolve from the config file that declares the role."

> `agents.<name>.nickname_candidates` — "Optional pool of display nicknames for
> spawned agents in that role."

This is an in-config way to declare a role and point at a TOML config layer via
`config_file`. It is an alternative, not a prerequisite: the documented and
example-backed way to ship an agent is the auto-discovered standalone file.

## 2. Is the standalone file alone sufficient?

**Yes, for discovery and use in app/CLI/TUI sessions.** The
`~/.codex/agents/` and `.codex/agents/` directories are auto-scanned ("add
standalone TOML files ... Codex loads these files"). You do **not** need:

- an `[agents.<name>]` entry to register or enable the agent, and
- an `[agents.<name>].config_file` pointing at the file. `config_file` is for
  the optional in-config registration path; it is not how the directory-scanned
  files are found.

The `[agents]` limits are optional too, since each key has a working default.

Project-scoped files carry one trust condition: project `.codex/` layers load
only when the project is trusted; untrusted projects skip the `.codex/` layer
entirely.

## 3. Usage / invocation and the session-type limitation

Custom agents are spawned **by name in a prompt**, and Codex handles
orchestration (spawning, routing follow-ups, waiting, closing threads). Example
prompt from the docs:

> "Review this branch against main. Have pr_explorer map the affected code
> paths, reviewer find real risks, and docs_researcher verify the framework APIs
> that the patch relies on."

Management uses `/agent` in the CLI to switch/inspect threads, and you can ask
Codex to steer, stop, or close a running subagent. There is also an
experimental `spawn_agents_on_csv` fan-out tool. Codex only spawns subagents
when explicitly asked.

**Known session-type limitation (confirms a file is not always enough):**
`openai/codex` issue #15250, _"Custom subagents in .codex/agents are not
accessible from tool-backed Codex sessions as docs imply"_ (open; labeled
`bug`, `tool-calls`):

> "repo-local custom agents are visible on disk and valid TOML, but there is no
> runtime path to invoke them by name."

> "The exposed `spawn_agent` interface only accepts a generic `agent_type` plus
> explicit prompt/model overrides. There is no parameter to say 'spawn custom
> agent `review-bugs`'."

So: named invocation of repo-local custom agents works in the **app / CLI /
TUI**, but **tool-backed / API sessions** expose only a generic
`agent_type` spawn surface with no way to name a `.codex/agents/` file. The
reporter's workaround is to "manually read each TOML file and inject its
`developer_instructions`." This is a runtime gap; no `config.toml` entry fixes
it.

## 4. Key question: is materializing only the file enough?

**For the normal interactive surfaces (app / CLI / TUI): yes.** A tool that
writes only `.codex/agents/<name>.toml` (with `name`, `description`,
`developer_instructions`) produces a fully discoverable, invokable agent.
Nothing in `config.toml` is required:

- Not registered in `[agents]` — correct and intended; `[agents]` is only global
  limits, and they default sanely.
- Limits not set — fine; `max_threads` defaults to 6, `max_depth` to 1,
  `job_max_runtime_seconds` to 1800.
- Not invokable — false in app/CLI/TUI; the file is auto-discovered and spawned
  by `name`.

**One thing the file cannot give you regardless of config:** invocation from a
tool-backed / API session, where there is no runtime path to name a repo-local
custom agent (issue #15250). That is independent of whether `config.toml` is
touched.

**When you would also want a `config.toml` change:** only to override the global
orchestration defaults (raise `max_threads`/`max_depth`, change CSV-job timeout)
or to use the optional `[agents.<name>]` in-config registration with a
`config_file` layer. Neither is needed to make a standalone agent work.

### Verdict

Materializing only `.codex/agents/<name>.toml` is enough to fully define and use
a custom agent in Codex's interactive surfaces; `config.toml`'s `[agents]` table
is optional global limits, not a registration gate. The only thing a file cannot
buy is invocation inside tool-backed / API sessions, which is a runtime
limitation no config entry resolves.

## Sources (accessed 2026-06-27)

- Subagents (OpenAI Codex docs): https://developers.openai.com/codex/subagents
  and raw https://developers.openai.com/codex/subagents.md
- Configuration Reference (OpenAI Codex docs):
  https://developers.openai.com/codex/config-reference and raw
  https://developers.openai.com/codex/config-reference.md
- Subagent concepts (OpenAI Codex docs):
  https://developers.openai.com/codex/concepts/subagents
- openai/codex issue #15250, "Custom subagents in .codex/agents are not
  accessible from tool-backed Codex sessions as docs imply":
  https://github.com/openai/codex/issues/15250
