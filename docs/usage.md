---
description: 'agentplan config and CLI reference: agentplan.jsonc keys, extends, targets and detection, MCP servers, skills, native files, settings keys, every command, exit codes, and troubleshooting.'
---

# agentplan usage

This document is the reference for `agentplan.jsonc` and the `agentplan`
command. Run `agentplan docs usage` to read it offline.

## Contents

- [Config file and discovery](#config-file-and-discovery)
- [extends](#extends)
- [targets and detection](#targets-and-detection)
- [Git and teams](#git-and-teams)
- [mcp servers](#mcp-servers)
- [sources.instructions](#sourcesinstructions)
- [sources.skills and skill preferences](#sourcesskills-and-skill-preferences)
- [sources.customAgents](#sourcescustomagents)
- [sources.files](#sourcesfiles)
- [sources.settings](#sourcessettings)
- [CLI commands](#cli-commands)
- [Troubleshooting](#troubleshooting)

## Config file and discovery

Every command looks for `agentplan.jsonc`, then `agentplan.json`, starting in
the current directory and walking up until your home directory. Pass
`--config <path>` to choose a file. If no config exists, `agentplan generate`
writes a starter `agentplan.jsonc` in the current directory and tells you to
add instruction sources.

The config accepts these top-level keys:

| Key       | Type                                     | Purpose                                              |
| --------- | ---------------------------------------- | ---------------------------------------------------- |
| `$schema` | string                                   | Editor schema. Use `"./agentplan.schema.json"`.      |
| `extends` | string or string[]                       | Base configs to inherit                              |
| `sources` | object                                   | Instructions, skills, custom agents, files, settings |
| `skills`  | `Record<key, "enabled"\|"disabled">`     | Which skills are on                                  |
| `targets` | `Record<AgentId, "enabled"\|"disabled">` | Which harnesses receive files                        |
| `mcp`     | `Record<name, server>`                   | MCP servers                                          |

`doctor` reports an unknown top-level key as an error. `generate` ignores it,
so a config shared across branches keeps working with an older agentplan.
`doctor` also requires a `skills` object, even an empty one.

agentplan writes `agentplan.lock.json` and `agentplan.schema.json` next to the
config. Do not edit them, and keep the lock: it records a hash of every file,
entry, and key agentplan wrote, and agentplan changes only what those records
cover.

## extends

`extends` names one base config or a list of them. Paths resolve from the
directory of your `agentplan.jsonc`; absolute paths and `~/` work too.

```jsonc
{
  "extends": ["./team.agentplan.json", "~/personal.agentplan.json"],
}
```

agentplan reads each base in list order, then your config on top:

- `targets`, `mcp`, and `skills` merge by key. A later layer replaces an
  earlier one's value for the same key.
- Source lists (`sources.instructions`, `sources.skills`,
  `sources.customAgents`) concatenate, bases first.
- `sources.files` and `sources.settings` let a later layer repoint or drop an
  inherited entry; see their sections.
- If your config sets `skills["*"]`, the bases' skill preferences are dropped
  entirely.

Inheritance is one level deep. A base that declares its own `extends` gets a
`config-base-truncated-extends` warning, and its parent is not read. A missing
base is a `config-base-not-found` error and a base that does not parse is a
`config-base-malformed-json` error; both stop the run.

## targets and detection

`targets` turns each harness on or off for every surface it has: instructions,
skills, subagents, files, settings, and MCP entries. Values are `"enabled"` or
`"disabled"`. A harness you leave out is enabled when its config directory
exists under `$HOME`:

| `AgentId`    | Detected by                     |
| ------------ | ------------------------------- |
| `claudeCode` | `~/.claude` or `~/.claude.json` |
| `codex`      | `~/.codex`                      |
| `copilot`    | `~/.copilot`                    |
| `cursor`     | `~/.cursor`                     |
| `gemini`     | `~/.gemini`                     |
| `junie`      | `~/.junie`                      |
| `opencode`   | `~/.config/opencode`            |
| `pi`         | `~/.pi/agent`                   |

Detection depends on the home directory of whoever runs `generate`, so two
people can get different files from the same config. In a shared repository,
list every harness in `targets`; the starter config already does.

MCP entries need one more condition: at least one server must be declared,
and servers declared in a base config count.

```mermaid
flowchart LR
  T{"targets.&lt;agentId&gt; set?"} -->|"enabled"| E
  T -->|"disabled"| X
  T -->|no| D{"global config dir under $HOME?"}
  D -->|yes| E[enabled]
  D -->|no| X[disabled]
  E --> M{"any MCP server declared? (base counts)"}
  M -->|no| B[bridges only, no MCP file]
  M -->|yes| W[bridges + MCP entries]
```

Disabling a harness removes the entries, keys, and files agentplan wrote for it.
Anything you edited stays. Run `agentplan list` to see which harnesses are on
and why.

## Git and teams

Commit `agentplan.jsonc`, `agentplan.lock.json`, `agentplan.schema.json`, and
the files `generate` writes. A fresh clone then passes `agentplan doctor`, and
`agentplan generate` reports `No changes.` as long as `targets` lists every
harness. A `sources.settings` value that starts with `~` expands to each
person's home directory, so the settings file it lands in differs per person.

## mcp servers

`mcp` maps a server name to its definition. A server with `command` is local
(stdio); a server with `url` is remote (HTTP). Setting `type` is an error, and
a server cannot have both.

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
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" },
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

Not every tool has every field. OpenCode keeps `cwd`, `timeoutMs` (as
`timeout`), and `oauth`. Codex keeps `cwd`, `timeoutMs` (as
`startup_timeout_ms`), and `oauth.scopes` and `oauth.resource`. Claude Code,
Cursor, Junie, Gemini, and Copilot drop `cwd`, `timeoutMs`, and `oauth`; those
tools ask you to authorize a remote server when they first use it. Pi has no
MCP support.

### Secrets

Put secrets in `env` or `headers` as environment references, never as literal
values. agentplan copies `env` and `headers` values into each file exactly as
written; it does not translate `${VAR}` into each tool's own reference syntax.
These values never appear in the lock, `list`, or `doctor` output. `doctor`
reports a literal secret inside a managed entry of a git-tracked file as an
`mcp-owned-entry-secret-literal` error.

### Override, disable, and remove a server

An `mcp` entry in your config replaces the inherited server of the same name
completely; agentplan does not merge `env`, `headers`, or `oauth`. To change one
field, restate the whole server.

- `{ "enabled": false }` alone turns an inherited server off. It may not carry
  connection fields.
- `{ "enabled": true }` alone turns an inherited server back on.
- To remove a server, delete its key and run `agentplan generate`. agentplan
  removes the entry from each file where it still matches the lock.

Files with an `mcpServers` or `servers` map leave a disabled server out.
OpenCode and Codex write it as an entry with `enabled = false`.

## sources.instructions

`sources.instructions` lists the files, globs, and exclusions that become
`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and `.junie/guidelines.md`. See
[instructions.md](instructions.md), or run `agentplan docs instructions`.

## sources.skills and skill preferences

A skill is a folder with a `SKILL.md`. `sources.skills` lists the folders that
hold skills, in two groups:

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
    "web:*": "disabled",
    "web:deploy": "enabled",
  },
}
```

- A `global` skill is copied into `.agents/skills/<name>`.
- A `scoped` skill takes its namespace from the first directory of its path
  (`web/skills/deploy` is `web:deploy`). agentplan writes a small
  `.agents/skills/web-deploy/SKILL.md` that points the agent at the source.

Claude Code and Junie get a symlink to `.agents/skills` (`.claude/skills`,
`.junie/skills`).

The `skills` map decides which skills are on. A skill that no key matches is
off. When several keys match, the most specific kind wins, from lowest to
highest:

| Kind          | Key form               | Selects                                      |
| ------------- | ---------------------- | -------------------------------------------- |
| default       | `*`                    | every skill                                  |
| source        | `source:<path>`        | every skill under a source path              |
| group         | `<namespace>:*`        | a namespace                                  |
| cross-cutting | `*:<name>` or `<name>` | a skill name in every namespace              |
| skillset      | `skillset:<name>`      | skills that list `<name>` under `skillsets:` |
| exact         | `<namespace>:<name>`   | one scoped skill                             |

Within one kind, the key with more non-wildcard characters wins, then the
first in file order. `agentplan skills enable <key>` and
`agentplan skills disable <key>` edit this map, warn when another key also
matches, and regenerate skills. `agentplan skills list` shows the key that
decided each skill.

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

## sources.files

`sources.files` copies whole files into harness directories byte for byte: a
Claude output style, a `statusline.sh`, a `.cursor/sandbox.json`. agentplan
owns each copied file and updates it when its source changes. A base config
can declare the set once for every project that extends it.

```jsonc
{
  "sources": {
    "files": [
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
| glob or folder | file      | Error `native-file-dir-to-file`                        |

A folder written without the trailing `/` is an error
(`native-file-source-is-dir`). A missing literal file is an error; a glob that
matches nothing is a `native-file-source-empty-match` warning.

### Allowed destinations

`to` must sit under `.claude`, `.codex`, `.cursor`, `.gemini`, `.junie`,
`.opencode`, or `.pi`. agentplan rejects, as `native-file-target-rejected`:

- files it manages by entry or key: the MCP files and settings files in the
  [support table](../README.md#supported-harnesses)
- `.claude/agents` and `.codex/agents`, because Cursor reads them too
- anything under `.github` or `.vscode`, or outside a harness directory

Its own files (`AGENTS.md`, `agentplan.jsonc`, the lock, the schema,
`.gitignore`, `.agents/skills`) are `native-file-target-reserved`.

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
    "files": [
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
[support table](../README.md#supported-harnesses) lists each harness's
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
`mcp_servers`, or VS Code's `inputs`) is reserved: `settings-reserved-key`.

### Arrays inside owned keys

When an owned value contains an array, such as Claude's `permissions.allow`,
agentplan owns the elements it added, not the whole array. Your elements stay
in place and the fragment's are added after them. When the fragment drops an
element, agentplan removes it. agentplan does not put back an element you
removed, and does not claim an element you wrote that equals one in the
fragment. These cases produce a `settings-array-merge-declined` warning, never
an overwrite.

TOML files have limits:

| TOML shape                     | Result                            | Diagnostic                                  |
| ------------------------------ | --------------------------------- | ------------------------------------------- |
| Datetime agentplan would write | Key left untouched                | `settings-array-merge-datetime-unsupported` |
| `[[x]]` anywhere in file       | Whole write declined              | `settings-write-declined`                   |
| Array of inline tables         | Whole write declined              | `settings-write-declined`                   |
| Multi-line owned array         | Declined; put it back on one line | `settings-write-declined`                   |

### Edits, removal, and clean

If you edit an owned key, agentplan stops managing that key, warns once, and
keeps updating the others. A key that existed before agentplan first wrote it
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
| `--config <path>` | all workspace commands                                                                        | Use this config instead of searching for one |
| `--dry-run`       | `generate`, `clean`, `skills generate`, `skills repair`, `uninstall`                          | Report the plan without writing or removing  |
| `--json`          | `generate`, `clean`, `doctor`, `list`, `skills list`, `skills sources`, `update`, `uninstall` | Print JSON on stdout                         |
| `--text`          | `generate`, `clean`, `doctor`, `list`, `skills list`, `skills sources`                        | Force text output                            |

`generate`, `clean`, and `doctor` print text unless you pass `--json`. `list`,
`skills list`, and `skills sources` print text in a terminal and JSON in a
pipe. Progress and diagnostics go to stderr, so stdout holds only the report.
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
the other updates, and exits `1`. To regenerate that file, move your copy aside
and rerun. An edited MCP entry or settings key becomes yours and does not fail
the run.

### clean

Removes what `generate` wrote, using the lock. It deletes the files, symlinks,
skills, and subagents agentplan owns, removes its entries and keys from shared
files, and removes `AGENTS.md` when it still matches. Shared files such as
`.mcp.json` stay, with your content intact. Anything you edited is reported as
`preserved (user-edited)`.

When everything was removed, `clean` deletes the lock and schema. When
something was preserved, it keeps a lock that covers only what survived, prints
`lock retained`, and exits `1`. With no lock, it prints `Nothing to clean` and
exits `0`. If the lock cannot be read, `clean` removes nothing.

### doctor

Checks every output against the config and sources and prints a verdict. An
edited MCP entry is a warning (`owned-entry-drifted`) until the next `generate`
hands it to you; an edited instruction file is an error
(`owned-artifact-diverged`). Warnings do not fail the run.

### list

Prints instruction sources, which harnesses are on and why, MCP servers and
the harnesses that receive them, and a skills summary. It reads the lock, so
run `generate` first. The JSON form adds per-server target lists and the
managed entries.

### ui

```sh
agentplan ui [--no-open]
```

Opens a browser dashboard for skills, skillsets, MCP servers, instruction
sources, and harness targets. Each edit saves `agentplan.jsonc` and
regenerates immediately. The dashboard adds instruction sources for every
harness; targeted entries need a JSONC edit. The server listens only on
`127.0.0.1` and requires a per-launch token in the URL. `--no-open` prints the
URL instead of opening a browser.

### skills

`skills generate`, `skills doctor`, and `skills list` do what `generate`,
`doctor`, and `list` do, for skills only. `skills list` accepts `--enabled` or
`--disabled`. `skills sources` prints the skill folders after `extends`.
`skills enable`, `skills disable`, and `skills repair` are described in
[sources.skills](#sourcesskills-and-skill-preferences).

### update and uninstall

`agentplan update` installs the latest release; `--target <version>` picks
one, and `--force` reinstalls or downgrades. Once a day agentplan checks for a
newer release in the background and prints a notice in an interactive terminal;
set `AGENTPLAN_NO_UPDATE_NOTIFIER` or `NO_UPDATE_NOTIFIER` to turn it off. It
is always off when `CI` is set. `agentplan uninstall` removes the
installed CLI after a confirmation prompt (`-y` skips it). It keeps every
project's config and generated files.

### docs and version

`agentplan docs` lists the bundled guides and `agentplan docs <topic>` prints
one. `agentplan version` prints the version.

### Exit codes

| Command    | `0`                            | `1`                                                    |
| ---------- | ------------------------------ | ------------------------------------------------------ |
| `generate` | Success, no-op, or dry run     | Any error, a blocked update, or a skill needing repair |
| `clean`    | Everything removed, or no lock | Something was preserved, or the lock is unreadable     |
| `doctor`   | No errors (warnings allowed)   | At least one error                                     |
| `list`     | Report printed                 | No lock yet                                            |
| any        |                                | Unknown command or bad arguments                       |

## Troubleshooting

| Symptom                                                | Cause and fix                                                                                                                       |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| A tool's MCP file is not written                       | The harness is off (not detected, not in `targets`) or no server is declared. Check `agentplan list`, then set `targets.<agentId>`. |
| `generate` keeps reporting an MCP entry as `preserved` | You edited it, so it is yours. Restore the original value or delete the entry, then run `generate` to hand it back.                 |
| `generate` exits `1` with `Generate incomplete.`       | An instruction file you edited blocks its update. Move the file aside and rerun.                                                    |
| A removed server is still in a tool's file             | The entry was edited before removal, so agentplan kept it. Delete it by hand.                                                       |
| `doctor` fails with `skills must be an object`         | Add `"skills": {}` to `agentplan.jsonc`.                                                                                            |
