# agentplan

agentplan turns one `agentplan.jsonc` into the instruction files, skills,
subagents, settings, and MCP server entries that Claude Code, Codex, Cursor,
Junie, Gemini, GitHub Copilot, OpenCode, and Pi each read. These tools are
harnesses: each one runs agents, including the custom agents you write. You
declare everything once; `agentplan generate` writes each harness's native
format and records a hash of everything it writes, so later runs update its
own output and leave your edits alone.

```mermaid
flowchart LR
  cfg["agentplan.jsonc (+ extends base)"] --> gen[agentplan generate]
  src["instruction files, skill folders, .agentplan/agents"] --> gen
  gen --> md[AGENTS.md]
  gen --> br["CLAUDE.md, GEMINI.md, skills, subagents"]
  gen --> mcp["server entries in .mcp.json, opencode.json, .codex/config.toml"]
  gen --> lock["agentplan.lock.json: hash of each thing written"]
  lock -. next run skips anything you edited .-> gen
```

## Install

You need Node 24 or newer on macOS or Linux; on Windows, use WSL2. agentplan
ships as a GitHub release and installs with `curl`, no GitHub account needed:

```sh
curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh
```

To pin a version, pass it to the script:

```sh
curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh -s -- --version 2.0.0
```

The script checks the download against the release's published hashes. When
its bin directory is not on your `PATH`, it adds it by appending a marked block
to your shell startup file, such as `~/.zshrc`. Pass `--no-modify-path` to
skip that and print the line to add yourself, or `--bin-dir <dir>` to install
somewhere else. Run `agentplan update` to upgrade later.

## Quick start

Write one instruction file, `AGENTS.base.md`, then create `agentplan.jsonc`
next to it:

```jsonc
{
  "$schema": "./agentplan.schema.json",
  "sources": {
    "instructions": ["AGENTS.base.md"],
  },
  "skills": {},
  "harnesses": {
    "claude-code": "enabled",
    "opencode": "enabled",
    "codex": "disabled",
    "copilot": "disabled",
    "cursor": "disabled",
    "gemini": "disabled",
    "junie": "disabled",
    "pi": "disabled",
  },
}
```

Preview the plan, write the files, then check them:

```sh
agentplan generate --dry-run
agentplan generate
agentplan doctor
```

`generate` writes:

- `AGENTS.md`, built from your instruction sources, which OpenCode reads
  directly
- `CLAUDE.md`, a bridge: a copy of the same instructions at the path Claude
  Code reads. agentplan writes a bridge only for a harness that does not read
  `AGENTS.md` or `.agents/skills/` directly.
- `.agents/skills/`, the skills directory, and `.claude/skills`, a bridge
  symlink to it
- `agentplan.lock.json`, the ownership record, and `agentplan.schema.json`, the
  editor schema

Running `generate` again with no changes reports `No changes.` Running it
without an `agentplan.jsonc` creates a starter config.

### Add an MCP server

Add an `mcp` entry and run `agentplan generate` again. The command below is a
placeholder; point it at your own server:

```jsonc
{
  "mcp": {
    "docs": {
      "command": "node",
      "args": ["path/to/your-mcp-server.js"],
    },
  },
}
```

