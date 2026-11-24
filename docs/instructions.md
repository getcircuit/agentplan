---
description: 'Configure agentplan instruction sources with paths, globs, includes, exclusions, and per-harness targets.'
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
      { "include": "CLAUDE.extra.md", "targets": ["claudeCode"] },
      { "exclude": "docs/**/startup-*.md" },
    ],
  },
}
```

## Harness targets

An entry without `targets` applies to `AGENTS.md` and every harness
instruction file. To limit an entry to specific files, set `targets` to a list
of harness IDs that have their own instruction file: `claudeCode`, `gemini`,
or `junie`. The root `targets` map, by contrast, turns a whole harness on or
off.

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
  "extends": "./agentplan.default.jsonc",
  "sources": {
    "instructions": [{ "exclude": ["docs/**/startup-*.md", "docs/local.md"] }],
  },
}
```

An `exclude` also accepts `targets`.
`{ "exclude": "docs/cli.md", "targets": ["claudeCode"] }` removes `docs/cli.md`
from `CLAUDE.md` only.

Each file appears once, at the position of the first entry that includes it.
Matches within one glob are sorted. If exclusions remove every source for
`AGENTS.md`, agentplan writes only the generated header and warns
(`no-instruction-sources`).
