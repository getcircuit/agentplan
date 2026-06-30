---
description: Synthesis of the per-harness research into whether materializing only a custom-agent definition FILE is sufficient, or whether harnesses need a config-file entry / enablement / usage config beyond the file. Verdict: for custom agents the file is sufficient on all 8 harnesses; the real "beyond the file" case is MCP enablement.
---

# Is materializing only files enough? (custom agents)

Question (2026-06-27): some harnesses define agents via a config-file entry (e.g. opencode's `agent` key in `opencode.json`), not just a standalone file. Does agentplan's file-only materialization miss anything? Per-harness research in this directory.

## Verdict: for custom AGENTS, the file is sufficient on all 8 harnesses

| Harness        | Definition forms                                                    | File alone sufficient?     | Notes / caveats                                                                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| opencode       | `.opencode/agents/*.md` OR `opencode.json` `agent` key (equivalent) | YES                        | `agent` key is an alternative/override, never required. agentplan emits `mode: subagent` + `description` (verified), so the file is a proper subagent, not the default `mode: all`.                                                                                                          |
| Claude Code    | `.claude/agents/*.md` only                                          | YES                        | The file IS the registration; enabled by default; no `enabledAgents` allowlist. settings.json only restricts (`permissions.deny: Agent(name)`).                                                                                                                                              |
| Codex          | `.codex/agents/*.toml` (auto-scanned)                               | YES                        | config.toml `[agents]` = global orchestration limits (max_threads/depth), NOT per-agent registration. RUNTIME gap: tool-backed/API sessions cannot name-invoke custom agents (openai/codex#15250) - no config fixes it.                                                                      |
| Cursor         | `.cursor/agents/*.md` (+ reads `.claude`/`.codex`)                  | YES                        | Auto-enabled. Unlike Cursor MCP (UI-only toggle), subagents are NOT UI-gated. Custom modes are a separate UI feature.                                                                                                                                                                        |
| Junie          | `.junie/agents/*.md`, `.agents/*.md`                                | YES (CLI)                  | File-only mechanism, auto-discovered, CLI delegation only (no slash invoke). IDE-plugin subagent support is undocumented (likely a no-op in the IDE). Must live in a Junie-scanned dir.                                                                                                      |
| Gemini         | `.gemini/agents/*.md`                                               | YES                        | Auto-discovered + enabled (verified vs agentLoader.ts). No per-agent enablement file (`agents.json` is a trust-acknowledgment ledger, not a registry). Global kill switch `experimental.enableAgents` defaults on.                                                                           |
| GitHub Copilot | `.github/agents/*.agent.md` (+ `~/.copilot/agents` CLI)             | YES (all 3 surfaces)       | The "cloud agent is UI-only" worry is a CONFLATION with Copilot MCP config (which IS UI-paste). Agent definitions are file-based everywhere. CLI requires a single-string `model` (array fails to load) - agentplan does not emit `model`, so safe. Cloud needs merge to the default branch. |
| Pi             | `.pi/agents/**/*.md` via pi-subagents extension                     | YES if extension installed | The gate is the extension (`pi install npm:pi-subagents`), which agentplan already detects. No package.json registration needed for project agents.                                                                                                                                          |

So: agentplan's file-only model for custom agents is VALIDATED. The config-block forms (opencode `agent`, Codex `[agents]`) are alternatives or limits, never a prerequisite. No config-entry materialization is needed for agents.

## Caveats agentplan should carry (correctness, not missing config)

- opencode: emit `mode: subagent` + `description` in the file (DONE: renderer-internal default + required canonical field).
- Copilot CLI: never emit an array `model` (DONE: model is not in the canonical / not emitted).
- Documentation-only (not agentplan's job to fix): Codex API-session named-invocation gap; Junie IDE-plugin undocumented (CLI-only); Copilot cloud needs default-branch merge; most harnesses load agents at session start (restart to pick up a new file).

## The real "materialize-only-files-isn't-enough" case: MCP enablement

For custom agents the file carries everything. For MCP servers it does not, on some harnesses: enablement is stored OUTSIDE the definition file.

- Gemini: server definitions in `.gemini/settings.json` `mcpServers`, but enablement in a SEPARATE `~/.gemini/mcp-server-enablement.json` (toggled by `/mcp enable`). UNCERTAIN whether a newly-defined server defaults to enabled or disabled - this decides whether agentplan needs to write the enablement file.
- Cursor: MCP enable/disable is UI-only.
- Claude: `.mcp.json` carries no toggle; enablement lives in settings.json (`enabledMcpjsonServers`/approval).
  agentplan already models the in-file impossibility via `supportsDisabledEntries: false` on these targets, but it does not write the SEPARATE enablement artifact (e.g. Gemini's). That is the genuine "config beyond the definition file" enhancement. Tracked as a follow-up: verify Gemini's default-enable behavior first; only materialize an enablement artifact if a freshly-defined server is disabled-by-default.

## MCP enablement defaults (verified)

Source-verified 2026-06-27 against `google-gemini/gemini-cli` `main` (`packages/cli/src/config/mcp/mcpServerEnablement.ts`). Resolves the UNCERTAIN note above.

**Gemini newly-defined-server default = ENABLED (default-on).** The enablement store records ONLY explicit disables; absence means enabled.

- `isFileEnabled()` (line 226-230): `const state = config[normalizeServerId(serverName)]; return state?.enabled ?? true;` — absent id falls through `??` to `true`.
- `disable()` (line 268-272): writes `config[id] = { enabled: false }` — only disables are persisted.
- `enable()` (line 254-261): `delete config[normalizedName]` then `writeConfig` — enabling REMOVES the entry rather than writing `{ enabled: true }`. The file never holds `enabled: true` entries.
- `canLoadServer()` (line 100-179) gate ordering: admin kill switch -> `mcp.allowed` allowlist -> `mcp.excluded` -> session-disable -> file enablement (`!isFileEnabled` -> blocked with "Run 'gemini mcp enable'"). A server only present in `settings.json` `mcpServers`, absent from the enablement file, and not in any allow/exclude/admin block, returns `{ allowed: true }`.

Source: https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/config/mcp/mcpServerEnablement.ts (lines cited above), accessed 2026-06-27.

Caveat: `canLoadServer` also enforces `mcp.allowed`/`mcp.excluded` from settings.json and an admin `adminMcpEnabled` kill switch. Default-on holds only when none of those exclude the server — the standard local-dev case.

**Agentplan implication: agentplan does NOT need to write `mcp-server-enablement.json`.** Materializing only the `mcpServers` definition in `.gemini/settings.json` yields a working, enabled server. Writing an enablement entry would be redundant (and `{ enabled: true }` is not even the shape Gemini uses — it stores only disables). The earlier follow-up ("only materialize an enablement artifact if a freshly-defined server is disabled-by-default") resolves to: no artifact needed.

**Cursor:** a server added to `.cursor/mcp.json` is managed via the Customize/Settings UI toggle ("Enable or disable MCP servers from Customize"; "Disabled servers won't load or appear in chat"); the official docs do not state the precise initial state of a freshly added server, so treat exact default as UNCERTAIN — enablement is UI-controlled, not file-controlled. Source: https://cursor.com/docs/mcp (accessed 2026-06-27).

**Claude Code:** a project-scoped server newly defined in `.mcp.json` is NOT enabled by default — first use shows "pending approval" and stays disconnected until the user approves the prompt, or it is whitelisted via `enabledMcpjsonServers` (or `enableAllProjectMcpServers: true`) in settings.json. Source: https://code.claude.com/docs/en/mcp and anthropics/claude-code issue #9189 (accessed 2026-06-27).
