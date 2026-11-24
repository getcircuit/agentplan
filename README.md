# agentplan

One config, every agent tool. agentplan resolves a single `agentplan.jsonc`
into a generated `AGENTS.md`, per-harness instruction files, consolidated skill packages,
subagent definitions, and per-harness MCP config — for Claude Code, Codex,
Cursor, Junie, Gemini, GitHub Copilot, OpenCode, and Pi.

Declare your instructions, skills, subagents, and MCP servers once. agentplan
writes the right file in the right format for each tool, tracks every file it
generates in a lock, and re-proves ownership by content hash on each run so it
never clobbers a file you edited by hand.

It runs as raw TypeScript in development (`node cli.ts`, via Node 24
type-stripping) and ships as a compiled, self-contained `dist/cli.mjs` that
needs no `node_modules`. Distributed gh-natively, not via `npm install -g`.

## Install

```sh
gh release download -R getcircuit/agentplan -p install.sh -O - | sh
```

The shim downloads and verifies the release tarball, then hands off to
`agentplan install-self`. Pin a version with `sh -s -- --version <v>`.

Windows is not supported; run agentplan under WSL2 (which reports as Linux).

Run `agentplan --help` for commands and flags. Run `agentplan docs` to list
the guides shipped with your version, or `agentplan docs instructions` for
instruction patterns and examples.

## Quickstart

Create an `agentplan.jsonc` and a base instruction file, then generate:

```jsonc
// agentplan.jsonc
{
  "$schema": "./agentplan.schema.json",
  "sources": {
    "instructions": ["AGENTS.base.md", "AGENTS.*.md"],
    "skills": { "global": [".agents/skills"], "scoped": [] },
    "customAgents": [],
  },
  "skills": { "*": "enabled" },
  "targets": { "claudeCode": "enabled", "opencode": "enabled" },
  "mcp": {
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" },
    },
  },
}
```

```sh
agentplan generate
```

This writes `AGENTS.md`, a `CLAUDE.md` bridge, a `.claude/skills/` bridge,
`.mcp.json` (Claude Code) and `opencode.json` (OpenCode), plus the lock
(`agentplan.lock.json`) and editor schema (`agentplan.schema.json`).

