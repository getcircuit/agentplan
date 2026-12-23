---
description: 'agentplan config and CLI reference: agentplan.jsonc keys, extends, harnesses and detection, MCP servers, skills, harness files, settings keys, every command, exit codes, troubleshooting, and upgrading to 2.0.'
---

# agentplan usage

This document is the reference for `agentplan.jsonc` and the `agentplan`
command. Run `agentplan docs usage` to read it offline.

## Contents

- [Install](#install)
- [Config file and discovery](#config-file-and-discovery)
  - [A config in your home folder](#a-config-in-your-home-folder)
- [extends](#extends)
- [harnesses and detection](#harnesses-and-detection)
  - [Supported harnesses](#supported-harnesses)
- [Git and teams](#git-and-teams)
  - [Your setup on top of the team's](#your-setup-on-top-of-the-teams)
- [What agentplan changes](#what-agentplan-changes)
- [mcp servers](#mcp-servers)
- [sources.instructions](#sourcesinstructions)
- [sources.skills and skill preferences](#sourcesskills-and-skill-preferences)
- [sources.customAgents](#sourcescustomagents)
- [sources.harnessFiles](#sourcesharnessfiles)
- [sources.settings](#sourcessettings)
- [CLI commands](#cli-commands)
- [Troubleshooting](#troubleshooting)
- [Upgrading to 2.0](#upgrading-to-20)

## Install

agentplan needs Node 24 or newer on macOS or Linux; on Windows, use WSL2:

```sh
curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh
```

The script checks the download against the release's published hashes and, if
needed, adds its bin directory to your `PATH` in your shell startup file, or
prints the line to add when it cannot. Pass
options after `sh -s --`: `--version 2.0.0` pins a version, `--no-modify-path`
leaves startup files alone, and `--bin-dir <dir>` installs elsewhere. Run
`agentplan update` to upgrade later.

## Config file and discovery

Every command looks for `agentplan.jsonc`, then `agentplan.json`, starting in
the current directory and walking up through parent folders, Git repositories
included. The search stops before your home directory, so a project under home
never picks up `~/agentplan.jsonc`; discovery finds it only for commands run
in the home directory itself, though `--config` can name it from anywhere. Outside home, the search continues to `/`. Pass
`--config <path>` to choose a file; to start a new project inside a folder that
already has a config, run `agentplan generate --config ./agentplan.jsonc`.

If no config exists, `agentplan generate` writes a starter `agentplan.jsonc`
and `agentplan.schema.json` in the current directory, with every detected
harness enabled, and stops. List your instruction files in
`sources.instructions` before you run it again. A hand-written
`AGENTS.md` stays untouched: rename it, for example to `rules.md`, and list
that name. With `--json` it prints `{ configPath, starter: true, dryRun, files }`,
where `files` lists the config and schema it wrote, or on a dry run would
write. With `--config other.jsonc`, the starter is `other.jsonc` with
`other.schema.json`, and the next run needs the same `--config`.

The config accepts these top-level keys:

| Key         | Type                                       | Purpose                                                      |
| ----------- | ------------------------------------------ | ------------------------------------------------------------ |
| `$schema`   | string                                     | Editor schema. Use `"./agentplan.schema.json"`.              |
| `extends`   | string or string[]                         | Base configs to inherit                                      |
| `sources`   | object                                     | Instructions, skills, custom agents, harness files, settings |
| `skills`    | `Record<key, "enabled"\|"disabled">`       | Which skills are on                                          |
| `harnesses` | `Record<HarnessId, "enabled"\|"disabled">` | Which harnesses receive files                                |
| `mcp`       | `Record<name, server>`                     | MCP servers                                                  |

`generate` and `doctor` reject a key they do not know, at the root, in
`sources` and in `sources.skills`, and name it in the error.

An omitted `skills` means no preferences. Any other value that is not an
object, `null` included, fails `generate` and `doctor`, in `agentplan.jsonc` and
in every `extends` base.

agentplan writes `agentplan.lock.json` and `agentplan.schema.json` next to the
config. Do not edit them, and keep the lock: it records a hash of every file,
entry, and key agentplan wrote and the target of every link it made, and
agentplan changes only what those records cover. A file that already holds
exactly what agentplan would write, or a link that already points where
agentplan would point it, is taken over and recorded.

### A config in your home folder

A `~/agentplan.jsonc` gives you one personal setup for the whole machine, for
example from a private repository cloned as `~/ai`. Discovery finds it only
for commands run in your home folder.

There, agentplan writes each enabled agent's user-level instruction file, the
one the agent reads in every project. No single home file reaches every agent, so
a home config writes no shared `~/AGENTS.md`, and it removes a `~/AGENTS.md`, `~/CLAUDE.md` or
`~/GEMINI.md` it wrote before. A hand-written one stays. If you linked a home
file to one of those, such as `~/.claude/CLAUDE.md` to `~/CLAUDE.md`,
agentplan leaves the link alone and keeps the file it reads, with the usual
ownership checks, even when that file's own agent is disabled. The file gets
its own agent's text when that agent is enabled, otherwise the text of the
agent reading it. When it cannot give a reader that reader's own text, such as
Claude-only text in `~/.claude/CLAUDE.md` read by Codex, generate warns; remove
the link to have agentplan write the user-level file itself.

<!-- BEGIN GENERATED home-instructions-table (yarn gen:support-table) -->

| Agent          | User-level instruction file          |
| -------------- | ------------------------------------ |
| OpenCode       | `~/.config/opencode/AGENTS.md`       |
| Claude Code    | `~/.claude/CLAUDE.md`                |
| Codex          | `~/.codex/AGENTS.md`                 |
| Cursor         | none                                 |
| Junie          | `~/.junie/AGENTS.md`                 |
| Gemini         | `~/.gemini/GEMINI.md`                |
| GitHub Copilot | `~/.copilot/copilot-instructions.md` |
| Pi             | `~/.pi/agent/AGENTS.md`              |
| Antigravity    | `~/.gemini/GEMINI.md`                |

<!-- END GENERATED home-instructions-table -->

These are each agent's default locations; an agent setting that moves its
folder, such as `CODEX_HOME` or `COPILOT_HOME`, is not followed. The Junie
CLI reads `~/.junie/AGENTS.md`. Cursor keeps user rules in its settings, so
a home config writes no instructions for it, and generate says so.

Gemini CLI and Antigravity share `~/.gemini/GEMINI.md`. Either harness can
keep the file active. Only a home config links `~/.gemini/config/skills` to
`~/.agents/skills` and writes Antigravity servers to `~/.gemini/config/mcp_config.json`.
When adding a server, agentplan initializes a missing or blank Antigravity
file and leaves malformed JSON untouched. For existing Gemini-only sources,
see [Migrating Gemini-only home instructions](instructions.md#migrating-gemini-only-home-instructions).
In projects Antigravity reads `AGENTS.md` and `.agents/skills/` directly.

Other skills, MCP entries and settings use the same relative paths as in a
project. Most of those are also where the agents read user-level setup:
`~/.agents/skills/`, the `~/.claude/skills` link, `~/.claude/settings.json`,
`~/.codex/config.toml`, `~/.gemini/settings.json`, `~/.cursor/mcp.json` and
`~/.junie/mcp/mcp.json`. Some are not, so their agents ignore them at home:

- Claude Code MCP servers go to `~/.mcp.json`, which Claude Code reads only in
  sessions started in your home folder. agentplan never writes
  `~/.claude.json`; add user-level servers with `claude mcp add --scope user`.
- OpenCode reads `~/.config/opencode/opencode.json`, not `~/opencode.json`.
- Pi reads `~/.pi/agent/settings.json`, not `~/.pi/settings.json`.
- Copilot's `.vscode/mcp.json` and `.vscode/settings.json` are workspace
  files, not VS Code's or the Copilot CLI's user-level ones.

In a home config, `sources.harnessFiles` cannot target a user-level instruction
file, because `generate` writes it.

To pick up changes from another machine, pull the source repository and run
`agentplan generate` in your home folder again; agentplan copies files and does
not watch them.

## extends

`extends` names one base config or a list of them. Paths resolve from the
directory of your `agentplan.jsonc`; absolute paths and `~/` work too.

```jsonc
{
  "extends": "../team-ai/agentplan.base.jsonc",
}
```

Every base must exist for everyone who runs `generate`, so do not list a
personal base in a shared config. A missing instruction file, by contrast, is
only a notice and does not stop `generate`.

Paths inside a base resolve from your config's folder too, not from the
base's. A base shared from another repository therefore writes its paths the
way the projects see them, such as `../team-ai/rules.md`, or with `~/`. The
same rule lets a base name a file that sits beside each person's config, such
as `AGENTS.user.md`, and each person gets their own.

agentplan reads each base in list order, then your config on top:

- `harnesses`, `mcp`, and `skills` merge by key. A later layer replaces an
  earlier one's value for the same key.
- Source lists (`sources.instructions`, `sources.skills`,
  `sources.customAgents`) concatenate, bases first.
- `sources.harnessFiles` and `sources.settings` let a later layer repoint or drop an
  inherited entry; see their sections.
- If your config sets `skills["*"]`, the bases' skill preferences are dropped
  entirely.

Inheritance is one level deep. A base that declares its own `extends` gets a
`config-base-truncated-extends` warning, and its parent is not read. A missing
base is a `config-base-not-found` error, a base that does not parse is a
`config-base-malformed-json` error, and a base with an unknown key is a
`config-unknown-key` error. Each base's `skills` and `mcp` values are checked
on their own before the merge, so a mistake in a base is an error naming that
base even when a later layer replaces the key. Every command that reads bases
(`generate`, `doctor`, `list`, `skills generate`, `skills doctor`,
`skills list`, `skills sources`) reports such a base and exits 1; the dashboard
shows it as an issue.

## harnesses and detection

A harness is a tool such as Claude Code or Codex; the agents it runs,
including your custom agents, are what the files configure. `harnesses` turns
each harness on or off for every surface it has: instructions, skills,
subagents, harness files, settings, and MCP entries. Values are `"enabled"` or
`"disabled"`. A harness you leave out is enabled when its config folder or file
exists under `$HOME`:

| `HarnessId`   | Detected by                                   |
| ------------- | --------------------------------------------- |
| `antigravity` | `~/.gemini/config` or `~/.gemini/antigravity` |
| `claude-code` | `~/.claude` or `~/.claude.json`               |
| `codex`       | `~/.codex`                                    |
| `copilot`     | `~/.copilot`                                  |
| `cursor`      | `~/.cursor`                                   |
| `gemini`      | A Gemini CLI file under `~/.gemini` (below)   |
| `junie`       | `~/.junie`                                    |
| `opencode`    | `~/.config/opencode`                          |
| `pi`          | `~/.pi/agent`                                 |

Gemini CLI detection requires at least one of `settings.json`, `oauth_creds.json`,
`google_accounts.json`, `projects.json` or `trustedFolders.json` under `~/.gemini`.
The folder itself and the shared `GEMINI.md` do not count. If you use Gemini
CLI without those files, set `"gemini": "enabled"` in `harnesses`.

Detection depends on the home directory of whoever runs `generate`, so two
people can get different files from the same config. In a shared repository,
list every harness in `harnesses`; the starter config already does.

### Supported harnesses

The Bridge column says whether agentplan writes a bridge for the harness; the
others read `AGENTS.md` and `.agents/skills/` themselves. Paths starting with
`~/` apply only to home configs. Secret reference is
the environment reference each MCP file expands; see [Secrets](#secrets).

<!-- BEGIN GENERATED support-table (yarn gen:support-table) -->

| Harness       | Bridge    | Instruction file       | Skills                    | MCP artifact                       | Secret reference | Settings                |
| ------------- | --------- | ---------------------- | ------------------------- | ---------------------------------- | ---------------- | ----------------------- |
| `opencode`    | no        | native `AGENTS.md`     | —                         | `opencode.json`                    | `{env:TOKEN}`    | `opencode.json`         |
| `claude-code` | yes       | `CLAUDE.md`            | `.claude/skills`          | `.mcp.json`                        | `${TOKEN}`       | `.claude/settings.json` |
| `codex`       | no        | native `AGENTS.md`     | —                         | `.codex/config.toml`               | none             | `.codex/config.toml`    |
| `cursor`      | no        | native `AGENTS.md`     | —                         | `.cursor/mcp.json`                 | `${env:TOKEN}`   | —                       |
| `junie`       | yes       | `.junie/guidelines.md` | `.junie/skills`           | `.junie/mcp/mcp.json`              | `${env:TOKEN}`   | —                       |
| `gemini`      | yes       | `GEMINI.md`            | —                         | `.gemini/settings.json`            | `${TOKEN}`       | `.gemini/settings.json` |
| `copilot`     | no        | native `AGENTS.md`     | —                         | `.vscode/mcp.json`                 | `${env:TOKEN}`   | `.vscode/settings.json` |
| `pi`          | no        | native `AGENTS.md`     | —                         | —                                  | —                | `.pi/settings.json`     |
| `antigravity` | home only | native `AGENTS.md`     | `~/.gemini/config/skills` | `~/.gemini/config/mcp_config.json` | none             | —                       |

<!-- END GENERATED support-table -->

MCP entries need one more condition: at least one server must be declared,
and servers declared in a base config count.

```mermaid
flowchart LR
  T{"harnesses.&lt;harnessId&gt; set?"} -->|"enabled"| E
  T -->|"disabled"| X
  T -->|no| D{"global config dir under $HOME?"}
  D -->|yes| E[enabled]
  D -->|no| X[disabled]
  E --> M{"any MCP server declared? (base counts)"}
  M -->|no| B[bridges only, no MCP file]
  M -->|yes| W[bridges + MCP entries]
```

Disabling a harness removes the entries, keys, and files agentplan wrote for it.
Anything you edited stays. Run `agentplan list` to see every harness: whether
it is detected now, whether it is enabled and why (`config`, `detected`, or
`undetected`), and whether its bridge is written.

## Git and teams

Commit `agentplan.jsonc`, `agentplan.lock.json`, `agentplan.schema.json`, and
the files `generate` writes. A fresh clone then passes `agentplan doctor`, and
`agentplan generate` reports `No changes.` as long as `harnesses` lists every
harness. A `sources.settings` value that starts with `~` expands to each
person's home directory, so the settings file it lands in differs per person.

### Your setup on top of the team's

When generated files are committed, the instructions they were built from are
committed with them, so personal notes would reach the whole team. To combine the
team's setup with each person's own, commit sources instead of outputs:

- The team commits its instruction files and a base config, for example in
  `team/`, and ignores the config, lock, schema and generated files at the
  root.
- Each person keeps an uncommitted root `agentplan.jsonc` that extends the
  base, adds their own sources, and picks their agents and skills.
- The base can list a personal file such as `AGENTS.user.md`. It resolves
  beside each person's config, and a person without one gets a notice.

```jsonc
// agentplan.jsonc, not committed
{
  "extends": "team/agentplan.base.jsonc",
  "sources": { "instructions": ["~/ai/this-project.md"] },
  "harnesses": { "claude-code": "enabled", "codex": "enabled" },
}
```

Each agent's generated instruction file then holds the team's rules followed
by yours. The cost: a fresh clone has no agent files until its owner adds a
root config and runs `agentplan generate`; without that config, the first run
only writes a starter.

A repository that commits its generated files has no place for one person's
notes yet. Agents differ in which extra local file they read, and some replace
the shared file with it instead of adding to it, so no single output works for
every agent.

## What agentplan changes

agentplan changes only what its lock says it wrote. In files you share with
it, such as `.mcp.json` or `.claude/settings.json`, it owns single entries and
keys and keeps the rest of the file as you wrote it. `agentplan clean` removes
only what still matches the lock and never deletes `agentplan.jsonc`.

| On the next run, an item that...           | agentplan...                                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| matches its hash in the lock               | updates or removes it                                                                                                         |
| is an instruction file or skill you edited | leaves it alone, and `generate` exits `1`                                                                                     |
| is an MCP entry or settings key you edited | leaves it alone and hands it to you                                                                                           |
| has no lock record                         | leaves it alone, unless it already holds what agentplan would write or, with no lock at all, starts with the generated header |

A hand-written `CLAUDE.md` or other instruction file you already have stays
yours, and that agent keeps reading it; `generate` and `doctor` warn with
`bridge-unowned`. A hand-written `AGENTS.md` is preserved too, and `generate`
exits `1` with `Generate incomplete.` To switch either to agentplan, move its
content into an instruction source, delete the file, and run `generate`.
[architecture.md](architecture.md#ownership) lists which existing files
agentplan adopts.

## mcp servers

`mcp` maps a server name to its definition. A server with `command` is local
(stdio); a server with `url` is remote (HTTP). Setting `type` is an error, and
a server cannot have both. Every server goes to every enabled harness that
supports MCP; a server cannot be limited to some harnesses.

```jsonc
{
  "mcp": {
    "docs": {
      "command": "node",
      "args": ["scripts/docs-server.js"],
      "env": { "DOCS_ROOT": "./docs" },
      "timeoutMs": 5000,
    },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "oauth": { "scopes": ["repo"] },
    },
    "internal-search": { "enabled": false },
  },
}
```

| Field                           | Applies to | Notes                                            |
| ------------------------------- | ---------- | ------------------------------------------------ |
| `command`, `args`, `cwd`, `env` | local      | `command` makes the server local                 |
| `url`, `headers`, `oauth`       | remote     | `url` must be http or https                      |
| `oauth`                         | remote     | `true`, `false`, or `{ "resource"?, "scopes"? }` |
| `timeoutMs`                     | both       | Positive number, in milliseconds                 |
| `enabled`                       | both       | Defaults to `true`                               |

Server names start with a letter or digit and contain only letters, digits,
`.`, `_`, and `-`.

Not every harness has every field. OpenCode keeps `cwd`, sets its startup, catalog,
and execution timeouts from `timeoutMs`, and maps OAuth scopes to `oauth.scope`.
Codex keeps `cwd`, `timeoutMs` (as
`startup_timeout_ms`), and `oauth.scopes` and `oauth.resource`. Claude Code,
Cursor, Junie, Gemini CLI, and Copilot drop `cwd`, `timeoutMs`, and `oauth`.
Those tools ask you to authorize a remote server when they first use it.
Antigravity also drops those fields. Pi has no MCP support.

Claude Code asks you to approve `.mcp.json` servers before it starts them.
Codex reads `.codex/config.toml` only in a project you trusted in Codex, and
`doctor` warns when it is not (`codex-project-untrusted`). A home config is
not checked, since `~/.codex/config.toml` is Codex's own config. Gemini CLI 0.22 and
earlier reject remote entries.

### Secrets

agentplan copies `env` and `headers` values into each file exactly as written
and never resolves them. Each harness expands its own environment reference,
listed in the [support table](#supported-harnesses)'s Secret reference column
(Junie reads `$TOKEN` in `env` and `${env:TOKEN}` in `headers`), and Codex
expands none. Antigravity has no documented expansion syntax. Treat its
values as literals.

`doctor` reports a value that looks like a literal
credential in a managed entry of a git-tracked file as
`mcp-owned-entry-secret-literal` (`codex-secret-literal` for Codex).

For a server that needs a credential, prefer one the harnesses sign in to with
OAuth, or declare it in each tool's own user-level config instead of
`agentplan.jsonc`. These values never appear in the lock, `list`, or `doctor`
output.

### Override, disable, and remove a server

An `mcp` entry in your config replaces the inherited server of the same name
completely; agentplan does not merge `env`, `headers`, or `oauth`. To change one
field, restate the whole server.

- Set only `enabled`, and optionally `timeoutMs`, to turn an inherited server
  off or back on without changing its connection settings. This also works across bases in `extends`.
- To remove a server, delete its key and run `agentplan generate`. agentplan
  removes the entry from each file where it still matches the lock.

OpenCode writes a complete server under `mcp.servers` with `disabled: true`.
If agentplan has no command or URL, it skips the OpenCode entry and warns: a
server defined in another OpenCode file may still start. Codex writes
`enabled = false`, even without connection details. Other tools omit disabled
servers.

On the first 2.0 `generate`, agentplan moves every entry the 1.x lock records
from `mcp.<name>` to `mcp.servers.<name>`, edits included. If both locations
contain the same name, it leaves both alone and warns.

## sources.instructions

`sources.instructions` lists the files, globs, and exclusions that become
`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and `.junie/guidelines.md`. See
[instructions.md](instructions.md), or run `agentplan docs instructions`.

## sources.skills and skill preferences

A skill is a folder with a `SKILL.md`. Its frontmatter needs a `name` made of
lowercase letters, digits, and dashes, and a `description`; the body after it
must not be empty. An optional `skillsets:` list makes the skill match
`skillset:<name>` keys. `sources.skills` lists the folders that hold skills, in
two groups:

```jsonc
{
  "sources": {
    "skills": {
      "global": [".agents/skills-src"],
      "scoped": ["*/skills"],
    },
  },
  "skills": {
    "*": "enabled",
    "web/skills/**": "disabled",
    "web-deploy": "enabled",
  },
}
```

- A `global` skill is copied into `.agents/skills/<name>` and keeps the
  skill's own name.
- A `scoped` skill gets the first folder of its source path as a prefix to its
  name: `web/skills/deploy` becomes `web-deploy`. agentplan writes a small
  `.agents/skills/web-deploy/SKILL.md` that points the agent at the source.

Claude Code and Junie get a symlink to `.agents/skills` (`.claude/skills`,
`.junie/skills`).

The `skills` map decides which skills are on. A key selects skills by name or
by path, where a skill's path is its folder relative to the project root, such
as `web/skills/deploy` (a source outside the project starts with `../`). A
skill that no key matches is off. When several keys match, the most specific
kind wins, from lowest to highest:

| Kind      | Key form                         | Selects                                      |
| --------- | -------------------------------- | -------------------------------------------- |
| default   | `*`                              | every skill                                  |
| path glob | a path with `*`, `web/**`, `**`  | skill folders whose path matches the glob    |
| name glob | a name with `*`, `web-*`         | skills whose public name matches the glob    |
| skillset  | `skillset:<name>`                | skills that list `<name>` under `skillsets:` |
| name      | a name without `*`, `web-deploy` | the skill with that public name              |
| path      | a path without `*`               | one skill folder                             |

An exact name beats a skillset, so you can turn one skill of a set on or off by
name. A name glob does not, so `mobile-*` never overrides a skillset. Here
`mobile-docs` is on and every other skill in the `mobile` skillset is off:

```jsonc
{
  "skills": {
    "mobile-*": "enabled",
    "skillset:mobile": "disabled",
    "mobile-docs": "enabled",
  },
}
```

Path globs work like instruction source globs: `*` matches within one folder
name and `**` matches across folders, so `web/skills/*` selects the skills
directly under `web/skills` and `web/**` also reaches nested ones. A trailing
`/**` also selects the skill at the folder it starts from, so `web/**` selects
a skill at `web` too, and `**` selects every skill, the one at the project
root included. A leading `./` is optional: `./web/**` and `web/**` are
the same key, so your config's `web/**` replaces a base's `./web/**`, and
`doctor` warns when one config has both. A key with any other `prefix:`, such
as `web:*`, is an error that names the key to use instead.

Within one kind, the key with more non-wildcard characters wins, then the key
with fewer `*`, then the first in file order. So `web-deploy-*` beats `web-*`,
and `web/*` beats `web/**`. `agentplan skills enable <key>` and
`agentplan skills disable <key>` edit this map, updating the key already
there when it differs only by a leading `./`, warn when another key also
matches, and regenerate skills. `agentplan skills list` shows the key that
decided each skill; its JSON `matchedBy` holds the key as written. Its
`globalSkills` field lists the skills in your home directory's
`~/.agents/skills` that this config does not manage; it is empty for a config
in your home folder, which writes that folder itself.

When two skills share a public name, the first one in source order is used,
unless it is disabled and a later copy is enabled, or a `file:<path>` value
pins one copy. A `"<name>": "file:<path>"` entry picks the folder used for that
skill name, even one outside `sources.skills`, and enables it unless a more
specific key disables it. `agentplan skills list` shows each skipped copy as `shadowed`
with the path of the copy used instead; a shadowed copy is never written to
`.agents/skills`.

### Repair a locally changed skill

agentplan keeps a copied skill as-is when its files no longer match the lock,
for example after an `npm install` inside it. `generate`, `doctor`, and
`skills list` then point to repair:

```sh
agentplan skills repair <name> --dry-run
agentplan skills repair <name>
```

Repair moves the whole skill folder to `.agentplan/skill-backups/`, prints the
backup path, and regenerates the skill from its source. Move any edits you
want to keep into the source. Repair needs a valid lock; run
`agentplan generate` first if it is missing.

## sources.customAgents

`sources.customAgents` lists extra folders, files, or globs that hold subagent
definitions. agentplan always reads `.agentplan/agents/` as well. See
[custom-agents.md](custom-agents.md), or run `agentplan docs custom-agents`.

## sources.harnessFiles

`sources.harnessFiles` copies whole UTF-8 text files into harness directories
unchanged: a Claude output style, a `statusline.sh`, a `.cursor/sandbox.json`. agentplan
owns each copied file and updates it when its source changes. A base config
can declare the set once for every project that extends it.

```jsonc
{
  "sources": {
    "harnessFiles": [
      { "from": "base/statusline.sh", "to": ".claude/statusline.sh" },
      { "from": "base/styles/**/*.md", "to": ".claude/output-styles/" },
      { "from": "base/.cursor/", "to": ".cursor/" },
    ],
  },
}
```

`from` is a file, a glob, or a folder written with a trailing `/` (every file
below it). It resolves from your config's directory, also when a base declares
it. Only `*` is a wildcard; braces are literal characters. A `to` ending in `/`
is a directory.

| `from`         | `to`      | Result                                                 |
| -------------- | --------- | ------------------------------------------------------ |
| file           | file      | Copied to `to`                                         |
| file           | directory | Copied into `to` under its own name                    |
| glob or folder | directory | Copied with its subfolders kept below the fixed prefix |
| glob or folder | file      | Error `harness-file-dir-to-file`                       |

A folder written without the trailing `/` is an error
(`harness-file-source-is-dir`). A missing literal file is an error; a glob that
matches nothing is a `harness-file-source-empty-match` warning.

### Allowed destinations

`to` must sit under `.claude`, `.codex`, `.cursor`, `.gemini`, `.junie`,
`.opencode`, or `.pi`. agentplan rejects, as `harness-file-target-rejected`:

- files it manages by entry or key: the MCP files and settings files in the
  [support table](#supported-harnesses)
- `.claude/agents` and `.codex/agents`, because Cursor reads them too
- anything under `.github` or `.vscode`, or outside a harness directory

agentplan reserves `.gemini/config/mcp_config.json` even in projects, where
it writes no Antigravity servers. A whole-file copy cannot target that path.
If an existing project lock claims it as a harness file, `clean` keeps both
the file and the claim.

Its own files (`AGENTS.md`, `agentplan.jsonc`, the lock, the schema,
`.gitignore`, `.agents/skills`) are `harness-file-target-reserved`.
This includes skills links and everything under them, such as `.claude/skills`
everywhere and `.gemini/config/skills` only at home.

### Override and drop under extends

A later layer changes an inherited entry by declaring the same `to`: a `from`
repoints it, and `{ "to": "...", "drop": true }` removes it. Each entry has
exactly one of `from` or `drop`. Two entries with the same `to` in one config
are an error. A drop that matches nothing is a warning. A drop matches the
exact `to` string, so it cannot remove one file from an inherited folder
mapping; drop the folder entry and declare the files you want.

```jsonc
// downstream agentplan.jsonc
{
  "extends": "./agentplan.default.json",
  "sources": {
    "harnessFiles": [
      { "from": "ci/statusline.sh", "to": ".claude/statusline.sh" },
      { "to": ".cursor/sandbox.json", "drop": true },
    ],
  },
}
```

### Executable files

A copy is executable when its source is. Run `chmod +x` on the source once.
`doctor` reports a copy whose executable bit differs from the source. A Git
clone with `core.fileMode=false` loses the source bit, so `doctor` keeps
reporting that difference there.

## sources.settings

`sources.settings` writes chosen top-level keys into a harness's own settings
file, such as `outputStyle` in `.claude/settings.json` or `model` in
`.codex/config.toml`. You and agentplan share the file: agentplan owns only the
keys it wrote, and every other key stays yours. The
[support table](#supported-harnesses) lists each harness's
settings file.

```jsonc
{
  "sources": {
    "settings": [
      { "from": "base/claude.keys.json", "to": ".claude/settings.json" },
      {
        "from": "base/codex.keys.toml",
        "to": ".codex/config.toml",
        "keys": ["model", "approval_policy"],
      },
    ],
  },
}
```

- `from` is a fragment file in the target's format: JSONC for a JSON target,
  TOML for `.codex/config.toml`. Its root must be an object.
- `to` must be a harness settings file.
- `keys` narrows ownership to those top-level keys. Without it, the entry owns
  every top-level key in the fragment, so keys added to or removed from the
  fragment follow on the next run. An empty `keys` list, or one with a
  non-string member, is an error.
- A string value that starts with `~` or `~/` becomes a path under the home
  directory of whoever runs `generate`.

A key that the same file's MCP block uses (`mcp`, `mcpServers`,
or `mcp_servers`) is reserved: `settings-reserved-key`.

### Arrays inside owned keys

When an owned value contains an array, such as Claude's `permissions.allow`,
agentplan owns the elements it added, not the whole array. Your elements stay
in place and the fragment's are added after them. When the fragment drops an
element, agentplan removes it. agentplan does not put back an element you
removed, and does not claim an element you wrote that equals one in the
fragment. These cases produce a `settings-array-merge-declined` warning, never
an overwrite. A key keeps this element-level ownership when the fragment later
drops its arrays: agentplan removes its own elements, writes the new value's
parts, and leaves yours in place.

TOML files have limits:

| TOML shape                                                                      | Result                                             | Diagnostic                                  |
| ------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------- |
| Datetime agentplan would write                                                  | Key left untouched                                 | `settings-array-merge-datetime-unsupported` |
| `[[x]]` anywhere in file                                                        | Whole write declined                               | `settings-write-declined`                   |
| Array of inline tables                                                          | Whole write declined                               | `settings-write-declined`                   |
| Owned array that spans lines                                                    | Rewritten on one line; comments inside it are lost | none                                        |
| Array that spans lines with a nested array or inline table on a line of its own | Whole write declined                               | `settings-write-declined`                   |

agentplan never edits a settings or MCP file that is itself a symbolic link,
such as one a dotfile manager created. It leaves the file as it is and names
the link and its target in `settings-write-declined` or
`mcp-owned-entry-write-declined`.

### Edits, removal, and clean

If you edit an owned key, it becomes yours: `generate` reports it as
`preserved` and keeps updating the others. A key that existed before agentplan first wrote it
stays yours. Removing an entry from the config removes its keys from the file
when they still match the lock. `clean` removes owned keys and array elements
but never deletes the file.

### Override and drop under extends

Ownership is per file and key. A later layer that owns the same key in the same
file replaces the inherited entry for that key. `{ "to": "...", "drop": [...] }`
stops inheriting the named keys; `drop` must list at least one key, and an
entry has `from` or `drop`, never both. The same file and key twice in one
config is an error.

```jsonc
// downstream agentplan.jsonc
{
  "extends": "./agentplan.default.json",
  "sources": {
    "settings": [{ "to": ".codex/config.toml", "drop": ["approval_policy"] }],
  },
}
```

## CLI commands

Run `agentplan help` for the full flag list.

| Flag              | Commands                                                                                      | Effect                                       |
| ----------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `--config <path>` | all project commands                                                                          | Use this config instead of searching for one |
| `--dry-run`       | `generate`, `clean`, `skills generate`, `skills repair`, `uninstall`                          | Report the plan without writing or removing  |
| `--json`          | `generate`, `clean`, `doctor`, `list`, `skills list`, `skills sources`, `update`, `uninstall` | Print JSON on stdout                         |
| `--text`          | `generate`, `clean`, `doctor`, `list`, `skills list`, `skills sources`                        | Force text output                            |

`generate`, `clean`, and `doctor` print text unless you pass `--json`. `list`,
`skills list`, and `skills sources` print text in a terminal and JSON in a
pipe. Progress and diagnostics go to stderr, so stdout holds only the report.
The text reports of `doctor` and `skills doctor` also go to stderr; `doctor
--json` goes to stdout. `agentplan <command> --help` prints one command's
usage and flags.
The CLI honors `NO_COLOR` and `FORCE_COLOR`, and prints plain lines in CI or a
pipe.

### generate

Writes every output, then the lock and schema. Each report row names a file,
or a `file :: entry` pair for an MCP entry or settings key, with one of these
states:

| State       | Meaning                                                          |
| ----------- | ---------------------------------------------------------------- |
| `written`   | Created or updated                                               |
| `removed`   | Deleted because the config no longer asks for it                 |
| `linked`    | Symlink created, such as `.claude/skills`                        |
| `unlinked`  | Symlink removed                                                  |
| `unchanged` | Already correct; shown only in JSON                              |
| `preserved` | You edited it, so agentplan left it alone                        |
| `missing`   | Already gone when `clean` tried to remove it; shown only in JSON |

A run with nothing to change prints `No changes.` If an instruction file you
edited blocks an update, `generate` prints `Generate incomplete.`, still applies
the other updates, and exits `1`. To regenerate that file, copy any edits you
want to keep into an instruction source, then move the file aside and rerun. An
edited MCP entry or settings key becomes yours and does not fail the run.

`generate` writes nothing and exits `1` when the lock cannot be read: restore
it from version control. Deleting it instead makes every MCP entry, settings
key, custom agent, and harness file agentplan wrote yours; only instruction
files and skills are taken back. It also stops on a lock a newer agentplan wrote, such as after a
branch switch, instead of rewriting it as an older version; upgrade agentplan
with `agentplan update`. A 1.x lock does not stop it; see
[Upgrading to 2.0](#upgrading-to-20).

### clean

Removes what `generate` wrote, using the lock. It deletes the files, symlinks,
skills, and subagents agentplan owns, removes its entries and keys from shared
files, and removes `AGENTS.md` when it still matches. Shared files such as
`.mcp.json` stay, with your content intact. Anything you edited is reported as
`preserved (user-edited)`.

When everything was removed, `clean` deletes the lock and schema. When
something was preserved, it keeps a lock that covers only what survived, prints
`lock retained`, and exits `1`. With no lock, it prints `Nothing to clean` and
exits `0`. If the lock cannot be read, or another agentplan version wrote it,
`clean` removes nothing and exits `1`. For a 1.x lock, follow
[Upgrading to 2.0](#upgrading-to-20) first, since its first `generate`
overwrites edited files; for a lock from a newer agentplan, upgrade agentplan.

To stop using agentplan in a project, run `agentplan clean`, check what it
preserved, then delete your config file.

### doctor

Checks every output against the config and sources and prints a verdict. An
edited MCP entry is a warning (`owned-entry-drifted`) until the next `generate`
hands it to you; an edited instruction file is an error
(`owned-artifact-drifted`). An unreadable lock (`lock-unreadable`) and a lock
from a newer agentplan (`lock-schema-version`) are errors; a 1.x lock is a
`lock-schema-version` warning. Warnings do not fail the run.

In CI, install with `--no-modify-path --bin-dir <dir>`, using a directory on
the job's `PATH`, and run `agentplan doctor`: it exits `1` on errors, such as
an instruction file that no longer matches its sources.

### list

Prints instruction sources, every harness and whether it is on and why, MCP
servers and the harnesses that receive them, and a skills summary. It reads
the lock, so run `generate` first. The JSON form lists all eight harnesses
under `harnesses`, each with `detected` (probed now), `enabled`, `reason`, and
`bridge` (`none`, `written`, or `not-written`). For a config in the home
folder, `homeInstructions` reports the harness's user-level instruction file the
same way; it is `null` elsewhere. Then come per-server
`desiredHarnesses`, `materializedHarnesses`, and `omittedHarnesses` lists and
the managed entries.

### ui

```sh
agentplan ui [--no-open]
```

Opens a browser dashboard for skills, skillsets, MCP servers, instruction
sources, and harnesses. Each edit saves `agentplan.jsonc` and regenerates
immediately. The dashboard adds instruction sources for every harness;
entries limited to some harnesses need a JSONC edit. The server listens only on
`127.0.0.1` and requires a per-launch token in the URL. `--no-open` prints the
URL instead of opening a browser.

### skills

`skills generate`, `skills doctor`, and `skills list` do what `generate`,
`doctor`, and `list` do, for skills only. They and `skills sources` check the
whole config the way `generate` does, so an invalid `harnesses` or `mcp`
section fails them too. `skills generate` exits 1 when it preserves a skill
package it could not update, as `generate` does. `skills generate` refuses an
unreadable lock and one another agentplan version wrote, and `skills doctor`
reports each of those as an error. `skills list` accepts `--enabled` or
`--disabled`. `skills sources` prints the skill folders after `extends`.
`skills enable`, `skills disable`, and `skills repair` are described in
[sources.skills](#sourcesskills-and-skill-preferences).

### update and uninstall

`agentplan update` installs the latest release; `agentplan update <version>`
picks one, and `--force` reinstalls or downgrades. Once a day agentplan checks for a
newer release in the background and prints a notice in an interactive terminal;
set `AGENTPLAN_NO_UPDATE_NOTIFIER` or `NO_UPDATE_NOTIFIER` to turn it off. It
is always off when `CI` is set. Both read public GitHub releases without
signing in; when `GH_TOKEN` or `GITHUB_TOKEN` is set, agentplan sends it to
GitHub, which raises the rate limit. `agentplan uninstall` removes the
installed CLI. It asks first only in a terminal; with `-y`, `--json`, or no
terminal, such as an agent's shell, it removes at once. It keeps every
project's config and generated files. Pass `--install-root <path>` if you
installed it somewhere other than the default.

### docs and version

`agentplan docs` lists the bundled guides and `agentplan docs <topic>` prints
one. `agentplan version` prints the version.

### Exit codes

| Command                            | `0`                            | `1`                                                                        |
| ---------------------------------- | ------------------------------ | -------------------------------------------------------------------------- |
| `generate`                         | Success or no-op               | Any error, a blocked update, or a skill needing repair                     |
| `clean`                            | Everything removed, or no lock | Something was preserved, or the lock is unreadable or from another version |
| `doctor`                           | No errors (warnings allowed)   | At least one error                                                         |
| `skills generate`, `skills doctor` | As `generate` and `doctor`     | As `generate` and `doctor`                                                 |
| `list`                             | Report printed                 | No lock yet, or a lock that is unreadable or from another version          |
| any                                |                                | Unknown command or bad arguments                                           |

`--dry-run` exits `1` for the errors and blocked updates it finds while
planning; a few, such as a file where a folder must go, show only in the real
run.

## Troubleshooting

| Symptom                                                 | Cause and fix                                                                                                                             |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A harness's MCP file is not written                     | The harness is off (not detected, not in `harnesses`) or no server is declared. Check `agentplan list`, then set `harnesses.<harnessId>`. |
| `generate` keeps reporting an MCP entry as `preserved`  | You edited it, so it is yours. To hand it back, delete the entry from the tool's file, then run `generate`.                               |
| `generate` exits `1` with `Generate incomplete.`        | An instruction file you edited blocks its update. Copy your edits into an instruction source, move the file aside, and rerun.             |
| A removed server is still in a tool's file              | The entry was edited before removal, so agentplan kept it. Delete it by hand.                                                             |
| `generate` stops with `Cannot read agentplan.lock.json` | The lock is corrupt. Restore it from version control; see [generate](#generate) for what deleting it gives up.                            |
| `generate` stops on a lock `from a newer agentplan`     | A newer agentplan wrote the lock, for example on another branch. Upgrade with `agentplan update`.                                         |
| `doctor` fails with `skills must be an object`          | Make `skills` an object such as `{}`, or remove the key.                                                                                  |

## Upgrading to 2.0

[Migrating to agentplan 2.0](migrating-to-2.0.md) walks through every renamed
key, the new skill keys, and what the first 2.0 `generate` does with files 1.x
wrote. `agentplan docs migrating-to-2.0` prints it offline.
