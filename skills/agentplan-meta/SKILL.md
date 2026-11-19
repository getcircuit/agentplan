---
name: agentplan-meta
description: Use Agentplan in a consuming workspace to configure, diagnose, review, or regenerate instructions, skills, subagents, MCP, and other harness files.
---

Use Agentplan from the consuming workspace. For changes to Agentplan itself,
follow the source repository's [contributor instructions](https://github.com/getcircuit/agentplan/blob/main/AGENTS.md).

Run `agentplan docs` to choose a guide for the installed version.
Use `agentplan docs instructions` for instruction sources and exclusions,
`agentplan docs usage` for configuration and troubleshooting, and
`agentplan --help` for commands and flags. If the installed CLI has no
`docs` command, use the [Agentplan documentation](https://github.com/getcircuit/agentplan/tree/main/docs)
at the release tag matching `agentplan --version`.

1. Read the workspace's `agentplan.jsonc` and any files it extends. Use the
   declared source paths. For missing skills, inspect `agentplan skills sources`
   and `agentplan skills list` before running `agentplan doctor`.
2. Edit the config or declared source. Never edit generated files, runtime
   skills, locks, schemas, or installed Agentplan files. Keep secrets in
   environment references and avoid printing generated MCP files that may
   contain resolved credentials.
3. Preview changes with `agentplan generate --dry-run`. When applying the
   changes, run `agentplan generate` and then `agentplan doctor`. Review the diff
   to confirm any generated changes came from the intended source edits.
