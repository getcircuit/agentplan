# agentplan

agentplan puts together your coding agents' setup (instructions, skills and
MCP servers) from every repository that contributes to it, and writes it where
the agents read it: into a project for the whole team, or into your home
folder for you alone.

## The problem

An agent's setup has many owners. The company sets rules, a platform team
writes skills, a project has its own conventions, and you have your habits.
Agents read that setup from several places: each repository, your home
folder, every machine you use.

Teams usually pick one of two bad options. A small shared baseline leaves
everyone rebuilding useful workflows in private copies. An opinionated one
pushes one person's habits onto everyone. Either way, the copies drift, and
the symlinks and sync scripts that hold them together work on one laptop and
break on the next.

## How agentplan works

Each piece of setup lives once, in the repository that owns it. A config in a
project or in your home folder lists the sources it wants, turns off what it
does not need, and `agentplan generate` writes the result next to it.

```mermaid
flowchart LR
  subgraph sources["Sources: who writes it"]
    company[company base]
    team[team repositories]
    project[project rules]
    mine[your private repository]
    machine[this machine's file]
  end
  subgraph places["Places: where agents read it"]
    repo["the project, committed for everyone"]
    home["your home folder, for you in every project"]
  end
  company --> repo
  team --> repo
  project --> repo
  mine --> home
  machine --> home
```

You never merge your habits into the team's files. The team's setup goes into
the repository and yours into your home folder, and an agent that reads both
places combines them.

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

### Your setup on every machine, alongside the team's

You keep your own rules and skills in a private repository, cloned as `~/ai`
on each machine. A config in your home folder writes them there:

```jsonc
// ~/agentplan.jsonc
{
  "sources": {
    "instructions": ["ai/rules.md", "this-machine.md"],
    "skills": { "global": ["ai/skills"] },
  },
  "skills": { "*": "enabled", "work-deploy": "disabled" },
}
```

To update a machine, pull `~/ai` and run `agentplan generate` in `~`. In a
team project inside your home folder, Claude Code reads both your home
`CLAUDE.md` and the project's. Other agents differ in which home files they
read.

## What you can rely on

- **Your edits are safe.** agentplan changes only what it wrote. If you edit a
  generated file, it keeps your edit and tells you.
- **It fetches nothing.** Sources are files on your disk; Git or a skill
  installer puts them there.
- **It works with the agents your people use:** Claude Code, Codex, Cursor,
  Junie, Gemini, GitHub Copilot, OpenCode and Pi. Each gets the files it reads.

## Not yet

**Personal notes for one shared project.** Everything a project's config reads
ends up in files the team commits, so agentplan has no place for notes that
are yours alone in one project. Until it does, use a file the agent reads but
you do not commit, such as Claude Code's `CLAUDE.local.md`.

## Install

Node 24 or newer, on macOS or Linux (WSL2 on Windows):

```sh
curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh
```

## Start

Make your existing instructions the first source. agentplan writes
`AGENTS.md` itself, so rename yours:

```sh
mv AGENTS.md rules.md
echo '{ "sources": { "instructions": ["rules.md"] } }' > agentplan.jsonc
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
