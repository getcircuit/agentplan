# Subagent capabilities beyond the prompt: Junie, Gemini CLI, GitHub Copilot, Pi

Extraction date: 2026-06-26. Every claim carries its source URL and that access date.
Where a claim could not be confirmed from an official or primary source it is labelled
UNCERTAIN. No em dashes used.

Scope: this document is the orthogonal companion to the directory/frontmatter notes in
`junie.md` and `copilot-gemini-pi.md`. It answers, per harness:

1. File vs folder: is a subagent a single `.md` file or a folder/bundle that can ship
   scripts, templates, and resources? Can it run or reference a script?
2. Coupled skills: can the agent definition attach skills (a `skills:` field or similar)?
   Skills are folders that can contain scripts, so a coupled skill is the route to
   deterministic scripted behavior. The exact field name and semantics are quoted.
3. Tools, hooks, commands: can the definition attach tools, hooks, slash commands, or
   other executable capability beyond the prompt?
4. Determinism angle: the idiomatic way to give the agent deterministic behavior (run a
   script, apply a fixed procedure) rather than re-inferring it each time.
5. Net: is the agent essentially instructions only, or can it carry/trigger code?

---

## Junie (JetBrains)

### 1. File vs folder

A subagent is a SINGLE `.md` file. The docs state: "Subagents are Markdown files with
YAML metadata stored in the `.junie/agents/` or `.agents/` directory." There is no agent
bundle: the agent file itself ships no scripts, templates, or resources.
(https://junie.jetbrains.com/docs/junie-cli-subagents.html, 2026-06-26)

The agent file cannot directly run or reference a script of its own. It reaches scripts
only indirectly, by coupling a skill (see below) or by a tool that runs shell (`Bash` is
a built-in tool group, so a granted agent can execute commands the model decides to run).
(https://junie.jetbrains.com/docs/junie-cli-subagents.html, 2026-06-26)

### 2. Coupled skills: YES, field `skills`

Junie subagents have a `skills` frontmatter field, type `List<String>`, documented as
"IDs/names of agent skills to load for the subagent worker."
(https://junie.jetbrains.com/docs/junie-cli-subagents.html, 2026-06-26)

This is the load-bearing capability. A Junie agent skill IS a folder that can bundle
executable scripts. Skill layout (project scope `.junie/skills/<skill-name>/`, user scope
`~/.junie/skills/<skill-name>/`):

```
.junie/skills/
  my-skill/
    SKILL.md        # required: metadata + instructions
    scripts/        # optional: executable scripts, e.g. setup.sh
    templates/      # optional: code/document templates
    checklists/     # optional: any supporting files
```

"Subdirectories are optional and can contain any supporting files (checklists, scripts,
templates, etc.) that Junie CLI can read when needed." And critically: "Junie follows the
skill instructions, loading referenced materials or executing bundled scripts as needed."
(https://junie.jetbrains.com/docs/agent-skills.html, 2026-06-26)

So a subagent's `skills:` list points at folders that can carry and run scripts. The agent
is a prompt; the coupled skill is the code carrier.

### 3. Tools, hooks, commands

- Tools: `tools` (allowlist) and `disallowedTools` (denylist), over groups such as `Read`,
  `Bash`, `Glob`, `Grep`, `Write`, `Edit`, `WebSearch`, `AskUserQuestion`.
- MCP: `mcpServers` (allowlist of exposed servers).
- Slash commands: a subagent CANNOT be invoked via slash command. "They are only called
  automatically through delegation."
- Hooks: none documented at the subagent level.
- Extensions (the bundle format) can package "any combination of: Agent skills, MCP
  servers, Subagents, Custom slash commands, Guidelines," but that is the extension as a
  whole, not the single subagent file.
  (https://junie.jetbrains.com/docs/junie-cli-subagents.html and
  https://junie.jetbrains.com/docs/junie-cli-extensions.html, 2026-06-26)

### 4. Determinism angle

Couple a skill that bundles a script. The skill's `scripts/` folder is the documented,
first-class path to deterministic behavior: Junie executes the bundled script rather than
re-inferring the procedure. Prompt-only constraints ("return file paths and exact symbol
names", "no refactors") are the docs' lesser fallback for shaping output without a script.
(https://junie.jetbrains.com/docs/agent-skills.html and
https://junie.jetbrains.com/docs/junie-cli-subagents.html, 2026-06-26)

### 5. Net

The subagent file is instructions only, but it CAN trigger code by coupling a skill via
`skills:`, and a Junie skill is a folder that can carry and execute scripts. So in
practice a Junie agent can carry deterministic code, one indirection away.

---

## Gemini CLI

### 1. File vs folder

A subagent is a SINGLE `.md` file with YAML frontmatter: project `.gemini/agents/*.md`,
user `~/.gemini/agents/*.md`. "The body of the markdown file becomes the agent's System
Prompt." No folder/bundle form, no shipped scripts, templates, or resources.
(https://geminicli.com/docs/core/subagents/, 2026-06-26)

The agent file cannot reference a script of its own. It can run shell only if a shell tool
is in its `tools` list and the model chooses to call it.

### 2. Coupled skills: NO

There is NO `skills` field and no skills concept documented for Gemini CLI subagents. The
full documented frontmatter is: `name`, `description`, `kind`, `tools`, `mcpServers`,
`model`, `temperature`, `max_turns`, `timeout_mins`. None attaches a skill folder.
(https://geminicli.com/docs/core/subagents/, 2026-06-26)

There is therefore no built-in mechanism to attach a script-carrying skill bundle to a
Gemini subagent.

### 3. Tools, hooks, commands

- Tools: `tools` array (allowlist, supports wildcards `*`, `mcp_*`, `mcp_<server>_*`).
  Main-agent grants do NOT inherit; each subagent must list its own.
- MCP: `mcpServers` (inline, isolated to that agent).
- Hooks: none documented at the subagent level.
- Slash commands: not attachable in the subagent definition.
  (https://geminicli.com/docs/core/subagents/, 2026-06-26)

### 4. Determinism angle

Prompt-plus-tool only. Determinism comes from the system-prompt body telling the model to
call a specific tool (e.g. a shell tool, or an MCP server that wraps the deterministic
work), plus `temperature` tuning. There is no skill-with-script coupling. The idiomatic
"run a fixed procedure" path is: expose the procedure as an MCP server or a shell command
and instruct the prompt to call it. The execution is still model-mediated, not a hard
script attached to the agent.
(https://geminicli.com/docs/core/subagents/, 2026-06-26)

### 5. Net

Essentially instructions only (a prompt) plus a tool allowlist. It can trigger code only
by the model deciding to call a granted tool or MCP server. No skill bundle, no agent-owned
script.

---

## GitHub Copilot (custom agents)

### 1. File vs folder

A custom agent is a SINGLE configuration file (`.agent.md`, or plain `.md`) with YAML
frontmatter; the body is the prompt (max 30,000 chars). The reference describes only the
single config file; it does NOT document a folder/bundle that ships scripts, templates, or
resources alongside the agent.
(https://docs.github.com/en/copilot/reference/custom-agents-configuration, 2026-06-26)

No setup/lifecycle scripts and no hooks are documented for the agent file.

### 2. Coupled skills: NO

There is NO `skills` field in the Copilot custom-agent spec. The documented frontmatter is:
`name`, `description` (required), `target`, `tools`, `model`, `disable-model-invocation`,
`user-invocable`, `infer` (retired), `mcp-servers`, `metadata`. No skill-folder coupling.
(https://docs.github.com/en/copilot/reference/custom-agents-configuration, 2026-06-26)

### 3. Tools, hooks, commands

- Tools: `tools` property controls which tools are available, "including those from MCP
  servers." Enabling a shell/execute tool lets the agent run commands.
- MCP: `mcp-servers` property, with each server's `type`, `command`, `args`, and env. This
  is the closest thing to attaching code: the agent can declare an MCP server whose
  `command` launches a process.
- Handoffs: `handoffs` defines agent-to-agent handoff targets (routing, not code).
- Hooks / slash commands / lifecycle scripts: NONE documented for the agent file.
  (https://docs.github.com/en/copilot/reference/custom-agents-configuration, 2026-06-26)

### 4. Determinism angle

Wrap the deterministic work in an MCP server (declared in `mcp-servers` with a `command`)
or grant a shell/execute tool, then instruct the prompt to call it. Determinism is
achieved by the declared MCP `command` running a real process, but invocation is still
model-mediated. There is no skill-with-script coupling and no fixed pre/post script.
(https://docs.github.com/en/copilot/reference/custom-agents-configuration, 2026-06-26)

### 5. Net

Instructions only plus a tool/MCP allowlist. It can trigger code by declaring an MCP
server whose `command` launches a process, or by a granted execute tool, but the agent
file itself carries no script and no skill bundle.

---

## Pi (tintinweb/pi-subagents)

Pi ships no built-in subagents; this is the `@tintinweb/pi-subagents` extension, the fork
that matches this task. Other forks (nicobailon, gotgenes) diverge. Findings below are read
from source and the project's reference docs. (Fork caveat carried over from
`copilot-gemini-pi.md`.)

### 1. File vs folder

A subagent is a SINGLE `.md` file. Source: `files = readdirSync(dir).filter(f =>
f.endsWith(".md"))` and `basename(file, ".md")` for the name. Project `.pi/agents/*.md`,
global `$PI_CODING_AGENT_DIR/agents/*.md`. The agent file is not a bundle and ships no
scripts of its own.
(https://github.com/tintinweb/pi-subagents/blob/master/src/custom-agents.ts and
https://deepwiki.com/tintinweb/pi-subagents/5.3-agent-configuration-properties, 2026-06-26)

### 2. Coupled skills: YES, field `skills` (alias `inherit_skills`)

Pi subagents couple skills via the `skills` frontmatter field (legacy alias
`inherit_skills`). Source parser: `skills: inheritField(fm.skills ?? fm.inherit_skills)`,
first defined wins. Type `true | string[] | false`. Semantics (the `inheritField`
function): omitted or `true` inherits all parent skills; `false`/`"none"`/empty inherits
none; a CSV/list inherits only the named skills. Note: this controls INHERITANCE of skills
into the agent, and a specific skill can be added to a child's available list.
(https://github.com/tintinweb/pi-subagents/blob/master/src/custom-agents.ts and
https://deepwiki.com/tintinweb/pi-subagents/5.3-agent-configuration-properties, 2026-06-26)

Pi skills are folders that can bundle scripts. The extension preloads named skills and
injects them into the agent system prompt, discovered from `.pi/skills/`, `.agents/skills/`,
and global locations, using the Pi-standard `<name>/SKILL.md` directory layout.
(https://github.com/tintinweb/pi-subagents, 2026-06-26)

Pi's own skill spec: "A skill is a directory with a `SKILL.md` file. Everything else is
freeform." Layout: `SKILL.md` plus `scripts/`, `references/`, `assets/`; agents "follow the
instructions, using relative paths to reference scripts and assets."
(https://hochej.github.io/pi-mono/coding-agent/skills/, 2026-06-26)

So Pi has the same indirection as Junie: agent file is a prompt, the coupled skill folder
carries and runs scripts.

### 3. Tools, hooks, commands

- Tools: `builtinToolNames` (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`),
  `disallowedTools` denylist, `extSelectors` (raw `ext:` entries). `bash` grants shell.
- Extensions: `extensions` (alias `inherit_extensions`), same `true | string[] | false`
  inheritance semantics, gating MCP and other extension tools.
- Isolation: `isolation: "worktree"` runs the agent in a temporary git worktree (FS
  sandbox, not a capability grant). `isolated: true` forces a hermetic specialist
  (`extensions: false` plus `skills: false`).
- Hooks / slash commands: not part of the per-agent frontmatter.
  (https://deepwiki.com/tintinweb/pi-subagents/5.3-agent-configuration-properties and
  https://github.com/tintinweb/pi-subagents/blob/master/src/custom-agents.ts, 2026-06-26)

### 4. Determinism angle

Couple a skill that bundles a script. Pi skills follow the Pi-standard SKILL.md folder
with a `scripts/` directory, and the agent references those scripts by relative path. The
`skills` frontmatter field is the idiomatic switch to attach that script-carrying skill to
the agent. The `bash` builtin makes execution possible. This is the same pattern as Junie:
agent prompt plus coupled skill folder equals deterministic scripted behavior.
(https://hochej.github.io/pi-mono/coding-agent/skills/ and
https://github.com/tintinweb/pi-subagents, 2026-06-26)

### 5. Net

The agent file is instructions only, but it CAN carry/trigger code by coupling a
script-bundling skill via `skills:` (alias `inherit_skills`). Same indirection-of-one as
Junie.

---

## Cross-harness summary

| Harness        | File vs folder     | Agent can carry/run scripts                          | Couple skills (field)                                                | Determinism verdict                                                                                      |
| -------------- | ------------------ | ---------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Junie          | single `.md`       | not in the file; via coupled skill or `Bash` tool    | YES, `skills:` (`List<String>`)                                      | Couple a skill whose `scripts/` runs; Junie executes bundled scripts. Strongest determinism path.        |
| Gemini CLI     | single `.md`       | no agent-owned script; only granted tools/MCP        | NO skills concept                                                    | Prompt + tool/MCP allowlist; model-mediated call to a shell tool or MCP. No script coupling.             |
| GitHub Copilot | single `.agent.md` | no agent-owned script; only `tools`/`mcp-servers`    | NO skills field                                                      | Declare an MCP server `command` or grant execute tool; model-mediated. No script coupling.               |
| Pi (tintinweb) | single `.md`       | not in the file; via coupled skill or `bash` builtin | YES, `skills:` (alias `inherit_skills`), `true \| string[] \| false` | Couple a SKILL.md skill with a `scripts/` dir; agent references scripts by relative path. Same as Junie. |

Headline: Junie and Pi are the two harnesses where an agent definition can couple a
SKILL.md skill folder that bundles and executes scripts, making "couple a skill with a
script" the idiomatic deterministic path. Gemini CLI and Copilot have no skills concept;
their only route to code is a granted tool or a declared MCP server, and invocation stays
model-mediated rather than a fixed attached procedure.

## Citations

- Junie custom subagents, https://junie.jetbrains.com/docs/junie-cli-subagents.html (2026-06-26)
- Junie agent skills, https://junie.jetbrains.com/docs/agent-skills.html (2026-06-26)
- Junie extensions, https://junie.jetbrains.com/docs/junie-cli-extensions.html (2026-06-26)
- Gemini CLI subagents, https://geminicli.com/docs/core/subagents/ (2026-06-26)
- GitHub Copilot custom agents configuration reference, https://docs.github.com/en/copilot/reference/custom-agents-configuration (2026-06-26)
- tintinweb/pi-subagents repo, https://github.com/tintinweb/pi-subagents (2026-06-26)
- tintinweb/pi-subagents discovery source `src/custom-agents.ts`, https://github.com/tintinweb/pi-subagents/blob/master/src/custom-agents.ts (2026-06-26)
- tintinweb/pi-subagents agent configuration properties (DeepWiki), https://deepwiki.com/tintinweb/pi-subagents/5.3-agent-configuration-properties (2026-06-26)
- Pi skills spec, https://hochej.github.io/pi-mono/coding-agent/skills/ (2026-06-26)
  </content>
  </invoke>