agentplan then adds a `docs` entry to `.mcp.json` for Claude Code and to
`opencode.json` for OpenCode. [docs/usage.md](docs/usage.md#mcp-servers) lists
every server field.

## Your files are safe

agentplan changes only what its lock says it wrote. In files you share with
it, such as `.mcp.json` or `.claude/settings.json`, it owns single entries and
keys and keeps the rest of the file as you wrote it. `agentplan clean` removes
only what still matches the lock and never deletes `agentplan.jsonc`.

| On the next run, the item... | agentplan...                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| matches its hash in the lock | updates or removes it                                                                                                        |
| differs (you edited it)      | leaves it alone. An edited instruction file or skill blocks its update and `generate` exits `1`; anything else becomes yours |
| has no lock record           | never touches it                                                                                                             |

One exception: an `AGENTS.md` or instruction bridge such as `CLAUDE.md` with no
lock record is taken over when it already matches the output, or when it
starts with agentplan's generated header and there is no lock file yet. From
then on agentplan manages it like its own.

Upgrading from agentplan 1.x is the other exception: the first 2.0 `generate`
overwrites edits in every file the 1.x lock records. Read
[docs/migrating-to-2.0.md](docs/migrating-to-2.0.md) before you run it.

## Supported harnesses

`harnesses` turns each harness on or off. A harness you leave out of
`harnesses` is on when its config directory exists in your home directory, so
list every harness in a shared repository. The Bridge column says whether
agentplan writes a bridge for the harness; the others read `AGENTS.md` and
`.agents/skills/` natively.

<!-- BEGIN GENERATED support-table (yarn gen:support-table) -->

| Harness       | Bridge | Instruction file       | Skills           | MCP artifact            | Secret reference | Settings                |
| ------------- | ------ | ---------------------- | ---------------- | ----------------------- | ---------------- | ----------------------- |
| `opencode`    | no     | native `AGENTS.md`     | —                | `opencode.json`         | `{env:TOKEN}`    | `opencode.json`         |
| `claude-code` | yes    | `CLAUDE.md`            | `.claude/skills` | `.mcp.json`             | `${TOKEN}`       | `.claude/settings.json` |
| `codex`       | no     | native `AGENTS.md`     | —                | `.codex/config.toml`    | none             | `.codex/config.toml`    |
| `cursor`      | no     | native `AGENTS.md`     | —                | `.cursor/mcp.json`      | `${env:TOKEN}`   | —                       |
| `junie`       | yes    | `.junie/guidelines.md` | `.junie/skills`  | `.junie/mcp/mcp.json`   | `${env:TOKEN}`   | —                       |
| `gemini`      | yes    | `GEMINI.md`            | —                | `.gemini/settings.json` | `${TOKEN}`       | `.gemini/settings.json` |
| `copilot`     | no     | native `AGENTS.md`     | —                | `.vscode/mcp.json`      | `${env:TOKEN}`   | `.vscode/settings.json` |
| `pi`          | no     | native `AGENTS.md`     | —                | —                       | —                | `.pi/settings.json`     |

<!-- END GENERATED support-table -->

### Custom-agent support

A subagent is one Markdown file in `.agentplan/agents/`. agentplan writes it in
each harness's own format; see [docs/custom-agents.md](docs/custom-agents.md).
In the table, `Skip` means a `readonly: true` agent is withheld from that
harness, and `Drop` means `launchable: true` is ignored there.

<!-- BEGIN GENERATED custom-agent-support-table (yarn gen:support-table) -->

| Harness       | Artifact                           | Name         | Description         | Launchable                                           | Read-only                                                                                                                                                                                                                                                                                                 | Reads                  | Extension gate                                                      |
| ------------- | ---------------------------------- | ------------ | ------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------- |
| `opencode`    | `.opencode/agents/<name>.md`       | filename     | field `description` | `mode`: `false` → `subagent`; `mode`: `true` → `all` | `permission.*` = `deny`, `permission.read` = `allow`, `permission.glob` = `allow`, `permission.grep` = `allow`, `permission.list` = `allow`, `permission.lsp` = `allow`, `permission.webfetch` = `allow`, `permission.websearch` = `allow`, `permission.skill` = `allow`, `permission.question` = `allow` | —                      | —                                                                   |
| `claude-code` | `.claude/agents/<name>.md`         | field `name` | field `description` | `claude --agent <name>`                              | `tools` = `Read, Grep, Glob`                                                                                                                                                                                                                                                                              | —                      | —                                                                   |
| `codex`       | `.codex/agents/<name>.toml` (TOML) | field `name` | field `description` | Drop                                                 | Skip                                                                                                                                                                                                                                                                                                      | —                      | —                                                                   |
| `cursor`      | `.cursor/agents/<name>.md`         | field `name` | field `description` | Drop                                                 | field `readonly`                                                                                                                                                                                                                                                                                          | `claude-code`, `codex` | —                                                                   |
| `junie`       | `.junie/agents/<name>.md`          | field `name` | field `description` | Drop                                                 | Skip                                                                                                                                                                                                                                                                                                      | —                      | —                                                                   |
| `gemini`      | `.gemini/agents/<name>.md`         | field `name` | field `description` | Drop                                                 | Skip                                                                                                                                                                                                                                                                                                      | —                      | —                                                                   |
| `copilot`     | `.github/agents/<name>.agent.md`   | field `name` | field `description` | `copilot --agent=<name>`                             | `tools` = `read, search`                                                                                                                                                                                                                                                                                  | —                      | —                                                                   |
| `pi`          | `.pi/agents/<name>.md`             | filename     | field `description` | Drop                                                 | Skip                                                                                                                                                                                                                                                                                                      | —                      | `~/.pi/agent/extensions/subagent/agents` or `PI_CODING_AGENT_DIR/…` |

<!-- END GENERATED custom-agent-support-table -->

## Commands

| Command                | What it does                                                        |
| ---------------------- | ------------------------------------------------------------------- |
| `generate`             | Writes every output, the lock, and the schema                       |
| `clean`                | Removes what `generate` wrote, keeping anything you edited          |
| `doctor`               | Checks that outputs match the config and sources                    |
| `list`                 | Shows sources, harnesses, skills, and MCP servers from the lock     |
| `ui`                   | Opens a local browser dashboard for editing the config              |
| `skills generate`      | Regenerates only the skills                                         |
| `skills doctor`        | Checks only the skills                                              |
| `skills list`          | Lists each skill, whether it is on, and which rule decided          |
| `skills sources`       | Prints the skill source folders after `extends` is applied          |
| `skills enable <key>`  | Sets a skill preference to `enabled` and regenerates skills         |
| `skills disable <key>` | Sets a skill preference to `disabled` and regenerates skills        |
| `skills repair <name>` | Backs up a locally changed skill and regenerates it from its source |
| `update [version]`     | Installs the latest release, or the given version                   |
| `uninstall`            | Removes the agentplan install; your projects keep their files       |
| `docs [topic]`         | Lists the bundled guides, or prints one                             |
| `version`              | Prints the version                                                  |
| `help`                 | Prints help for every command and flag                              |

Commands find the nearest `agentplan.jsonc` by walking up from the current
directory; `--config <path>` overrides that. `agentplan docs usage` prints the
full reference offline.

## Docs

- [Usage](docs/usage.md): every config key, every command, and troubleshooting
- [Migrating to 2.0](docs/migrating-to-2.0.md): upgrading a project from 1.x
- [Instruction sources](docs/instructions.md): paths, globs, exclusions, and
  instructions for some harnesses only
- [Custom agents](docs/custom-agents.md): writing subagents and what each
  harness receives

Contributing: see [CONTRIBUTING.md](CONTRIBUTING.md). Internals live in
[docs/architecture.md](docs/architecture.md).

## License

[MIT](LICENSE)
