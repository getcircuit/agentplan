# Subagent Definition Capabilities (Set A)

What a custom agent / subagent definition can contain beyond the instruction prompt, per harness. Scope: Claude Code, OpenAI Codex CLI, opencode, Cursor.

All claims cited inline. Access date for every citation: 2026-06-26. No fabrication; uncertainty is labeled.

## Summary table

| Harness     | File or folder      | Can carry/trigger scripts                                                                      | Couple skills (field)                                                                                | Determinism verdict                                                                              |
| :---------- | :------------------ | :--------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------- |
| Claude Code | Single `.md` file   | Yes, via `hooks` (runs a command) and via coupled skills' scripts                              | Yes: `skills:` (preloads full skill content)                                                         | Couple a skill that has a script, or attach a `hooks` command. First-class.                      |
| Codex CLI   | Single `.toml` file | Indirectly, via coupled skill scripts                                                          | Yes: `[[skills.config]]` with `path` to a `SKILL.md`                                                 | Couple a skill that has a script. No native hooks on the agent file.                             |
| opencode    | Single `.md` file   | Indirectly, via coupled skill scripts (skills follow the Anthropic spec with a `scripts/` dir) | No `skills:` field; skills are auto-discovered via a native `skill` tool, gated by agent permissions | Skill bundles a script; agent reaches it through the skill tool. No prompt-level coupling field. |
| Cursor      | Single `.md` file   | No native script/hook field on the agent                                                       | No skills field; skills are a separate, parallel concept                                             | Prompt only on the agent itself. Determinism lives in skills/rules, not the agent file.          |

## Claude Code

**File vs folder.** A subagent is a single Markdown file with YAML frontmatter, not a folder/bundle. "Subagents are defined in Markdown files with YAML frontmatter." Locations: `.claude/agents/` (project), `~/.claude/agents/` (user), a plugin's `agents/` directory, managed-settings `.claude/agents/`, or inline JSON via `--agents`. Directories are scanned recursively for organization, but identity comes only from the `name` field; the file is the unit. [1]

**Coupled skills.** Yes. The `skills:` frontmatter field. Semantics: "Use the `skills` field to inject skill content into a subagent's context at startup... The full content of each listed skill is injected into the subagent's context at startup." This is preloading, not just discovery; the subagent can also still invoke unlisted skills via the Skill tool. [1] Skills themselves are folders that can contain executable scripts (Anthropic Agent Skills spec), so coupling a skill is how an agent gets bundled scripted behavior. [1][5]

**Tools / hooks / commands.** Yes to all of these as frontmatter fields. The full supported set: `name`, `description`, `tools`, `disallowedTools`, `model`, `permissionMode`, `maxTurns`, `skills`, `mcpServers`, `hooks`, `memory`, `background`, `effort`, `isolation`, `color`, `initialPrompt`. [1]

- `tools` / `disallowedTools`: allowlist / denylist of tool access. [1]
- `mcpServers`: attach MCP servers (inline definition or reference by name), scoped to the subagent. [1]
- `hooks`: lifecycle hooks scoped to the subagent (`PreToolUse`, `PostToolUse`, `Stop`, etc.), each of `type: command` running a shell command. [1]
- `initialPrompt`: auto-submitted first user turn; "Commands and skills are processed," so it can invoke a slash command. [1]

**Can it run / reference a script.** Yes, directly. The documented `hooks` mechanism runs an arbitrary command, e.g. `command: "./scripts/validate-readonly-query.sh"` on `PreToolUse`. The doc ships a full bash validation-script example. [1] So the agent file can deterministically run a script at a tool-lifecycle point without the model deciding to.

