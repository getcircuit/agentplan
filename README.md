# agentplan

agentplan turns one `agentplan.jsonc` into the files each coding-agent tool
reads: instructions, skills, custom agents, settings, and MCP server entries
for Claude Code, Codex, Cursor, Junie, Gemini, GitHub Copilot, OpenCode, and
Pi. These tools are called harnesses here. `agentplan generate` writes each
harness's native format and records a hash of everything it writes, so later
runs update its own output and leave your edits alone.

```mermaid
flowchart LR
  src["agentplan.jsonc + your instruction and skill files"] --> gen[agentplan generate]
  gen --> out["AGENTS.md, CLAUDE.md, skills, MCP entries, ..."]
  gen --> lock[agentplan.lock.json]
  lock -. next run skips what you edited .-> gen
```

## Why agentplan exists

Each harness reads its own setup: Claude Code reads `CLAUDE.md` and
`.mcp.json`, Codex reads `AGENTS.md` and `.codex/config.toml`, and the others
have their own folders and formats. A team that uses more than one copies the
same instructions, skills, and server entries into each format, and the copies
drift.

Sharing a setup is the harder problem. agentplan started in a company where
engineers, designers, marketers, and support staff worked across many
repositories, each in the harness that suited them. A small neutral baseline
left people rebuilding useful workflows in private copies, and an opinionated
one pushed one person's habits onto everyone. So agentplan standardizes what a
project tells agents, not which harness people run, and shares in layers:

- **Inherit a baseline, then change it.** A team publishes a base config. A
  project or a person `extends` it, or several bases at once, then adds
  sources or turns off inherited skills, servers, and instruction files.
  Nobody forks the baseline, and dropping `extends` makes the whole plan yours.
- **Use the files you already have.** Sources are local files and folders.
  agentplan fetches and installs nothing, so it works alongside any skill
  registry or package manager.

<details>
<summary>How agentplan compares to similar tools</summary>

Ruler, Rulesync, and AI-Rulez also turn one source into many harnesses'
files. agentplan differs in three ways: it shares in layers through `extends`,
it reads only local files, and its lock keeps your edits down to a single MCP
entry or settings key. Package managers such as APM and Vercel's skills solve a
different problem, getting files onto disk, so they pair with agentplan.

