---
description: Cross-harness AGENT INVOCATION model for the 8 agentplan harnesses. Answers how a custom agent is actually invoked (auto-delegation, direct invocation, run-as-primary, persistent default), the axis the file-format research missed. Complements harness-capability-matrix.md. All 8 verified against primary docs on 2026-06-30.
---

# Harness Invocation Matrix

Companion to [`harness-capability-matrix.md`](harness-capability-matrix.md). That matrix answers "what config surfaces does each harness support, and what goes in the agent file." This one answers the axis it did not cover: **how a custom agent is actually invoked**, and in particular whether a custom agent can run as the session's primary (the agent you drive for the whole session) rather than a delegate.

This gap was load-bearing. The per-harness research under [`harness-research/`](harness-research/) documented file format exhaustively and the invocation model barely, which produced confidently-wrong conclusions in BOTH directions: it under-claimed Claude Code (treated as delegate-only when `claude --agent <name>` runs a custom agent as the whole session), and a shallow follow-up over-claimed Cursor, Pi, and Codex as having a primary mode. This doc closes the gap with a per-harness, primary-source pass.

All eight verified against primary documentation on **2026-06-30** (one authoritative reader per harness; primary sources listed per harness below). Legend: **Y** yes, **N** no, **partial** qualified (see notes).

## Summary matrix

| Harness        | Auto-delegate         | Direct invoke                                               | Custom agent can DRIVE the session | Where "primary" is declared                               | Persistent default primary   |
| -------------- | --------------------- | ----------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------- | ---------------------------- |
| opencode       | Y                     | Y (`@mention`)                                              | **Y**                              | **in the agent file** (`mode:`, default `all`)            | Y (`default_agent`)          |
| Claude Code    | Y                     | Y (`@agent-<name>`)                                         | **Y**                              | launch flag `--agent` + settings `agent:`                 | Y (`agent` in settings.json) |
| GitHub Copilot | Y                     | Y (`--agent` flag + `/agent`)                               | **Y**                              | launch flag `--agent` only                                | N (feature request open)     |
| Cursor         | Y                     | Y (`/name` slash)                                           | N                                  | n/a (custom modes removed 2.1.x; subagents are delegates) | N                            |
| Gemini         | Y                     | Y (`@name`)                                                 | N                                  | n/a (`kind` is locality, not primary)                     | N                            |
| Codex          | **N** (explicit-only) | partial (name-in-prompt; `/agent` switches spawned threads) | N                                  | n/a (custom agents = config layers for spawned sessions)  | N                            |
| Pi             | parent-decides        | extension-dependent                                         | N                                  | n/a (no extension has `mode: primary`)                    | N                            |
| Junie          | Y                     | **N** (auto-delegation only)                                | N                                  | n/a                                                       | N                            |

## Tallies

- **Run-as-primary: 3 of 8** (opencode, Claude Code, Copilot). Of those, only opencode declares it IN the agent file; Claude and Copilot make it a launch choice (`--agent`), not a file property.
- **Auto-delegation: 7 of 8** (all but Codex, which spawns only when explicitly asked).
- **Direct invocation: 7 of 8** (all but Junie, which is auto-delegation only). Codex and Pi are qualified (see notes).
- **Persistent default primary: 2 of 8** (opencode `default_agent`, Claude `agent` setting). Copilot has an open feature request, not shipped.

## Per-harness detail

### opencode

Auto-delegation via the built-in `task` tool, model-decided from `description`. Direct invocation via `@mention` (always works even when `permission.task` would deny, since `@` bypasses the Task tool). Primary is an in-file frontmatter field: `mode: primary | subagent | all`, and **the default when omitted is `all`** (usable as both primary and subagent). Persistent default via the top-level `default_agent` config key (must name a primary; falls back to `build` with a warning). The markdown file and the `opencode.json` `agent` key are equivalent definitions. Other surfacing controls: `hidden` (hide a subagent from the `@` menu, still Task-invokable), `disable`. The Tab keybind IDs are `agent_cycle` / `agent_cycle_reverse` / `agent_list` (the prose name `switch_agent` is stale). Current docs use the plural directory `agents/`. Source: opencode.ai/docs/agents, /config, /keybinds (2026-06-30).

### Claude Code

Auto-delegation by `description` via the `Agent` tool. Three escalating invocation patterns: natural language (soft, Claude still decides), `@agent-<name>` mention (guaranteed for one task), and `--agent <name>` flag or `agent` setting (whole session runs as that agent). Run-as-primary: `claude --agent <name>` makes the main thread take on the agent's system prompt, tool restrictions, and model; the persistent `agent` key in settings.json sets it per-scope and the CLI flag overrides it. There is **no in-file "primary" frontmatter field**; the only primary-path-only field is `initialPrompt` (auto-first-turn), which tunes behavior once already primary, it does not cause primacy. Caution: `--agent` (singular, elect one existing agent as the session agent) is distinct from `--agents` (plural, inject ephemeral JSON agent definitions). Other surfaces: background sessions (`--bg`), `background: true` per-spawn, agent teams, fork (`context: fork`, `/fork`), nested subagents (depth 5), `SendMessage` resume. Source: code.claude.com/docs/en/sub-agents, /cli-reference, /settings (2026-06-30).