**Determinism angle.** Two idiomatic paths, both first-class: (a) attach a `hooks` command that runs a script at a deterministic lifecycle point (the doc's own `PreToolUse` read-only-query validator), and (b) couple a skill via `skills:` that bundles a `scripts/` directory the agent runs. Determinism is not prompt-only here; it is configurable in the agent definition. [1]

**Net.** More than instructions. A Claude Code subagent can carry tool scoping, MCP servers, lifecycle hooks that execute scripts, preloaded skills (which can themselves carry scripts), and persistent memory. It can both reference and trigger code. [1]

## OpenAI Codex CLI

**File vs folder.** A custom agent is a single standalone TOML file, not a folder. "Custom agents are defined as standalone TOML files under `~/.codex/agents/` for personal agents or `.codex/agents/` for project-scoped agents." [2]

**Coupled skills.** Yes. The field is `[[skills.config]]` (a TOML array-of-tables). Each entry has a `path` pointing at a `SKILL.md` plus an `enabled` boolean:

```toml
[[skills.config]]
path = "/Users/me/.agents/skills/docs-editor/SKILL.md"
enabled = false
```

So a Codex agent couples skills by pointing at their `SKILL.md`. [2] Skills under the Anthropic spec are folders that can bundle scripts, so this is the path to scripted behavior. (Uncertainty: the Codex subagents page shows the field and the `SKILL.md` path convention but does not itself spell out that skills contain scripts; the script-bundling property comes from the Agent Skills spec the format follows. [2][5])

**Tools / hooks / commands.** Supported optional fields: `name`, `description`, `developer_instructions` (required trio), then `nickname_candidates`, `model`, `model_reasoning_effort`, `sandbox_mode`, `mcp_servers`, `skills.config`. The doc also notes "other supported `config.toml` keys" may be included, since custom agents act as config layers for the spawned session. `mcp_servers` attaches MCP servers (example: `[mcp_servers.openaiDeveloperDocs] url = "https://developers.openai.com/mcp"`). No `tools` or `hooks` field is documented on the agent file itself. [2]

**Can it run / reference a script.** Not directly on the agent file (no hooks/command field documented). Indirectly: a coupled skill can bundle a script. [2][5]

**Determinism angle.** Idiomatic path is to couple a skill via `[[skills.config]]` whose `SKILL.md` documents a bundled script for the agent to run. There is no agent-level hook to force a command. Determinism rides on the skill, not the agent file. [2]

**Net.** More than instructions, but lighter than Claude Code on the agent file itself. The TOML can set model, reasoning effort, sandbox mode, MCP servers, and coupled skills; it triggers code only through coupled skills, not through a native hook/command field. [2]

## opencode

**File vs folder.** An agent is a single Markdown file with YAML frontmatter (or alternatively a block in `opencode.json`), not a folder. "Agents can be configured in two ways: in your opencode.json config file, or by defining agents using markdown files. The markdown file name becomes the agent name." Locations: `~/.config/opencode/agents/` (global) and `.opencode/agents/` (project). [3]

**Coupled skills.** No dedicated `skills:` coupling field. opencode has first-party Agent Skills: skills are discovered on-demand via a native `skill` tool ("Skills are loaded on-demand via the native `skill` tool... agents call the tool like `skill({ name: "git-release" })`"). Which skills an agent may use is controlled by allow/deny/ask permission patterns in `opencode.json` or in agent frontmatter, not by an inject-this-skill field. So an agent is granted access to skills, but does not preload a named skill into its prompt the way Claude Code's `skills:` does. [4]

**Tools / hooks / commands.** Documented agent frontmatter fields: `description`, `mode` (`primary` / `subagent` / `all`), `model`, `temperature`, `top_p`, `steps`, `disable`, `prompt`, `permission`, `hidden`, `color`, plus task/skill permission patterns. Tool access is expressed through the `permission` system (allow/ask/deny for `edit`, `bash`, `webfetch`, the `task` tool for invoking subagents, and the skill tool) rather than a bare `tools` attach list on the markdown agent. There is no native per-agent `hooks` field; opencode hooks/automation live in plugins (npm/TypeScript packages). [3][4]

**Can it run / reference a script.** Not via an agent-file hook. The route is skills: opencode skills follow the Anthropic Agent Skills spec, so a skill is a folder that can bundle a `scripts/` directory plus `references/`. "Skills can instruct agents to run shell commands and bundle reusable scripts in a `scripts/` directory." The agent runs those via the bash tool, with relative paths resolved from the skill directory. [6][7] So a script reaches the agent through a granted skill, gated by the agent's bash permission.

**Determinism angle.** Couple-a-skill-that-has-a-script, where coupling means granting the agent access to the skill (permission) and the skill's `SKILL.md` lists a bundled script to run. The agent file itself is prompt-plus-permissions; deterministic procedure lives in the skill's script. (For deeper automation, a plugin can run code on events, but that is not part of the agent markdown definition.) [3][4][6][7]

**Net.** More than a bare prompt: the agent markdown carries mode, model params, and a permission matrix (tools, bash, subagent-spawn, skills). It does not embed or directly trigger a script, but it can be granted skills that bundle and run scripts. [3][4][6]

## Cursor

**File vs folder.** A subagent is a single Markdown file with YAML frontmatter, not a folder. Created at `.cursor/agents/<name>.md` (project, committable) or `~/.cursor/agents/` (global); the doc notes Cursor also reads `.claude/agents/` and `.codex/agents/` equivalents. [8]

**Coupled skills.** No. There is no `skills` field on a Cursor subagent. Skills are presented as a separate, parallel mechanism, not something the agent couples: the doc suggests "consider using a skill instead" for single-purpose tasks, framing skills as an alternative to subagents rather than an attachment. [8] (Uncertainty: the public subagents page documents a small field set; if Cursor adds a skills-attach field later it is not in the current doc as of access date.)

**Tools / hooks / commands.** Documented subagent frontmatter is a small set: `name`, `description`, `model` (`inherit` or a specific id), `readonly` (boolean), `is_background` (boolean). Subagents inherit tools from the parent: "Subagents inherit all tools from the parent, including MCP tools from configured servers." There is no documented `tools` allowlist, `hooks`, or slash-command field on the subagent file itself. [8]

**Can it run / reference a script.** Not from the agent definition. No hook/command/script field is documented on the subagent file. [8]

**Determinism angle.** Effectively prompt-only at the agent level. The subagent file carries a system prompt, a model choice, and a couple of booleans; it cannot embed a script or a hook. Deterministic scripted behavior in Cursor lives in skills or rules, which are separate from the subagent definition, and the agent has no field to bind one. [8]

**Net.** Closest to instructions-only of the four. A Cursor subagent is a prompt plus model/readonly/background flags and inherited tools; it does not carry or trigger code directly. [8]

## Cross-harness notes

- Every harness uses a single definition file, not a bundle. Claude Code, opencode, and Cursor use Markdown + YAML frontmatter; Codex uses TOML. [1][2][3][8]
- Skills are the shared vehicle for scripted determinism. In all harnesses that support skills, a skill is a folder that can bundle scripts (Anthropic Agent Skills spec), and that is the portable way to give an agent a fixed scripted procedure. [5][6][7]
- The coupling strength differs: Claude Code `skills:` preloads full skill content; Codex `[[skills.config]]` binds skills by `SKILL.md` path; opencode grants skill access via permissions and discovers via a `skill` tool; Cursor does not bind skills to the agent at all. [1][2][4][8]
- Only Claude Code exposes a native, agent-level `hooks` field that runs a command at tool-lifecycle points, making it the one harness where the agent file itself (not a coupled skill) can deterministically execute a script. [1]

## Sources

[1] Create custom subagents - Claude Code Docs. https://code.claude.com/docs/en/sub-agents (accessed 2026-06-26)
[2] Subagents - Codex, OpenAI Developers. https://developers.openai.com/codex/subagents and https://developers.openai.com/codex/subagents.md (accessed 2026-06-26)
[3] Agents - opencode. https://opencode.ai/docs/agents/ (accessed 2026-06-26)
[4] Agent Skills - opencode. https://opencode.ai/docs/skills/ (accessed 2026-06-26)
[5] Skills concept / Agent Skills spec, referenced via Claude Code and Codex skills docs. https://code.claude.com/docs/en/skills (accessed 2026-06-26)
[6] Agent Skills - opencode (skills can bundle scripts and references directories). https://opencode.ai/docs/skills/ (accessed 2026-06-26)
[7] Using scripts in skills - Agent Skills spec. https://agentskills.io/skill-creation/using-scripts (accessed 2026-06-26)
[8] Subagents - Cursor Docs. https://cursor.com/docs/subagents and https://cursor.com/docs/subagents.md (accessed 2026-06-26)
