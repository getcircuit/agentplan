# agentplan

agentplan collects your coding agents' setup (instructions, skills and MCP
servers) from every repository that contributes to it, and writes it where
the agents read it: into a project for the whole team, or into your home
folder for you alone.

## The problem

An agent's setup has many owners. The company sets rules, a platform team
writes skills, a project has its own conventions, and you have your habits.
Agents read that setup from several places: each repository, your home
folder, every machine you use.

Teams often pick one of two bad options. A small shared baseline leaves
everyone rebuilding useful workflows in private copies. An opinionated one
pushes one person's habits onto everyone. Either way, the copies drift, and
the symlinks and sync scripts that hold them together work on one laptop and
break on the next.

## How agentplan works

Each piece of setup is edited in one place, the repository that owns it. A
config in a project or in your home folder lists the sources it wants, turns
off what it does not need, and `agentplan generate` writes the result next to
it, in the files each agent reads.

```mermaid
flowchart LR
  subgraph sources["Sources: who writes it"]
    company[company base]
    team[team repositories]
    project[project rules]
    mine[your private repository]
  end
  subgraph places["Places: where it is written"]
    repo[the project]
    home[your home folder]
  end
  company --> repo
  team --> repo
  project --> repo
  mine --> repo
  mine --> home
  repo --> agent[your agent]
  home --> agent
```

## Three ways teams use it

### A team baseline, adapted per project

The team keeps a base config in a shared repository, cloned as `team-ai` next
to your projects. Each project inherits it, adds its own rules and turns off
what it does not need:

```jsonc
// app/agentplan.jsonc
{
  "extends": "../team-ai/agentplan.base.jsonc",
  "sources": {
    "instructions": ["rules.md", { "exclude": ["../team-ai/frontend.md"] }],
  },
  "skills": { "storybook": "disabled" },
}
```

Nobody forks the base. When it changes, a project runs `generate` and commits
the result, and teammates get it with their next pull.

### Several repositories contribute

The platform team publishes rules and skills, and the design team publishes
skills of its own. A project takes from both, without `extends`:

```jsonc
// app/agentplan.jsonc
{
  "sources": {
    "instructions": ["../platform-ai/rules.md", "rules.md"],
    "skills": { "global": ["../platform-ai/skills", "../design-ai/skills"] },
  },
  "skills": { "*": "enabled", "incident": "disabled" },
}
```

Each skill stays in the repository that owns it, and each project chooses
which ones it uses.

### Your setup on top of the team's

The team commits its rules and a base config instead of the generated files:

```jsonc
// team/agentplan.base.jsonc, committed
{
  "sources": { "instructions": ["team/rules.md"] },
}
```

Each person keeps an uncommitted config that extends the base and adds their
own notes, for example from a private repository cloned as `~/ai`:

```jsonc
// agentplan.jsonc, not committed
{
  "extends": "team/agentplan.base.jsonc",
  "sources": { "instructions": ["~/ai/this-project.md"] },
  "harnesses": { "claude-code": "enabled", "codex": "enabled" },
}
```

Each agent's generated instruction file holds the team's rules followed by
yours, and you clone the same `~/ai` repository on every machine. A fresh
clone has no agent files until you add your config and run
`agentplan generate`. See
[Your setup on top of the team's](docs/usage.md#your-setup-on-top-of-the-teams).

## What you can rely on

- **Your edits are safe.** agentplan changes only what it wrote. If you edit a
  generated file, it keeps your edit and tells you.
- **Sources are local files.** Git or a skill installer puts them on disk;
  agentplan reads them and fetches nothing. In an interactive terminal it
  checks at most once a day for a new release of itself, which
  `AGENTPLAN_NO_UPDATE_NOTIFIER=1` turns off.
- **It works with the agents your people use:** Claude Code, Codex, Cursor,
  Junie, Gemini, GitHub Copilot, OpenCode and Pi. Each gets the files it reads.

## Not yet

- **Personal notes in a repository that commits its generated files.** Agents
  differ in which extra local file they read, and some replace the shared file
  with it, so no single output works for every agent. Use the setup above
  instead.
- **Your home setup for every agent.** A config in your home folder writes
  `~/AGENTS.md` and `~/CLAUDE.md`. Pi and Claude Code read those from projects
  under your home folder; most other agents stop at the project's Git root and
  read a user-level file of their own, such as `~/.codex/AGENTS.md`, which
  agentplan does not write yet.

## Install

Node 24 or newer, on macOS or Linux (WSL2 on Windows):

```sh
curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh
```

## Start

```sh
agentplan generate   # writes a starter agentplan.jsonc and stops
```

The starter lists the agents found on your machine. agentplan writes
`AGENTS.md` itself, so if you already have one, rename it:

```sh
mv AGENTS.md rules.md
```

and list it in the starter's `sources.instructions`:

```jsonc
"instructions": ["rules.md"],
```

Then preview and write:

```sh
agentplan generate --dry-run
agentplan generate
```

From then on, edit `rules.md`, not the generated files.

## Docs

- [Usage](docs/usage.md): every config key, how `extends` merges, the home
  folder setup, every command and troubleshooting
- [Instruction sources](docs/instructions.md): globs, exclusions and text for
  some agents only
- [Custom agents](docs/custom-agents.md)
- [Migrating to 2.0](docs/migrating-to-2.0.md): read before the first 2.0
  `generate` in a 1.x project
- [Comparison](docs/comparison.md) with Ruler, Rulesync and similar tools

Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). License: [MIT](LICENSE).