| Tool                                                   | Similar                                                                                 | Different                                                                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [Ruler](https://github.com/intellectronica/ruler)      | One `.ruler/` folder becomes each harness's rules, MCP servers, skills, and subagents   | Reads `.ruler/` folders; agentplan also layers base configs, such as a team one and a personal one                             |
| [Rulesync](https://github.com/dyoshikawa/rulesync)     | Generates rules, skills, MCP, and custom agents for many harnesses from ordered sources | Also fetches remote rules and skills and pins them; agentplan reads local files and records what it wrote, not what it fetched |
| [AI-Rulez](https://github.com/Goldziher/ai-rulez)      | One config with layers and local overrides, generating for many harnesses               | Also fetches, locks, and validates remote includes; agentplan leaves an edited generated file alone instead of rewriting it    |
| [Microsoft APM](https://github.com/microsoft/apm)      | Installs instructions, skills, agents, and MCP servers for several harnesses            | A package manager with versions and dependencies; agentplan installs nothing and can render what APM installs                  |
| [Vercel skills](https://github.com/vercel-labs/skills) | Puts skills where agents read them                                                      | Installs skills from Git or URLs; point it at a folder agentplan lists in `sources.skills`                                     |

Compared in December 2026; these tools change quickly.

</details>

## Install

You need Node 24 or newer on macOS or Linux; on Windows, use WSL2:

```sh
curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh
```

The script checks the download against the release's published hashes and, if
needed, adds its bin directory to your `PATH` in your shell startup file. Pass
options after `sh -s --`: `--version 2.0.0` pins a version, `--no-modify-path`
leaves startup files alone, and `--bin-dir <dir>` installs elsewhere. Run
`agentplan update` to upgrade later.

## Quick start

Running `agentplan generate` without an `agentplan.jsonc` creates a starter
config and stops, so you can list your instruction files first. If you already
have a hand-written `AGENTS.md`, rename it to `AGENTS.base.md` and list it as
below. To write one yourself, create an instruction file, `AGENTS.base.md`,
and this `agentplan.jsonc` next to it:

```jsonc
{
  "$schema": "./agentplan.schema.json",
  "sources": {
    "instructions": ["AGENTS.base.md"],
  },
  // A harness left out here is on when its config exists in your home
  // directory, so a shared repository lists every one.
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

```text
AGENTS.md              # your instructions; OpenCode reads this file
CLAUDE.md              # the same instructions, where Claude Code reads them
.agents/skills/        # skills
.claude/skills         # symlink to .agents/skills/ for Claude Code
agentplan.lock.json    # what agentplan wrote, with a hash of each
agentplan.schema.json  # editor schema for agentplan.jsonc
```

agentplan writes a file like `CLAUDE.md` only for a harness that does not read
`AGENTS.md` or `.agents/skills/` directly. Running `generate` again with no
changes reports `No changes.`

### Add an MCP server

Add an `mcp` entry to `agentplan.jsonc` and run `agentplan generate` again:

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

## How agentplan protects your edits

agentplan changes only what its lock says it wrote. In files you share with
it, such as `.mcp.json` or `.claude/settings.json`, it owns single entries and
keys and keeps the rest of the file as you wrote it. `agentplan clean` removes
only what still matches the lock and never deletes `agentplan.jsonc`.

| On the next run, an item that...           | agentplan...                              |
| ------------------------------------------ | ----------------------------------------- |
| matches its hash in the lock               | updates or removes it                     |
| is an instruction file or skill you edited | leaves it alone, and `generate` exits `1` |
| is an MCP entry or settings key you edited | leaves it alone and hands it to you       |
| has no lock record                         | never touches it                          |

A hand-written `CLAUDE.md` or other harness file you already have stays yours,
and that harness keeps reading it; `generate` and `doctor` warn with
`bridge-unowned`. To switch it to agentplan, move its content into an
instruction source, delete the file, and run `generate`.
[docs/architecture.md](docs/architecture.md) lists which existing files
agentplan adopts.

## Supported harnesses

Claude Code (`claude-code`), Codex, Cursor, Junie, Gemini, GitHub Copilot
(`copilot`), OpenCode, and Pi; the others use their lowercase name as the key.
The [support table](docs/usage.md#supported-harnesses) lists the files
agentplan writes for each harness, and
[docs/custom-agents.md](docs/custom-agents.md#what-each-harness-gets) lists
what each receives for a custom agent.

## Commands

| Command               | What it does                                                  |
| --------------------- | ------------------------------------------------------------- |
| `generate`            | Writes every output, the lock, and the schema                 |
| `doctor`              | Checks that outputs match the config and sources              |
| `clean`               | Removes what `generate` wrote, keeping anything you edited    |
| `list`                | Shows sources, harnesses, skills, and MCP servers             |
| `ui`                  | Opens a local browser dashboard for editing the config        |
| `skills <command>`    | Lists, enables, disables, checks, and repairs skills          |
| `update`, `uninstall` | Upgrades or removes agentplan; your projects keep their files |

Commands find the nearest `agentplan.jsonc` by walking up from the current
directory, stopping before your home directory; `--config <path>` overrides
that. Run
`agentplan help` for every command and flag, or `agentplan docs usage` for the
full reference offline.

## Docs

- [Usage](docs/usage.md): every config key, every command, and troubleshooting
- [Migrating to 2.0](docs/migrating-to-2.0.md): read it before your first 2.0
  `generate` in a 1.x project, which overwrites edits in every file the 1.x
  lock records
- [Instruction sources](docs/instructions.md): paths, globs, exclusions, and
  harness-specific instructions
- [Custom agents](docs/custom-agents.md): writing them and what each harness
  receives

Contributing: see [CONTRIBUTING.md](CONTRIBUTING.md). Internals live in
[docs/architecture.md](docs/architecture.md).

## License

[MIT](LICENSE)
