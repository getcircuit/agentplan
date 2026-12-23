---
description: 'Configure agentplan instruction sources with paths, globs, includes, exclusions, and instructions for some harnesses only.'
---

# agentplan instruction sources

`sources.instructions` is an ordered list of paths, globs, and exclusions.
agentplan concatenates the matching files into `AGENTS.md` and into each
harness's own instruction file, such as `CLAUDE.md`.

## Config shape

| Entry                                               | What it does                                                          |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| `"AGENTS.base.md"`                                  | Includes a path or glob. Short for `{ "include": "AGENTS.base.md" }`. |
| `{ "include": ["docs/**/*.md", "AGENTS.user.md"] }` | Includes one pattern or a list of them                                |
| `{ "exclude": "docs/**/startup-*.md" }`             | Removes matching files from the selected sources                      |

Each object has exactly one of `include` or `exclude`, as a non-empty string or
a non-empty array of strings.

```jsonc
{
  "sources": {
    "instructions": [
      "AGENTS.base.md",
      { "include": ["docs/**/*.md", "notes.md"] },
      { "include": "CLAUDE.extra.md", "harnesses": ["claude-code"] },
      { "exclude": "docs/**/startup-*.md" },
    ],
  },
}
```

## Instructions for some harnesses only

An entry without `harnesses` reaches every harness. To give text to some
harnesses only, set `harnesses` to their ids. The text then goes into their own
instruction files and not into `AGENTS.md`.

Only a harness with its own instruction file where the config lives can be
listed. A file named `AGENTS.md` never counts, because other harnesses share it
or link to it:

| Config in        | Harnesses you can list                                                                  |
| ---------------- | --------------------------------------------------------------------------------------- |
| a project        | `claude-code` (`CLAUDE.md`), `gemini` (`GEMINI.md`), `junie` (`.junie/guidelines.md`)   |
| your home folder | `claude-code` (`~/.claude/CLAUDE.md`), `copilot` (`~/.copilot/copilot-instructions.md`) |

agentplan writes each of those files from the same sources as every other
instruction file plus the entries listed for it. Listing another harness fails
`generate` and `doctor`, so an `extends` base shared by home and project
configs should list only `claude-code`. Gemini CLI and Antigravity share
`~/.gemini/GEMINI.md`, so a home config cannot give either one separate text.

### Migrating Gemini-only home instructions

If a home instruction source sets `"harnesses": ["gemini"]`, including through
`extends`, remove that filter **only if every active harness may read the
text**. To keep the text specific to Gemini CLI, move the filtered entry to a
project config, where Gemini CLI has its own `GEMINI.md`.

Disabling Antigravity in the root `harnesses` map does not make the home
filter valid. That setting controls what agentplan writes. Antigravity still
reads `~/.gemini/GEMINI.md` from disk.

## Path patterns

Relative paths resolve from the directory of your `agentplan.jsonc`, also for
entries inherited through `extends`. Absolute paths and `~/` paths work too.
`*` matches within one path segment, dotfiles included. A `**` segment matches
any depth: `docs/**/*.md` matches Markdown files in `docs` and below, and
`docs/**` matches every file below `docs`.

A pattern must not match a file agentplan writes, such as `AGENTS.md` or
`CLAUDE.md`. agentplan rejects that overlap as `source-output-overlap` before it
applies exclusions.

## Exclude inherited files

An `exclude` entry removes files from inherited and local sources alike,
wherever it appears in the list, so a local config can trim a team base
without repeating its includes:

```jsonc
{
  "extends": "./agentplan.default.json",
  "sources": {
    "instructions": [{ "exclude": ["docs/**/startup-*.md", "docs/local.md"] }],
  },
}
```

An `exclude` also accepts `harnesses`.
`{ "exclude": "docs/cli.md", "harnesses": ["claude-code"] }` removes `docs/cli.md`
from `CLAUDE.md` only.

Each file appears once, at the position of the first entry that includes it.
Matches within one glob are sorted. If no source reaches `AGENTS.md`, because
exclusions remove every match or every source lists `harnesses`, agentplan writes
only the generated header and warns (`no-instruction-sources`).
