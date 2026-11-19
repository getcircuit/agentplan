---
description: 'Configure Agentplan instruction sources with paths, globs, includes, exclusions, and harness targets.'
---

# Agentplan instruction sources

`sources.instructions` is an ordered array of paths, globs, and exclusions for
generated instruction files.

## Contents

- [Config shape](#config-shape)
- [Harness targets](#harness-targets)
- [Path patterns](#path-patterns)
- [Exclude inherited files](#exclude-inherited-files)
- [Upgrade from 0.13.0](#upgrade-from-0130)

## Config shape

| Entry                                                      | What it does                                                                              |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `"AGENTS.base.md"`                                         | Includes a path or glob in every output. Shorthand for `{ "include": "AGENTS.base.md" }`. |
| `{ "include": ["docs/**/*.md", "AGENTS.user.md"] }`        | Includes one pattern or a group of patterns.                                              |
| `{ "exclude": ["docs/**/startup-*.md", "docs/local.md"] }` | Removes matching files from the selected sources.                                         |

Use exactly one of `include` or `exclude` per object. Each accepts a path or
glob as a non-empty string, or a non-empty array of those strings.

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

Omit an entry's `targets` to apply it to `AGENTS.md` and every dedicated
instruction file. To apply it only to specific files such as `CLAUDE.md`,
set `targets` to a non-empty list of distinct harness IDs with dedicated
instruction files. The separate root `targets` map enables or disables
generation for an entire harness.

## Path patterns

Both `include` and `exclude` resolve relative paths from the root
`agentplan.jsonc`, including entries inherited through `extends`. Absolute paths
and paths starting with `~/` also work. `*` matches within a path segment,
including dotfiles. A whole `**` segment reaches across directories.
For example, `docs/**/*.md` matches Markdown files directly in `docs` and at
any depth below it. `docs/**` matches all files below `docs`.

Include patterns must avoid generated instruction files such as `AGENTS.md`
and `CLAUDE.md`. Agentplan checks for overlap before it applies exclusions.

## Exclude inherited files

Keep `extends` to inherit team sources, then add an `exclude` entry to remove a
path or glob from those sources. Exclusions apply to both inherited and local
sources and take effect regardless of their position. Files keep the order of
the first inclusion that contributes them. Agentplan sorts matches within each
glob and keeps the order of patterns within an array. A local config can
exclude inherited sources without repeating the include patterns.

```jsonc
{
  "extends": "./agentplan.default.jsonc",
  "sources": {
    "instructions": [{ "exclude": ["docs/**/startup-*.md", "docs/local.md"] }],
  },
}
```

Run `agentplan generate` to apply the config. If exclusions skip every source
for `AGENTS.md`, Agentplan writes the generated header and warns.

## Upgrade from 0.13.0

To migrate a targeted instruction from Agentplan 0.13.0, rename its `from` key
to `include` in `sources.instructions`. Keep its path and `targets`.