Edit `agentplan.jsonc` and your instruction, skill, and subagent sources to
change generated content. Harness configuration files can also contain your
own settings (see [Generated files](#generated-files)).

## Configuration

`agentplan.jsonc` accepts these top-level keys. `doctor` rejects unknown keys;
`generate` tolerates them (so a shared config survives branch switches).

| Key       | Type                                     | Purpose                                                                                                                                                    |
| --------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$schema` | string                                   | Editor schema pointer. Use `"./agentplan.schema.json"`.                                                                                                    |
| `extends` | `string \| string[]`                     | Base config(s) to inherit, resolved relative to this file. **One level only** — a base that itself `extends` is not chased.                                |
| `sources` | object                                   | External content pulled from disk: instructions, skills, custom agents, [whole harness-native files](#native-files), and [owned settings keys](#settings). |
| `skills`  | `Record<string, "enabled"\|"disabled">`  | Which skills are on (cascade, see [Skills](#skills)).                                                                                                      |
| `targets` | `Record<AgentId, "enabled"\|"disabled">` | The one gate per harness (see [Harnesses](#supported-harnesses)).                                                                                          |
| `mcp`     | `Record<name, server>`                   | MCP server registry (see [MCP servers](#mcp-servers)).                                                                                                     |

Merge order is **base → your config → built-in defaults** (defaults last, so
they never erase your intent). `targets` and `mcp` merge by key; an `mcp`
override replaces the **whole** server entry (no deep merge — restate the full
server to change one field).

### Instructions

`sources.instructions` takes paths and globs. Use `include` to add sources and
`exclude` to skip matching files. Each accepts a string or an array. Bare
strings include sources in every output.

```jsonc
"instructions": [
  "AGENTS.base.md",
  { "include": ["docs/**/*.md", "AGENTS.user.md"] },
  { "exclude": "docs/**/startup-*.md" },
  { "include": "CLAUDE.extra.md", "targets": ["claudeCode"] }
]
```

Omit `targets` to apply the entry to every instruction file. See
[instruction sources](docs/instructions.md) for inheritance and glob syntax.

### Skills

Skills have a **source** (where they live) and a **preference** (whether
they're on).

```jsonc
"sources": {
  "skills": {
    "global": [".agents/skills"],   // copied into Agentplan's runtime
    "scoped": ["*/skills"]          // namespaced by top-level directory, rendered as proxies
  }
},
"skills": {
  "*": "enabled",                    // universal default
  "android-client:*": "disabled",    // disable a whole namespace
  "skillset:review": "enabled",      // enable a named bundle
  "android-client:device-test": "enabled"  // re-enable one specific skill
}
```

Preference values are exactly `"enabled"` or `"disabled"`. Keys select skills by
tier; a more specific tier wins:

| Tier (low → high) | Key form               | Selects                                                  |
| ----------------- | ---------------------- | -------------------------------------------------------- |
| default           | `*`                    | every skill                                              |
| source            | `source:<root>`        | a whole source root                                      |
| group             | `<namespace>:*`        | a namespace group                                        |
| cross-cutting     | `*:<name>` or `<name>` | a skill name across all namespaces                       |
| skillset          | `skillset:<name>`      | a named bundle (from a skill's `skillsets:` frontmatter) |
| exact             | `<namespace>:<name>`   | one specific scoped skill                                |

### Subagents (custom agents)

A subagent is **one Markdown file** — YAML frontmatter plus a body that is the
system prompt — rendered into each enabled harness's native subagent format.
Sources come from `sources.customAgents` (a flat list of dirs/globs) plus the
always-read implicit dir `.agentplan/agents`.

```markdown
---
name: code-reviewer
description: Reviews a diff for correctness and style. Use after implementing a change.
readonly: true
surface: delegate
---

You are a code reviewer. Read the diff and report concrete issues, grouped by
severity. Do not make edits.
```

The frontmatter is a **closed, portable core** — only these four keys, anything
else is a hard error:

| Field         | Required | Type                  | Default    | Meaning                                                                            |
| ------------- | -------- | --------------------- | ---------- | ---------------------------------------------------------------------------------- |
| `name`        | yes      | string                | —          | Identity. **Must equal the filename stem** (`code-reviewer.md` → `code-reviewer`). |
| `description` | yes      | string                | —          | Routing/delegation text the harness matches on.                                    |
| `readonly`    | no       | `true`\|`false`       | `false`    | The one portable capability restriction: no edits, no state-changing commands.     |
| `surface`     | no       | `delegate`\|`primary` | `delegate` | `delegate` = subagent only; `primary` = may drive a whole session.                 |
| _body_        | yes      | markdown              | —          | The system prompt (everything after the closing `---`).                            |

`model`, `tools`, `mcpServers`, and other tool-specific keys are **rejected** on
purpose — agentplan refuses to pass through harness-specific tokens it can't
translate.

Each harness expresses what it can and **withholds an agent rather than emit it
more capable than declared**. `readonly: true` is expressed by the OpenCode,
Cursor, Claude Code, and Copilot adapters; harnesses that cannot enforce
it skip that agent with a notice instead of silently shipping it as writable.
`surface: primary` is surfaced where possible (e.g. an advisory
`claude --agent <name>` / `copilot --agent=<name>` launch command) and omitted
elsewhere, never skipped. The generated
[custom-agent support table](#custom-agent-support) shows the exact current
translation; [docs/custom-agents.md](docs/custom-agents.md) explains the model.

### Native files

`sources.files` distributes whole harness-native files — a Claude output style, a
`statusline.sh`, a `.cursor/sandbox.json` — copied verbatim into their shared
harness directories, owned per file and re-materialized on `generate`. Each entry
is a `{ from, to }` pair (the `cp`/`rsync` direction); targets are restricted to
known harness directories.

```jsonc
"sources": {
  "files": [
    { "from": "base/.claude/statusline.sh", "to": ".claude/statusline.sh" }
  ]
}
```

A shared base config can declare the set once and every downstream config
inherits it (repoint or drop individual entries under `extends`). See
[docs/usage.md](docs/usage.md#sourcesfiles) for the mapping, allowlist, and
override rules.

### Settings

`sources.settings` owns individual top-level keys inside a harness's own config
file: an `outputStyle` in `.claude/settings.json`, a `model` in
`.codex/config.toml`, a `theme` in `opencode.json`. These files are co-authored.
You write your keys, agentplan contributes only the keys you declare, and every
other key stays yours. Each entry is a `{ from, to, keys }` triple: `from` is the
fragment file holding the keys, `to` is the co-authored target config file (its
harness and format are resolved from the registry, so there is no `target`
field), and `keys` is the optional list of top-level keys to own (omit it to own every
top-level key in the fragment).

```jsonc
"sources": {
  "settings": [
    {
      "from": "base/.claude/settings.keys.json",
      "to": ".claude/settings.json",
      "keys": ["outputStyle", "statusLine"]
    }
  ]
}
```

Ownership is per key: the identity is the pair `(to, key)`, so a base config can
declare the set once and every downstream config inherits it (repoint or drop
individual keys under `extends`). Hand-edit an owned key and agentplan
relinquishes that one key rather than overwrite it. Targeting a reserved key (the
MCP block key on a co-hosted file) is an error. See
[docs/usage.md](docs/usage.md#sourcessettings) for the keys list, reserved keys,
and override rules.

### MCP servers

`mcp` is a flat map from server name to definition. **Type is inferred** —
`command` makes it local, `url` makes it remote; declaring `type` is an error.

```jsonc
"mcp": {
  "local-docs": {                                  // local: has `command`
    "command": "node",
    "args": ["scripts/mcp/local-docs.js"],
    "env": { "DOCS_ROOT": "./docs" },
    "timeoutMs": 5000
  },
  "github": {                                      // remote: has `url`
    "url": "https://api.githubcopilot.com/mcp/",
    "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" },
    "oauth": { "scopes": ["repo"] }
  },
  "internal-search": { "enabled": false }          // disabled stub (suppress an inherited server)
}
```

| Field                              | Scope  | Notes                                                                   |
| ---------------------------------- | ------ | ----------------------------------------------------------------------- |
| `command` / `args` / `cwd` / `env` | local  | `command` present ⇒ local.                                              |
| `url` / `headers` / `oauth`        | remote | `url` present ⇒ remote. `oauth`: `boolean` or `{ resource?, scopes? }`. |
| `timeoutMs`                        | both   | Codex maps it to `startup_timeout_ms`.                                  |
| `enabled`                          | both   | Defaults `true`. `{ "enabled": false }` alone is a disabled stub.       |

Secrets live in `env` / `headers` (use `${VAR}` interpolation) — never in
`oauth`, and they never appear in lock, `list`, or `doctor` output. agentplan
emits each server in the right shape per tool (`.mcp.json`, `.cursor/mcp.json`,
`.codex/config.toml`, `opencode.json`, `.vscode/mcp.json`, …); see
[docs/output-families.md](docs/output-families.md).

### Supported harnesses

`targets` is the single gate per agent — one entry controls every surface that
agent owns (instructions, skills, subagents, native files, settings, MCP). Values are `"enabled"` or
`"disabled"`. **Omit** an agent to follow auto-detection (the tool is
"installed" if its global config dir exists under `$HOME`); an explicit value
always wins over detection.

<!-- BEGIN GENERATED support-table (yarn gen:support-table) -->

| `AgentId`    | Instruction file       | Skills           | MCP artifact            | Settings                |
| ------------ | ---------------------- | ---------------- | ----------------------- | ----------------------- |
| `opencode`   | native `AGENTS.md`     | —                | `opencode.json`         | `opencode.json`         |
| `claudeCode` | `CLAUDE.md`            | `.claude/skills` | `.mcp.json`             | `.claude/settings.json` |
| `codex`      | native `AGENTS.md`     | —                | `.codex/config.toml`    | `.codex/config.toml`    |
| `cursor`     | native `AGENTS.md`     | —                | `.cursor/mcp.json`      | —                       |
| `junie`      | `.junie/guidelines.md` | `.junie/skills`  | `.junie/mcp/mcp.json`   | —                       |
| `gemini`     | `GEMINI.md`            | —                | `.gemini/settings.json` | `.gemini/settings.json` |
| `copilot`    | native `AGENTS.md`     | —                | `.vscode/mcp.json`      | `.vscode/settings.json` |
| `pi`         | native `AGENTS.md`     | —                | —                       | `.pi/settings.json`     |

<!-- END GENERATED support-table -->

### Custom-agent support

Agentplan accepts only portable custom-agent fields (`name`, `description`,
`surface`, and `readonly`). The table below is generated from each harness
adapter's inline `customAgents` surface, so it shows the exact materialized file and
what each portable trait becomes. `Skip` means a read-only agent is withheld
instead of being emitted more capable; `Drop` means the non-capability surface
intent is omitted and the agent remains a delegate.

<!-- BEGIN GENERATED custom-agent-support-table (yarn gen:support-table) -->

| `AgentId`    | Artifact                           | Name         | Description         | Surface                                                    | Read-only                                                                                                                                                                                                                                                                                                 | Reads                 | Extension gate                                                    |
| ------------ | ---------------------------------- | ------------ | ------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------- |
| `opencode`   | `.opencode/agents/<name>.md`       | filename     | field `description` | `mode`: `delegate` → `subagent`; `mode`: `primary` → `all` | `permission.*` = `deny`, `permission.read` = `allow`, `permission.glob` = `allow`, `permission.grep` = `allow`, `permission.list` = `allow`, `permission.lsp` = `allow`, `permission.webfetch` = `allow`, `permission.websearch` = `allow`, `permission.skill` = `allow`, `permission.question` = `allow` | —                     | —                                                                 |
| `claudeCode` | `.claude/agents/<name>.md`         | field `name` | field `description` | `claude --agent <name>`                                    | `tools` = `Read, Grep, Glob`                                                                                                                                                                                                                                                                              | —                     | —                                                                 |
| `codex`      | `.codex/agents/<name>.toml` (TOML) | field `name` | field `description` | Drop                                                       | Skip                                                                                                                                                                                                                                                                                                      | —                     | —                                                                 |
| `cursor`     | `.cursor/agents/<name>.md`         | field `name` | field `description` | Drop                                                       | field `readonly`                                                                                                                                                                                                                                                                                          | `claudeCode`, `codex` | —                                                                 |
| `junie`      | `.junie/agents/<name>.md`          | field `name` | field `description` | Drop                                                       | Skip                                                                                                                                                                                                                                                                                                      | —                     | —                                                                 |
| `gemini`     | `.gemini/agents/<name>.md`         | field `name` | field `description` | Drop                                                       | Skip                                                                                                                                                                                                                                                                                                      | —                     | —                                                                 |
| `copilot`    | `.github/agents/<name>.agent.md`   | field `name` | field `description` | `copilot --agent=<name>`                                   | `tools` = `read, search`                                                                                                                                                                                                                                                                                  | —                     | —                                                                 |
| `pi`         | `.pi/agents/<name>.md`             | filename     | field `description` | Drop                                                       | Skip                                                                                                                                                                                                                                                                                                      | —                     | `.pi/agent/extensions/subagent/agents` or `PI_CODING_AGENT_DIR/…` |

<!-- END GENERATED custom-agent-support-table -->

An MCP file is only written when servers are declared **and** the tool is
enabled/detected — an enabled agent with no servers gets bridges but no empty
MCP file.

## CLI

The binary walks up from the current directory to the nearest `agentplan.jsonc`
(stopping at `$HOME`); override with `--config <path>`.

| Command        | Purpose                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------- |
| `generate`     | Resolve sources and write `AGENTS.md`, lock, schema, bridges, subagents, MCP artifacts.                        |
| `clean`        | Remove everything the lock owns (preserves files you edited).                                                  |
| `doctor`       | Verify generated files match the config and sources.                                                           |
| `list`         | Report resolved sources, harness status, skills, and live MCP state (needs a prior `generate`).                |
| `skills <sub>` | Skill runtime mgmt: `generate`, `doctor`, `list`, `sources`, `enable <key>`, `disable <key>`, `repair <name>`. |
| `ui`           | Open the loopback-only, token-gated browser dashboard; edits regenerate immediately.                           |
| `update`       | Update the self-hosted install from its GitHub release (shows step progress + a download bar).                 |
| `uninstall`    | Remove the self-hosted install (keeps your workspaces); `--dry-run` to preview, `-y` to skip the prompt.       |
| `docs [topic]` | List the bundled guides, or print one.                                                                         |
| `version`      | Print the agentplan version.                                                                                   |

Common flags: `--config <path>`, `--dry-run` (preview `generate`, `clean`, and
`uninstall` without writing or removing), and `--json` / `--text`. List commands
default to JSON in a pipe; `generate`, `clean`, and `doctor` default to text.
Pass `--json` explicitly in scripts. `uninstall` also takes `-y` / `--yes` to skip its
confirmation. See [docs/usage.md](docs/usage.md) for the full reference.

Status output (spinners, step lines, the `update` download bar, and the
`doctor` verdict) goes to **stderr**, so stdout stays a clean payload for piping
and `--json`. The CLI honors `NO_COLOR`, `FORCE_COLOR`, and a non-TTY/`CI`
environment: in a pipe or CI it drops color and live redraws and prints plain
status lines instead.

## Generated files

Agentplan owns the lock, editor schema, and generated instruction, bridge,
skill, and subagent outputs. Edit their sources to change them. An edited
managed instruction becomes **drifted**: `doctor` reports it, `generate`
preserves it across repeated runs, and `clean` leaves it in place. To generate
it again, move your edited file aside and re-run `generate`. An unclaimed
instruction file is adopted when its bytes match the desired output or when it
starts with the generated header; a bridge file with neither is left alone.
When an instruction file Agentplan owns cannot be updated, `generate` exits 1.

MCP and settings files can contain both generated entries and your own
configuration. Agentplan tracks the entries it writes and preserves unrelated
entries. Keep `agentplan.lock.json`: generation and cleanup use its ownership
records to decide which existing content they may change.

## Development

```sh
yarn install
yarn playwright install chromium  # browser test runtime (once per machine/version)
node cli.ts --help        # run the CLI from source
yarn check                # formatting, lint, unused code, CLI/UI types, and all tests
yarn build                # tsdown (→ dist/cli.mjs) + vite (→ dist/ui)
yarn dev:ui               # rebuild dist/ui on save (run `agentplan ui` alongside)
```

`yarn build` runs the two right tools for the two artifacts — tsdown bundles the
CLI to `dist/cli.mjs`, vite builds the Svelte dashboard straight into `dist/ui`
— with no copy step. For dashboard work, run `agentplan ui` (or `node cli.ts ui`)
in one terminal and `yarn dev:ui` in another: vite rebuilds `dist/ui` on every
save and the server serves the fresh files on the next refresh.

## Contributing

1. Branch, make your change, and keep `yarn check` green. It checks formatting,
   lint, unused code, CLI and Svelte types, and unit, integration, and browser tests.
2. Add a bump file describing the change: `yarn bumpy add`. It writes a
   file under `.bumpy/` — commit it with your PR. CI requires one on every PR
   into `main`; it is what drives the version bump and changelog on merge.
3. Open the PR. Merging to `main` releases automatically (see below).

See [AGENTS.md](AGENTS.md) for contributor guidance and [docs/](docs/) for
architecture, the [generate lifecycle](docs/lifecycle.md),
[harness support](docs/harnesses.md), [output families](docs/output-families.md),
and the [vendoring policy](docs/vendoring.md). Start at
[docs/README.md](docs/README.md) for the full map.

## Releasing

agentplan is not published to npm; it ships as a GitHub release (tarball +
sha256 + manifest + `install.sh`), installed and updated gh-natively.

Merging to `main` releases directly, with no intermediate version PR:
[`bumpy`](https://github.com/dmno-dev/bumpy) consumes the committed bump files
to bump the version and `CHANGELOG.md`, tag, and cut the GitHub release, then the
same workflow attaches the CLI assets. The full flow — the `private` +
`publishCommand` nuance, repairing a release's assets, and the local
`release.ts` commands — is in [docs/releasing.md](docs/releasing.md).
