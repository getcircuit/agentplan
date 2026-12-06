---
name: agentplan-meta
description: Use agentplan in a consuming project to configure, diagnose, review, or regenerate instructions, skills, subagents, MCP, and other harness files.
---

Use this skill when a task changes or checks the harness setup that agentplan
generates in a project: its `agentplan.jsonc`, instruction sources, skills,
custom agents, MCP servers, or harness files. A harness is a tool such as
Claude Code or Codex; `harnesses` in the config turns each one on or off. For changes to agentplan itself,
follow the source repository's [contributor instructions](https://github.com/getcircuit/agentplan/blob/main/AGENTS.md).

Run `agentplan docs` to choose a guide for the installed version.
Use `agentplan docs usage` for configuration and troubleshooting,
`agentplan docs instructions` for instruction sources and exclusions,
`agentplan docs custom-agents` for custom agents, and `agentplan --help` for
commands and flags. If the installed CLI has no `docs` command, use the
[agentplan documentation](https://github.com/getcircuit/agentplan/tree/main/docs)
at the release tag matching `agentplan --version`.

1. Read the project's `agentplan.jsonc` and any files it extends. Use the
   declared source paths. For missing skills, inspect `agentplan skills sources`
   and `agentplan skills list` before running `agentplan doctor`.
2. Edit the config or declared source. Never edit generated files, runtime
   skills, locks, schemas, or installed agentplan files. Keep secrets in
   environment references and avoid printing generated MCP files that may
   contain resolved credentials.
3. Preview changes with `agentplan generate --dry-run`. When applying the
   changes, run `agentplan generate` and then `agentplan doctor`. Review the diff
   to confirm any generated changes came from the intended source edits.
