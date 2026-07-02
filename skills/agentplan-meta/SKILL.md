---
name: agentplan-meta
description: Use Agentplan from a consuming workspace. Work with agentplan.jsonc, generated AGENTS files, managed skills, subagents, MCP artifacts, harness bridges, CLI diagnosis, and generated-surface reviews.
---

Use when a consuming project or workspace needs to configure, diagnose, review, or regenerate Agentplan-managed surfaces.

Do not use as contributor guidance for changing Agentplan source code. In the Agentplan repo, follow that repo's `AGENTS.md` and local docs instead.

Agentplan resolves one `agentplan.jsonc` into generated agent-facing files. It owns generated root instructions, harness bridges, skill runtime surfaces, subagent definitions, MCP artifacts, lock state, and schema output.

## Scope

In a consuming workspace, edit only the source inputs declared by that workspace's Agentplan config, such as:

- the local Agentplan config file
- instruction source files or globs listed in `sources.instructions`
- skill package directories listed in `sources.skills`
- custom-agent source files listed in `sources.customAgents`
- base config files referenced by `extends`

Do not infer source filenames from conventions. Read the config first, then edit the declared source. Regenerate outputs with Agentplan after changing those inputs.

Do not patch installed Agentplan files or generated outputs to compensate for config or source bugs. If the task requires changing Agentplan behavior, switch to the Agentplan source repo workflow instead of continuing here.

## Generated file rule

Never hand-edit generated surfaces:

- `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.junie/guidelines.md`
- `.agents/skills`, `.claude/skills`, `.junie/skills`
- generated subagent definitions under harness-specific locations
- `agentplan.lock.json`, `agentplan.schema.json`
- MCP artifacts such as `opencode.json`, `.mcp.json`, `.codex/config.toml`, `.cursor/mcp.json`, `.junie/mcp/mcp.json`, `.gemini/settings.json`, and `.vscode/mcp.json`

Edit the declared source input, then run `agentplan generate`. If a managed file drifted, restore the lock-owned content or remove the file before regenerating.

## Config model

Use these top-level config concepts:

- `extends` inherits one level of base config.
- `sources.instructions` lists the instruction files and globs that are concatenated into the generated `AGENTS.md`.
- `sources.skills.global` exposes standalone skill packages by their own names.
- `sources.skills.scoped` exposes repo-local skills through namespaced proxy packages.
- `sources.customAgents` lists custom-agent markdown sources, plus `.agentplan/agents` is always read.
- `skills` is the preference cascade. Values are exactly `enabled` or `disabled`.
- `targets` is the single harness gate per Agentplan agent id.
- `mcp` is the flat server registry.

For MCP config, infer local versus remote from `command` versus `url`. Do not add `type`, `mcp.servers`, `mcp.targets`, or root `harnesses`. Put secrets only in `env` or `headers`, usually as `${VAR}` placeholders. Do not print generated MCP artifact contents when secrets may be present.

## Common commands

Use these for generation and diagnosis from the consuming workspace:

```sh
agentplan generate --dry-run
agentplan generate
agentplan doctor
agentplan list
agentplan clean --dry-run
agentplan ui --no-open
agentplan skills list
agentplan skills sources
agentplan skills enable <key>
agentplan skills disable <key>
```

Install lifecycle commands are `agentplan update` and `agentplan uninstall`; run them only when explicitly managing the local Agentplan installation.

Use `--config <path>` when the current directory is not under the intended config. Use `--json` for machine-readable output and `--text` for human-readable output.

## Skill and subagent source rules

A skill source directory is a tree containing packages with `SKILL.md`. Global skills are symlinked directly. Scoped skills are rendered as proxy packages with names derived from their source namespace.

A custom agent is one markdown file whose filename stem equals frontmatter `name`. The implicit `.agentplan/agents` source is a flat directory, not recursive. The portable frontmatter core is `name`, `description`, optional `readonly`, and optional `surface`. Harness-specific keys such as `model`, `tools`, or `mcpServers` are rejected.

When troubleshooting a missing skill or agent, inspect source resolution first:

```sh
agentplan skills sources
agentplan skills list
agentplan list
```

Then run `agentplan doctor` to distinguish stale generated output from invalid source config.

## Validation loop

Before reporting completion:

1. Run `agentplan generate --dry-run` for config or declared-source changes.
2. Run `agentplan doctor` after generation if outputs should change.
3. Run `git diff --check` and inspect the diff.
4. If generated outputs changed, verify they changed because a source input changed, not because you edited them directly.