### GitHub Copilot

Auto-delegation: the driving model can pick a custom agent by `description`, gated by the in-file `disable-model-invocation` field (default false). Direct invocation: `copilot --agent=<name>` / `--agent <name>` CLI flag, and the interactive `/agent` slash command. Run-as-primary: launching with `--agent` runs the session as that agent (strongly documented, though the docs do not use the literal word "primary"); there is **no in-file primary field**. Persistent default primary is **not supported** (open feature request github/copilot-cli#2212, no maintainer response). In-file surfacing fields that DO exist: `user-invocable` (false = programmatic-only, like opencode `hidden`), `target: vscode | github-copilot` (scopes which surface the agent appears on), `disable-model-invocation`. `handoffs` / `argument-hint` are VS Code/IDE-only and unsupported on the cloud agent. Files: project `.github/agents/*.agent.md`, user `~/.copilot/agents`. Source: docs.github.com Copilot CLI pages (invoke-custom-agents, create-custom-agents-for-cli, custom-agents-configuration), issue #2212 (2026-06-30).

### Cursor

Auto-delegation by `description` (trigger phrases like "use proactively"). Direct invocation: `/name` slash command or natural-language mention. Run-as-primary: **NO**. Two separate features, neither yields a generatable primary persona: (1) subagents (`.cursor/agents/*.md`, also reads `.claude/agents` and `.codex/agents`, with `.cursor/` winning name collisions) are always delegates, even `/name` runs a single-shot in fresh context that returns upward; (2) custom modes, the historical select-and-drive primary mechanism, were **removed in Cursor 2.1.x** (staff-confirmed; the live modes doc lists only built-in Agent/Plan/Ask/Debug; there is an open "removed without a functional replacement" thread) and were UI-only, never file-based. Subagent frontmatter is minimal: `name`, `description`, `model`, `readonly`, `is_background` (no `tools` field; `readonly` is the only capability primitive). Cursor 3.0 (2026-04-02) is an agent-first "Agents Window" (parallel agents, `/worktree`, `/in-cloud`). Source: cursor.com/docs/subagents, /agent/modes, /agent/agents-window, changelog/3-0, forum staff confirmation (2026-06-30).

### Gemini

Auto-delegation: subagents are exposed to the main agent as tools of the same name; the main agent routes by `description`. Direct invocation: `@<subagent_name>` at the start of a prompt forces delegation to that subagent (still the main agent calling a tool, not a session takeover). Run-as-primary: **NO** documented mechanism, no launch flag, no field, no setting. The `kind: local | remote` field controls execution locality (in-process vs A2A remote), not primary-ness. Kill switch is the nested `experimental.enableAgents`. Built-ins: generalist, codebase_investigator, cli_help, browser_agent. Files: `.gemini/agents/` (project), `~/.gemini/agents/` (user). Source: raw github google-gemini/gemini-cli docs/core/subagents.md, geminicli.com mirror, Google Developers blog (2026-06-30).

### Codex

Auto-delegation: **NO**. "Codex only spawns subagents when you explicitly ask it to" (the lone harness with no automatic routing). Direct invocation: partial, by naming the agent inside a natural-language prompt (Codex matches on the `name` field); the `/agent` slash command switches among already-spawned threads and inspects them, it does not invoke an agent by name, and steer/stop are conversational. Run-as-primary: **NO**. Custom-agent `.toml` files are "configuration layers for spawned sessions"; there is no `--agent` launch flag, and `--profile` is a config overlay (model/approval/sandbox/instructions), not an agent selector. The root session is the built-in `default` agent, customized via AGENTS.md and profile/config layers. A custom agent may shadow a built-in name (`default`/`worker`/`explorer`) but that affects the spawned agent of that name. Other surfaces: parallel fan-out, `spawn_agents_on_csv`, `codex mcp-server` (Codex as an MCP server), `[agents]` orchestration limits (`max_threads` default 6, `max_depth` default 1). Files: `.codex/agents/*.toml` (`name`, `description`, `developer_instructions`). Source: developers.openai.com/codex/subagents, /cli/slash-commands, /cli/reference, /config-reference (2026-06-30).

### Pi

Subagents are NOT core to Pi; they are provided by competing third-party extensions, and the invocation model differs per extension. Auto-delegation: all three extensions give the parent a delegation tool and inject the agent list into the parent system prompt; the parent model decides (no background auto-routing). Direct invocation is extension-dependent: nicobailon/pi-subagents (2.3k stars, most adopted) supports `/run`, `/chain`, `/parallel`, and natural-language-by-name; tintinweb/pi-subagents (543 stars, "Claude Code look and feel") has only `/agents` (a management TUI, no invoke command); mjakl/pi-subagent (66 stars) tells users not to invoke directly. Run-as-primary: **NO** extension supports an opencode-style `mode: primary | subagent | all` (zero hits across all three READMEs); all are delegate-only, the driver is always Pi's own main session. Critical for a generator: the extensions are **schema-incompatible** (`prompt_mode` vs `systemPromptMode` vs `sessionPreference`; `inherit_context` vs `inheritProjectContext`; MCP via `mcp:` vs `ext:mcp/` vs none), so the installed extension must be detected, not assumed. Files: `.pi/agents/*.md` (project), `~/.pi/agent/agents/*.md` (user, relocatable via `PI_CODING_AGENT_DIR`). Source: nicobailon, tintinweb, mjakl pi-subagents READMEs (2026-06-30).

### Junie

Auto-delegation: the main agent (Junie itself) discovers subagents, selects by name + `description` match, runs as a subtask, and folds the result back. Direct invocation: **NO**, verbatim "custom subagents cannot be invoked manually via slash commands. They are only called automatically through delegation" (the only harness with no manual-invocation path). Run-as-primary: **NO**; custom agents are always subagents, the primary is Junie. Persistent default: none. Files: `.junie/agents/` AND bare `.agents/` (project), `~/.junie/agents/` and `~/.agents/` (user). Junie detects and offers to import `.cursor`/`.claude`/`.codex` agent files into `.junie/agents/`. Source: junie.jetbrains.com/docs/junie-cli-subagents.html (2026-06-30).

## What this corrects in the prior research

The file-format-only research drew four wrong conclusions on the invocation axis. Each is corrected by a primary-source read:

1. **Claude Code is NOT delegate-only (false negative).** `claude --agent <name>` and the `agent` settings key run a custom agent as the whole session. Primary support is first-class.
2. **Cursor does NOT have a generatable primary (false positive).** Custom modes were removed in 2.1.x and were UI-only; subagents are delegates. There is no primary-persona artifact to emit.
3. **Pi does NOT have `mode: primary` (false positive).** No subagent extension supports it; the earlier "yes" came from an OpenCode docs page bleeding into a Pi search. All Pi extensions are delegate-only.
4. **Codex cannot run the main session as a custom agent (false positive on "partial").** `/agent` only switches among spawned threads; custom-agent files configure spawned sessions only; there is no `--agent` flag. The verdict is N, not partial.

## Implication for a canonical `surface` (primary/delegate) trait

This implication SHIPPED. The `surface` (delegate / primary) trait now lives in the trait-translation layer; see the living docs [../design-03-agent-trait-translation.md](../design-03-agent-trait-translation.md) and [../custom-agents.md](../../custom-agents.md). The analysis below is the verified research it was built on.

A portable `surface: delegate | primary` intent translates three different ways, because primary-ness lives in three different locations across harnesses:

| Outcome                                            | Harnesses                        | What agentplan emits for `surface: primary`                                                                                                        |
| -------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Express** (in the agent file)                    | opencode                         | `mode: all` in the generated file via the surfacing descriptor (`mode: subagent` for `delegate`); the only in-file expression                      |
| **Afford** (supported, but not as a file property) | Claude Code, Copilot             | not a frontmatter key: emit the `--agent <name>` invocation affordance; optionally write Claude's settings `agent:` entry (project-global, opt-in) |
| **Drop** (no concept for custom agents)            | Cursor, Gemini, Codex, Pi, Junie | omit, with an advisory notice                                                                                                                      |

So `surface` is a thin trait: a real in-file change on exactly one harness (opencode), an invocation affordance on two (Claude, Copilot), and inert on five. It is NOT a portable frontmatter field. The "Afford" outcome (emit guidance or an opt-in companion setting, not a frontmatter key, and never a "dropped, unsupported" notice) is a distinct fourth translate outcome beyond the Express / Drop / Skip model the capability traits use.

## Consolidated citations (all accessed 2026-06-30)

- opencode: opencode.ai/docs/agents, opencode.ai/docs/config, opencode.ai/docs/keybinds
- Claude Code: code.claude.com/docs/en/sub-agents, /cli-reference, /settings
- GitHub Copilot: docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/invoke-custom-agents, /customize-copilot/create-custom-agents-for-cli, docs.github.com/en/copilot/reference/custom-agents-configuration, github.com/github/copilot-cli/issues/2212
- Cursor: cursor.com/docs/subagents, cursor.com/docs/agent/modes, cursor.com/docs/agent/agents-window, cursor.com/changelog/3-0, forum.cursor.com (custom-modes removal threads)
- Gemini: github.com/google-gemini/gemini-cli/blob/main/docs/core/subagents.md, geminicli.com/docs/core/subagents, developers.googleblog.com (subagents announcement)
- Codex: developers.openai.com/codex/subagents, /cli/slash-commands, /cli/reference, /config-reference
- Pi: github.com/nicobailon/pi-subagents, github.com/tintinweb/pi-subagents, github.com/mjakl/pi-subagent
- Junie: junie.jetbrains.com/docs/junie-cli-subagents.html
