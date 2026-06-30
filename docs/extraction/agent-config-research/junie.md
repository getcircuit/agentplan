# Junie custom subagents: file vs. config

Research question: is a standalone `.junie/agents/<name>.md` file enough for Junie to
discover and use a subagent, or is a config/registration/enablement step also required?

Sources (accessed 2026-06-27):

- Custom subagents — https://junie.jetbrains.com/docs/junie-cli-subagents.html
- Add and configure extensions — https://junie.jetbrains.com/docs/junie-cli-extensions.html
- Junie IDE plugin (AI Assistant help) — https://www.jetbrains.com/help/ai-assistant/junie-agent.html

## 1. Definition: file form vs. config form

Subagents are defined **exclusively** as Markdown files with YAML frontmatter. The docs
state verbatim: "Subagents are Markdown files with YAML metadata stored in the
`.junie/agents/` or `.agents/` directory."

There is **no config-file form**. The documentation describes no `config.json` entry, no IDE
settings registration, and no enable/disable list for defining or registering agents. Junie
does have a settings file (`~/.junie/settings.json`) and a `config.json` with things like
guidelines-location, but **nothing in the subagents docs gates agents through it**. The `.md`
file's own YAML frontmatter is the complete definition (fields seen: `name`, `description`,
`tools`, `disallowedTools`, `mcpServers`, `model`, `reasoningLevel`, `maxTurns`, `skills`,
`allowPromptArgument`).

Discovery locations (verbatim from the docs):

- Project scope: `.junie/agents/` and `.agents/`
- User scope: `~/.junie/agents/` and `~/.agents/` (macOS/Linux);
  `%USERPROFILE%\.junie\agents\` and `%USERPROFILE%\.agents\` (Windows)

## 2. Is the file alone sufficient? (auto-available vs. register/enable)

**Yes — the file alone is sufficient for the CLI.** Discovery is automatic by directory scan:
"Junie CLI looks for custom subagent `*.md` files in the following locations" (project + user
scope). There is no separate registration, enablement, or config.json entry step. Dropping a
correctly-formed `.md` file into one of the scanned directories makes the subagent
auto-available to the CLI.

The settings/`config.json` surface does not gate agents — it carries other concerns
(guidelines location, etc.). Agents are not listed in or toggled by any enablement config.

## 3. Usage / invocation

Subagents are invoked **automatically only**, never manually: "Unlike custom slash commands,
custom subagents cannot be invoked manually via slash commands. They are only called
automatically through delegation." The main agent matches a task against each subagent's
`name` + `description` and delegates. So availability depends only on the file being present
in a scanned directory and on having a usable name/description — not on any config beyond the
file.

Import flow (confirms the directory requirement): "If your project already has agent files
from other tools (`.cursor/agents/`, `.claude/agents/`, or `.codex/agents/`), Junie CLI
detects such files when opening the project and suggests importing them into Junie's
`.junie/agents/` directory automatically." This implies the file must live in a
Junie-scanned directory (`.junie/agents/` or `.agents/`) to be used — sibling
`.cursor/.claude/.codex` agent files are _not_ used in place; they are copied/imported into
`.junie/agents/`. So "anywhere" is not enough; the path matters.

## 4. Key question: does materializing only the file work in CLI AND IDE plugin?

- **CLI: yes, fully.** A materialized `.junie/agents/<name>.md` (or `.agents/<name>.md`) is
  auto-discovered and delegated to. No registration, no IDE-settings enablement, no
  config.json entry needed.
- **IDE plugin: unconfirmed / likely not supported.** The entire custom-subagents feature is
  documented only under **Junie CLI**. The JetBrains AI Assistant IDE help page for Junie does
  **not** mention custom subagents, `.junie/agents/`, or `.agents/` at all — its only
  agent-instruction surface is the project `AGENTS.md` guidelines file. So as documented,
  subagents read as a **CLI-only feature**. There is no evidence the IDE plugin discovers or
  uses `.junie/agents/` subagent files.

### Verdict

**File-vs-config:** Subagents are file-only. There is no config.json / IDE-settings form to
define, register, or enable them.

**Is-file-sufficient (CLI vs IDE):**

- CLI — **yes**, the file alone is fully sufficient; discovery is automatic by directory scan
  and invocation is automatic delegation.
- IDE plugin — **no documented support**; the feature appears CLI-only, and the file alone is
  not known to activate any subagent in the IDE.

**Materializing only files is enough?** For the Junie **CLI**, yes — that is the entire
mechanism, nothing else is missing. For the Junie **IDE plugin**, materializing the file is
likely a no-op (feature undocumented/unsupported there). The one hard requirement is the
**path**: the file must sit in `.junie/agents/` or `.agents/` (or the user-scope equivalents),
not in an arbitrary location or a sibling tool's agents directory.
