---
description: CLI reference, config reference, worked recipes, decisions, and testing approach for Agentplan's managed surfaces.
---

# Agentplan usage

Agentplan resolves one config into instructions, skills, MCP, settings, custom-agent, and native-file surfaces for each harness. This document covers the CLI, config, worked recipes, design decisions, and testing approach.

## Instruction sources

`sources.instructions` is an array of Markdown sources and exclusions. A string
adds a source to canonical `AGENTS.md` and every dedicated instruction bridge.
An object with `from` and `targets` adds a source to the named bridges.

```jsonc
{
  "sources": {
    "instructions": [
      "AGENTS.base.md",
      { "from": "CLAUDE.extra.md", "targets": ["claudeCode"] },
    ],
  },
}
```

Base entries precede user entries. Each output filters that one stream, expands
globs, and keeps the first occurrence of a concrete file. `AGENTS.md` selects
only strings; a dedicated bridge selects strings plus entries naming its agent.
`targets` must be non-empty, duplicate-free supported agent ids. An agent that
reads `AGENTS.md` directly cannot isolate targeted content and is rejected.
The root `targets` gate controls output, not declaration validity: a targeted
source remains valid while its harness is disabled, but no bridge is written
until that harness is enabled.

### Exclude a file from generated instructions

Add an object with `exclude` to skip a file after Agentplan resolves the source
paths and globs. The exclusion applies to inherited and local sources regardless
of where the exclusion sits in the array. Use the path of the file, relative to
the root config or absolute.

```jsonc
{
  "sources": {
    "instructions": [
      { "exclude": "AGENTS.local.md" },
      { "exclude": "AGENTS.startup.md", "targets": ["claudeCode"] },
    ],
  },
}
```

Omit `targets` to exclude the file from every generated instruction file,
including `AGENTS.md`. With `targets`, Agentplan skips the file only in the
named instruction bridges. Run `agentplan generate` to apply the exclusions.
Edit exclusions in `agentplan.jsonc`.

If you exclude every source for `AGENTS.md`, Agentplan writes only the generated
header and warns that all matching sources were excluded.

## CLI reference

The binary is `agentplan`. Without `--config`, it walks upward from the current directory to find the nearest `agentplan.jsonc` (then `agentplan.json`), stopping at your home directory. Pass `--config <path>` to override.

### generate

Resolves config and materializes every managed surface plus the lock and schema.

```
agentplan generate [--config <path>] [--dry-run] [--json | --text]
```

Without `--dry-run`, all files are written. With `--dry-run`, the plan is computed and reported but nothing is written.

Example (text output, the default; pass `--json` for machine-readable output):

```
Generate complete.
Config: /path/to/project/agentplan.jsonc

Managed MCP entries:
  written  opencode.json :: docs
  written  .mcp.json :: docs
```

Every MCP surface is owned-entry (design-04): each row is one managed server entry spliced into that harness's user-owned config file, in `file :: entry` form.

Example (`--dry-run --json`):

```
agentplan generate --dry-run --json
```

```json
{
  "configPath": "/path/to/project/agentplan.jsonc",
  "dryRun": true,
  "noOp": false,
  "agents": null,
  "ownedEntryArtifacts": [
    {
      "state": "written",
      "artifactPath": "opencode.json :: docs"
    },
    {
      "state": "written",
      "artifactPath": ".mcp.json :: docs"
    }
  ]
}
```

Possible `state` values on an owned-entry row: `written`, `removed`, `unchanged`, and `preserved` (the entry was edited by hand, so it is yours and the write was declined). The text report hides `unchanged` rows; JSON keeps them.

Warnings print to stderr in `Warning: <summary>` format. `UserFacingError` prints as `Error: <summary>` to stderr and exits 1. Any other thrown error also exits 1.

Exit codes: `0` on success (including dry runs and no-ops), `1` on error or when a skill needs repair. A blocked update prints `Generate incomplete.`; safe updates still apply. JSON reports include `incomplete`, and dry runs also return `1` when updates are blocked.

### skills repair

When generation preserves a runtime skill because its ownership check fails,
`generate`, `skills list`, and `doctor` explain why and point to repair. Added
files, such as an installed `node_modules` directory, count as local changes.
Generation leaves those files untouched; repeating it cannot resolve the conflict.

```sh
agentplan skills repair <runtime-name> --dry-run
agentplan skills repair <runtime-name>
```

Use the name shown in `skills list`. Repair moves the entire selected runtime
entry to a unique directory under `.agentplan/skill-backups/`, then runs skill
generation. It prints the exact backup path. The backup retains local edits,
dependencies, and symlinks; repair does not copy them into the new runtime.
Review intentional edits and move them into the configured source package.
Keep generated dependencies outside managed skill packages to avoid the same conflict.

Repair requires a valid workspace ownership lock; run `agentplan generate` first
if it is missing or invalid. It accepts only an enabled skill whose runtime generation preserves. It
rejects path arguments, symlinked runtime or backup parent directories, and a
source stored inside the selected runtime entry. Source validation runs before
any files move. If generation fails, repair restores the original when the
runtime path is empty; otherwise it reports the retained backup without
overwriting partial output. Agentplan mutation commands must run serially.

### clean

Removes everything `generate` produced, using `agentplan.lock.json` as the manifest. It is the inverse of `generate`: clean first rewrites or deletes manifest authority, then removes approved instruction bridges, skills bridge symlinks, copied skill runtime packages, and custom-agent files; splices managed MCP/settings content from user-owned config files; and removes a matching `AGENTS.md`.

```
agentplan clean [--config <path>] [--dry-run] [--json | --text]
```

Removal re-proves ownership and Phase-A path identity immediately before each commit step, exactly as `generate` does: a file whose content no longer hashes to the lock proof (you edited it), a symlink retargeted by hand, or an `AGENTS.md` that no longer matches the deterministic re-assembly is preserved, never deleted. `agentplan.jsonc` (your source config) is never touched. The supported concurrency model serializes agentplan mutation commands; external editors and filesystem tools should finish atomic replacements before clean starts.

Clean runs as one transaction that always revokes authority before it strips the content that authority covers. First it predicts, read-only, what each lock record would do and which claims survive: a record it strips or finds already absent ends its claim, while a drifted or unresolvable record keeps its claim. Then it writes the new lock (or deletes it when nothing survives) BEFORE touching any file. Only then does it strip the content. So a crash between the lock write and the strips, or a strip that re-proves-and-declines, leaves agentplan's own content orphaned but never leaves a stale claim that a later clean could turn on a file you re-created. This is the same for every record kind: whole files, symlinks, MCP entries, settings keys, and settings array elements.

Two consequences worth knowing. A partial clean (something drifted, so the lock survives) REWRITES the lock, dropping the removed and already-missing records' claims and keeping only the survivors' claims, rather than keeping the old lock verbatim. And if the lock holds a record clean cannot parse, or overlapping valid records claim the same physical file or logical entry/array path, or a record reaches its target through a symlinked parent, the lock cannot be safely rewritten, so clean fails closed: it strips nothing at all and leaves the lock byte-for-byte, so you can repair or regenerate. Clean never orphans a file the lock owns and never deletes a file it cannot prove it owns.

Requires a prior `generate`. With no lock present, clean reports `Nothing to clean` and exits `0`.

With `--dry-run`, the same ownership proofs run but nothing is unlinked or deleted; the report describes the would-be plan.

Example (text output, the default):

```
Clean complete.

Artifacts:
  removed  CLAUDE.md
  removed  .agents/skills/demo-skill

Managed entries:
  removed  opencode.json :: docs
  removed  .mcp.json :: docs

removed AGENTS.md (matched generated)

deleted lock + schema
```

The `Managed entries:` rows are per-server splices out of user-owned MCP config files (`file :: entry`); the files themselves survive clean, along with everything else you put in them.

Example with a hand-edited file:

```
Clean complete.

Artifacts:
  preserved (user-edited) CLAUDE.md

Managed entries:
  removed  .mcp.json :: docs

preserved AGENTS.md (you edited it)

lock retained (2 path(s) preserved)
```

Report vocabulary: per artifact `removed` / `preserved (user-edited)` / `missing`; per managed entry `removed` / `preserved (user-edited)`; for `AGENTS.md`, `removed (matched generated)` / `preserved (you edited it)`; and a final `deleted lock + schema` or `lock retained (N path(s) preserved)`. `--dry-run` prints the same plan with `would delete lock + schema` and writes nothing.

Exit codes: `0` on a full clean (or nothing to clean), `1` when any path was preserved, so a script can tell a complete uninstall from one that left residue behind.

### list

Reads the lock file and reports resolved sources, agent status, skills, declared MCP servers, managed entries, and native files. Requires a prior `generate` run.

```
agentplan list [--config <path>] [--json | --text]
```

When stdout is a TTY, defaults to `--text`. In a pipe or CI environment, defaults to `--json`.

Example (`--text`):

```
Config: /path/to/workspace/agentplan.jsonc

Sources:
  PATH                             ORIGIN
  -------------------------------  ------
  AGENTS.base.md  base
  AGENTS.role.md                   base
  AGENTS.user.md                   base

Agents: bridges write a per-tool file; universal agents read AGENTS.md.
Bridges: claudeCode, junie (no ~/.junie), gemini (no ~/.gemini)
Universal: opencode, codex, cursor (no ~/.cursor), copilot, pi

MCP:
  knip -> opencode, claudeCode, codex, copilot
  svelte -> opencode, claudeCode, codex, copilot

Skills: 82 enabled, 72 disabled, synced
  standalone: agentplan-meta, handholding-explanation, +40 more
  scoped: android-client (11), ios-client (9), +7 more repos

Healthy.

Full skills tree: agentplan skills list
```

Each MCP line names a declared server and the harnesses whose config files carry its managed entry. The JSON output additionally carries the per-server `desiredTargets` / `materializedTargets` / `omittedTargets` arrays and a `managedEntries` list (one `{ file, name }` row per managed server entry the lock owns). Judging on-disk entry state (drifted, absent, unreadable) is `doctor`'s job, not list's: list projects the lock and config only.

Returns `1` if the lock file does not exist (run `agentplan generate` first).

### doctor

Checks every generated or managed artifact against the current config and sources. Whole files, symlinks, MCP entries, settings keys, custom agents, and native files are verified with their ownership proof.

```
agentplan doctor [--config <path>]
```

Errors print to stderr as `Error: <message>`. Warnings print as `Warning: <message>`. Typical MCP messages (each names the entry in `file :: entry` form and carries a stable code):

```
Warning: managed MCP entry opencode.json :: docs was edited and is now preserved as yours   (owned-entry-drifted)
Warning: managed MCP entry .mcp.json :: docs is missing from the file                       (owned-entry-absent)
Warning: cannot read managed MCP entry .cursor/mcp.json :: docs: its file is missing or does not parse   (owned-entry-unreadable)
```

An edited managed entry is preserved as yours (updates stop flowing to it); a missing entry or unreadable containing file fail-closes to a `Warning` with `rerun agentplan generate` as the fix, never touching the file. A literal secret inside a managed entry of a git-tracked file is an `Error` (`mcp-owned-entry-secret-literal`).

Exit codes: `0` when there are no errors (warnings are non-fatal), `1` when any error is present.

### ui

Opens the browser dashboard: a local editor for the whole agentplan setup (skills, skillsets, MCP servers, instruction sources, and harness gates). Edits apply immediately and regenerate the affected surfaces, so there is no separate `generate` step while the dashboard is open.

The dashboard authors universal instruction paths. Targeted entry creation
remains an advanced JSONC edit; the dashboard displays and removes targeted
entries by their full audience.

```
agentplan ui [--config <path>] [--no-open]
```

`--no-open` starts the server and prints its tokenized URL to stdout instead of launching a browser.

Because the server can trigger generation, it is locked down:

- It binds to loopback only (`127.0.0.1`) and is never exposed on a network interface.
- Every request carries a per-launch token; a request without it gets `403`.
- The `Host` header must name a loopback host, which closes the DNS-rebinding hole even though the socket is already loopback-bound.
- Mutations additionally require a loopback `Origin`, so no cross-site page can write.

The dashboard's visual design system (tokens, control heights, button and badge roles, provenance display, the row and table chassis) is documented in [the dashboard design system](../ui/DESIGN.md).

## Config reference

MCP server config lives in the `mcp` top-level key of `agentplan.jsonc`, a bare map from server name to server definition. It is optional: a workspace with no `mcp` key declares no servers. The separate root `targets` map, keyed by `AgentId`, controls which agents receive files.

`agentplan.lock.json` and `agentplan.schema.json` are generated files; do not hand-edit them. The MCP config files (`opencode.json`, `.mcp.json`, `.cursor/mcp.json`, `.junie/mcp/mcp.json`, `.gemini/settings.json`, `.vscode/mcp.json`, `.codex/config.toml`) are YOURS: agentplan owns only the individual server entries it splices into them (design-04), and your other content in those files is preserved. Hand-editing a managed entry's value hands that entry to you — updates stop flowing to it until you restore it or remove it.

### Full annotated example

```jsonc
{
  // Inherits base config from the workspace layer.
  // targets and mcp from the base are merged
  // per the rules below before user values are applied.
  "extends": "./agentplan.default.json",

  // targets is the single root gate, keyed by AgentId. One entry gates
  // every surface an agent owns (instruction bridge, skills bridge, MCP
  // artifact). Values are "enabled" or "disabled".
  // Entries here override the detection default in either direction.
  // Without an entry, the bridges follow detection alone, and the MCP
  // artifact is enabled when servers exist and the tool is detected installed.
  "targets": {
    "opencode": "enabled",
    "claudeCode": "disabled",
    "cursor": "disabled",
    "junie": "disabled",
    "codex": "disabled",
  },

  // mcp is a bare server map: every key is a server name. There is no
  // servers wrapper and no type field; local vs remote is inferred from
  // command vs url.
  "mcp": {
    // Local server: runs a child process via stdio.
    // Inferred local because command is present (and url is absent).
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
      "env": {
        "DOCS_ROOT": "./docs",
      },
      // cwd is resolved relative to the Agentplan root.
      "cwd": ".",
      // timeoutMs is expressed in milliseconds.
      // Target mappers translate units when needed (e.g., Codex uses startup_timeout_ms).
      "timeoutMs": 5000,
      // enabled defaults to true; may be omitted.
      "enabled": true,
    },

    // Remote server: connects via HTTP/HTTPS.
    // Inferred remote because url is present (and command is absent).
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        // env/headers values are secret-bearing.
        // They never appear in lock metadata, list output, or doctor output.
        "Authorization": "Bearer ${GITHUB_TOKEN}",
      },
      // oauth may be true, false, or an object with only two optional
      // fields: resource (string) and scopes (string[]).
      // Unknown keys are rejected at validation.
      // Secrets belong in env or headers, never in oauth.
      // Cursor and Junie authorize OAuth interactively at runtime,
      // so the canonical model does not need to specify a flow.
      "oauth": true,
      "timeoutMs": 5000,
      "enabled": true,
    },

    // Disabled stub: marks a server as intentionally absent.
    // Valid only when the server already exists in the base config
    // (to suppress an inherited server) or as a forward declaration.
    // Must not include command, args, env, url, headers, or oauth.
    // An explicit type field is rejected anywhere, not just here.
    "internal-search": {
      "enabled": false,
    },
  },
}
```

### Server name rules

Server names are stable artifact identities. The validator enforces:

- Must start with a letter or digit (`[A-Za-z0-9]`).
- May contain letters, digits, `.`, `_`, and `-`.
- Pattern: `/^[A-Za-z0-9][A-Za-z0-9._-]*$/`

Names that include whitespace, path separators, or control characters are rejected with a path-aware validation error.

### Targets

Every target shares one default rule: it is enabled when servers are declared in the merged config and its tool is detected installed. Servers declared in the shared base config count, since extending the base config is itself the opt-in. An explicit root `targets.<agentId>` entry overrides detection in either direction.

The generated [MCP support table](../README.md#supported-harnesses) is the source of truth for target ids, detection paths, artifacts, formats, and container keys.

### extends and base/user merge

When `extends` points to a base config, Agentplan merges in this order:

1. Load the base config.
2. Overlay the root `agentplan.jsonc`.
3. Apply defaults after overlay so defaults never erase local intent.

Merge rules for `targets` and `mcp`:

- Root `targets` is a keyed map. User values override base values by `AgentId`.
- `mcp` is a keyed server map. User values override base values by server name. Overrides are whole-server replacements.
- Agentplan does not deep-merge `env`, `headers`, or OAuth objects. Changing connection details means restating the full server.
- A user override of `{ "enabled": true }` with no other fields restores the inherited base server (re-enable shorthand).
- A user override of `{ "enabled": false }` suppresses an inherited server. The disabled stub must not include connection fields.

## sources.files

`sources.files` distributes whole harness-native files — a Claude output style, a `statusline.sh`, a `.cursor/sandbox.json`, a harness-specific agent definition the portable custom-agent schema deliberately rejects — into their shared harness directories, owned per file and auto-updated on `generate`. These are files with no translation need: copied verbatim, byte for byte. The point over a manual `cp`/`git pull` is that a shared base config can declare the set once and every downstream config inherits it, and a source change flows on the next `generate` instead of going stale silently. The deep reference is [design/design-05-native-files.md](design/design-05-native-files.md).

It lives under `sources` because `sources` is **external content pulled from a file on disk** — instructions, skills, custom agents, and these whole files all read their bytes from a source path. Top-level keys are reserved for inline declarations and local knobs (`mcp` server objects, `targets`, the `skills` toggle map). The user-facing key is `sources.files`; internally the surface is still called `native-file` (ownership kind, lock record, id namespace).

### Config shape

`sources.files` is an array of `{ from, to }` pairs. Read each left to right — where the file lives, then where it goes, the `cp`/`rsync` direction:

```jsonc
{
  "sources": {
    "files": [
      { "from": "base/.claude/statusline.sh", "to": ".claude/statusline.sh" }, // file -> file
      {
        "from": "base/.claude/output-styles/**/*.md",
        "to": ".claude/output-styles/",
      }, // glob -> folder
      { "from": "base/.cursor/", "to": ".cursor/" }, // folder -> folder
    ],
  },
}
```

- `from` is a literal file path, a glob (any `*`), or a folder (a trailing `/`, copied recursively). A folder is sugar for `<dir>/**/*` — every file under the directory at any depth. It resolves against the workspace config root with the same source-glob machinery instructions, skills, and custom agents use; under `extends` it still resolves against the config root, not the declaring base file. Brace alternation (`config.{a,b}.md`) is NOT glob syntax here (only `*` is recognized), so such a `from` is treated as a plain literal filename.
- `to` is a root-relative, containment-checked destination. A trailing `/` means a directory target; otherwise a file target. The trailing-`/` = directory convention is symmetric with `from`.
- A bare `from` that resolves to a directory on disk is a config error with a hint to add the trailing `/` — a directory is always spelled explicitly, never inferred.

### Mapping cases

The `from` shape and whether `to` is a directory decide the mapping:

| `from`         | `to`            | Result                                                                     |
| -------------- | --------------- | -------------------------------------------------------------------------- |
| literal file   | file            | 1:1 (`base/x.sh` -> `.claude/x.sh`)                                        |
| literal file   | directory (`/`) | lands at the basename (`base/x.sh` -> `.claude/x.sh` for `to: ".claude/"`) |
| glob or folder | directory (`/`) | mirrors the subtree below the fixed (non-wildcard) prefix, never flattened |
| glob or folder | file            | config error — many sources cannot share one filename                      |

Mirroring is by segment, so two same-named files in different source directories land at distinct targets. `base/styles/**/*.md` matching `a/one.md` and `b/one.md` into `to: ".claude/styles/"` produces `.claude/styles/a/one.md` and `.claude/styles/b/one.md`, not a collision.

A literal `from` naming a missing file is a config error (you named a specific thing). A glob or folder that currently matches nothing is a warning, not an error — a valid pattern before its source directory is populated is legitimate and simply materializes nothing.

### Override and drop under extends

A downstream config adjusts an inherited set by declaring the same `to`. Resolution is a single left-to-right fold over the merge-order entries (base first), keyed on the exact declared `to` string: a `from` entry sets or repoints that binding, a `{ to, drop: true }` tombstone deletes it, and a later declaration supersedes an earlier one.

```jsonc
// base config
"sources": { "files": [
  { "from": "base/.claude/statusline.sh", "to": ".claude/statusline.sh" },
  { "from": "base/.cursor/sandbox.json",  "to": ".cursor/sandbox.json" },
] }

// downstream config
"sources": { "files": [
  { "from": "./ci/statusline.sh", "to": ".claude/statusline.sh" }, // repoint: same `to`, own source
  { "to": ".cursor/sandbox.json", "drop": true },                  // drop the inherited sandbox
] }
```

An entry declares exactly one of `from` or `drop: true`; both, or neither, is an error. A same-layer duplicate `to` is an error (a genuine mistake); a cross-layer duplicate is the legal override. A tombstone matching no live binding is a warning (a no-op drop).

Granularity is the exact declared `to` string, so a drop does not reach inside a directory mapping. A base `{ to: ".cursor/" }` and a child `{ to: ".cursor/sandbox.json" }` have different keys, so the fold keeps both — and they then collide at expansion, which is a hard error. To shadow one file inside an inherited `dir -> dir` mapping, drop the whole directory declaration and redeclare the subset you want.

### What you can target

Targets are restricted to known harness directories (the anti-dumping-ground guard), derived from the agent registry rather than declared, which is why there is no `target` field. The concrete rules, each a hard error when violated:

- The destination must be under a registered harness dot-dir: `.claude`, `.codex`, `.cursor`, `.gemini`, `.junie`, `.opencode`, or `.pi`. A path under no harness home (`.prettierrc`, `.devcontainer/…`, a bare root file) is rejected as `not-a-harness-dir`.
- NOT an owned-entry MCP config file — `opencode.json`, `.mcp.json`, `.codex/config.toml`, `.cursor/mcp.json`, `.gemini/settings.json`, `.junie/mcp/mcp.json`, `.vscode/mcp.json`. agentplan splices individual MCP server entries into these (design-04); their managed content travels via the MCP surface, never a whole-file copy.
- NOT a cross-read custom-agent directory — `.claude/agents` and `.codex/agents` — in v1. Cursor auto-reads both beyond its own `.cursor/agents`, and a verbatim copy cannot be proven valid for those other readers, so it is excluded. (A harness's own agent dir that no other harness reads, such as `.cursor/agents`, is a fine target.)
- NOT `.github/*` (shared repo-hosting infrastructure, not a harness-private home) and NOT `.vscode/*` (no registered agent owns it; VS Code appears only as the `.vscode/mcp.json` owned-entry surface).
- NOT a reserved Agentplan path — `AGENTS.md`, `agentplan.jsonc`/`agentplan.json`, `agentplan.lock.json`, `agentplan.schema.json`, `.gitignore`, or anything under `.agents/skills`.

### The executable bit

An executable target (a `statusline.sh` that must run) takes its bit from the source file's mode on disk, not a config field. `chmod +x` the source once and the executable bits (`mode & 0o111`) ride along with the verbatim copy; a non-executable source lands non-executable. There is no `executable: true` field and no filename convention. Only the executable bits are carried, never the full read/write mode, so unrelated permission state does not leak. `doctor` reports a drifted exec bit even when the file's bytes are unchanged.

> A `git core.fileMode=false` clone loses the source bit, so the copy lands non-executable and `doctor` reports permanent mode drift. Known ceiling, not blocked.

## sources.settings

`sources.settings` distributes individual settings keys into a harness's own config file: an `outputStyle` in `.claude/settings.json`, a `model` in `.codex/config.toml`, a `theme` in `opencode.json`. These files are co-authored. You write your keys, and agentplan contributes a few. agentplan owns ONLY the keys you declare; every other key in the file stays yours, untouched. The point over a manual edit is the same as `sources.files`: a shared base config declares the key set once, every downstream config inherits it, and a source change flows on the next `generate` instead of going stale silently. Where `sources.files` owns a whole file and `mcp` owns per-server entries under one block key, `sources.settings` owns arbitrary top-level keys at the document root.

It lives under `sources` because `sources` is **external content pulled from a file on disk**: each entry has a `from` fragment whose keys are read at generate, the same as instructions, skills, custom agents, and whole files. Ownership mode (whole-file versus per-key) is a separate per-surface property, not what the namespace organizes.

### Config shape

`sources.settings` is an array of `{ from, to }` entries. `from` is the fragment file that holds the keys, and `to` is the co-authored target config file. By default an entry owns every top-level key in the fragment; an optional `keys` array narrows ownership to a subset:

```jsonc
{
  "sources": {
    "settings": [
      // Own the whole fragment: every top-level key it holds.
      {
        "from": "base/.claude/settings.keys.json",
        "to": ".claude/settings.json",
      },
      // Narrow with `keys`: own only these top-level keys of the fragment.
      {
        "from": "base/.codex/config.keys.toml",
        "to": ".codex/config.toml",
        "keys": ["model", "approval_policy"],
      },
    ],
  },
}
```

- `from` is a source file resolved against the workspace config root, like every other source. It is read in the target's format: a JSON target parses it with the JSONC reader (comments and trailing commas allowed), a codex TOML target parses it as TOML. Its root must be a table or object of top-level keys; a bare array or scalar document is a config error.
- A leading `~` in any string value of the fragment (`~` alone, or a `~/...` path) expands to the generating user's home directory, at any nesting depth. A shared fragment can therefore carry a per-machine path — an `env` entry pointing at a file under the user's home — and each machine materializes its own absolute value; harness env maps perform no shell expansion, so without this a literal `~` would reach the tool dangling. A `~` that is not a leading path prefix (`a~b`, `value/~`) passes through untouched, and there is no escape for a literal leading `~/`.
- `to` is the co-authored target config file. Its harness, format, reserved keys, and gate are resolved from the registry, so there is no `target` field.
- `keys` is OPTIONAL (see below). Omit it to own the whole fragment; list an array to narrow.

### The keys list

By default (`keys` omitted) an entry owns every top-level key present in the fragment. The `from` file is a curated fragment authored to be distributed, so its top-level keys ARE the set to own. It tracks the fragment across regenerates: a key added to the fragment is picked up, a key removed is spliced back out.

An optional `keys` array narrows ownership to exactly those top-level keys of the fragment. Each member must be a string naming a top-level key. A non-string member is a hard config error: the list is the ownership identity, so a malformed member is rejected loud, never silently dropped. An empty list is an error too (omit `keys` for own-all instead).

Owning a key owns its value at the right grain. A scalar (`model`) or an object with no array inside (`statusLine`) is owned whole: its value is written as one unit and preserved on drift. A key whose value CONTAINS an array — a top-level array, or an object with arrays inside like Claude's `permissions` (`allow`/`deny`) — is co-authored WITHIN the value, so agentplan MERGES it by element instead of owning it whole (see [Array-element merge](#array-element-merge) below). Owning `permissions` therefore keeps every element you appended and adds the fragment's beside them. This element-level merge, together with the reserved-key rejection below, is what makes own-all safe on a full settings file: pointing `from` at your whole `.claude/settings.json` merges its `permissions` and never touches its MCP block.

### Array-element merge

When an owned key's value contains an array, agentplan owns the individual ELEMENTS it wrote, identified by content hash, and merges them with yours rather than owning the whole array (design-08). On each `generate`, for every array leaf (e.g. `permissions.allow`):

- Your elements — anything agentplan never wrote — are kept, in place, untouched.
- The fragment's elements are added after yours, in fragment order (`allow`/`deny` are order-insensitive sets, so this is stable).

Both JSON and TOML targets write element-level surgical: agentplan edits single elements at their exact path and never re-serializes an owned key's whole value, so everything OUTSIDE the edited value's span survives verbatim — a comment beside an unrelated key, a datetime sibling, other keys' values, and the blank lines between them. What is NOT guaranteed is the exact blank-line or whitespace layout immediately around an edited value: a single-line TOML array's value span is re-emitted when an element is added or removed, so spacing inside that span may shift. A container key you authored is never deleted, even when teardown strips the last agentplan element out of it (`permissions: []` / `permissions: {}`, or a TOML `allow = []` under `[policy]`, stays as you wrote it): agentplan owns elements, never your container. One TOML-only difference: a comment written INSIDE a merged SINGLE-LINE TOML array is re-rendered away (the array's value span is re-emitted), while the JSON path preserves in-array comments too. (A multi-line TOML array is declined whole rather than merged — see below — so this only affects arrays on one line.)

- An element the fragment drops that agentplan owned is removed; your elements stay.
- An element you removed that agentplan previously owned is NOT re-added — removing an owned element reads like deleting an owned key.
- An element you wrote by hand that equals one the fragment wants (a squatter) is left as yours, not duplicated or claimed.
- An element agentplan owns that you duplicated (two identical copies on disk) is ambiguous — agentplan cannot tell its copy from yours — so both copies are kept and agentplan stops claiming that element rather than risk deleting your copy.

Those three are the ambiguous cases. They never fail the run and never overwrite your element; each emits one `settings-array-merge-declined` warning naming the key, the array path, and the reason (`user-squatter-collision`, `owned-element-removed`, or `owned-duplicate-ambiguous`), grouped in the report under "Settings array merge:". A scalar or object leaf inside an array-containing key is owned whole, proof-checked exactly like a key: written when new or provably agentplan's, preserved on drift. A present value of a different KIND than the fragment wants (you wrote a string where the fragment brings an object or array) is unproven and left exactly as you wrote it. A key that is a scalar one run and an array the next migrates cleanly between the whole-value and element-level records.

`clean` splices agentplan's owned array elements back out too, re-proving ownership per element: your elements and the file survive, and a single owned element is removed while a duplicated or hand-edited one is left to you. Settings-array records go through the same transaction as every other record kind. When the lock survives (something else drifted), `clean` strips the element and REWRITES the lock, dropping that record's claim, so a later `clean` never turns a stale element hash on a matching element you re-add. If it cannot splice the element (a reformatted or otherwise unspliceable layout), it re-proves ownership against the live file and keeps only what is still there, leaving the element orphaned in place rather than claiming one that is gone. The one exception is a lock holding a record `clean` cannot parse at all: then the lock cannot be safely rewritten, so `clean` strips nothing and leaves everything, including the settings-array records, byte-for-byte until you repair or regenerate.

Four TOML shapes are handled fail-closed (the affected key is left untouched, no data loss). A fifth TOML ceiling is not a decline but a lossy re-render: a comment written INSIDE a merged single-line TOML array is re-rendered away (described above). The four fail-closed shapes:

- **TOML datetimes agentplan would OWN.** agentplan cannot rewrite a TOML datetime (`expires = 2024-01-02T03:04:05+02:30`) without losing its precision or offset — it retains no source literal and would re-serialize a normalized, millisecond-truncated value. Because the surgical write edits only owned leaves, a datetime you wrote as a SIBLING of a merged array is preserved byte-for-byte and the array still merges — no decline. The fail-close is narrow: only a datetime agentplan would itself write declines — a fragment shipping a datetime as an owned scalar or as an element of an owned array. That key is left untouched and one `settings-array-merge-datetime-unsupported` warning fires. (An array-free owned key whose value is a datetime is declined the same way, before it reaches the writer.) If a datetime is the whole owned value, the underlying write declines with a `settings-write-declined` error instead.
- **TOML array-of-tables** (`[[x]]`). The conservative splicer cannot delimit an array-of-tables span, so any file containing one declines the whole settings write (`settings-write-declined`); nothing is written.
- **TOML arrays of object (inline-table) elements.** agentplan has no inline-TOML representation for a plain object, so an owned TOML array containing one (`rules = [{ name = "..." }]`) cannot be merged: the write declines whole (`settings-write-declined`) and the file is left untouched. (JSON arrays of object elements DO merge, by whole-content hash.)
- **Multi-line TOML arrays.** The line-oriented TOML splicer only edits an array written on a single line. If you reformat an owned array across several lines (`allow = [` … `]`), a merge that needs to touch it declines the whole settings write (`settings-write-declined`) and the file is left untouched — but agentplan re-proves ownership against the file (which still parses) and RETAINS the element still present there, so nothing it already placed is orphaned. Put the array back on one line to let the merge resume.

### Reserved keys

A settings entry may not target a key another surface of the file owns. On a file that also holds MCP servers (`opencode.json`, `.codex/config.toml`, `.gemini/settings.json`), the MCP block key (`mcp`, `mcp_servers`, or `mcpServers`) is reserved by the `mcp` surface. Targeting a reserved key is a hard error, whether you are owning it or dropping it with a tombstone.

### Ownership lifecycle

The keys ride design-04's owned-entry engine, the unit widened from a server entry to a top-level key:

- On `generate`, each declared key is spliced into `to` and its value is recorded under a per-key hash. The file is created if absent, holding only the owned keys, and is yours from birth.
- When the fragment changes, the owned key's value is rewritten on the next `generate`.
- If you edit an owned key by hand, the hash no longer matches, and agentplan relinquishes that one key rather than clobbering it, warning once. Sibling owned keys keep updating. A key of the same name you wrote before agentplan first owned it (a squatter) is likewise preserved, unclaimed.
- Removing the declaration while the harness is enabled splices the key back out of `to`, proving ownership first (the value still matches the recorded hash), and leaves your other keys.
- `clean` removes only the owned keys, re-proving ownership per key. It never deletes the file, never prunes its directory, and never touches a co-hosted MCP block (that is a separate owned-entry record).

### The gate

A settings entry writes only to an ENABLED harness, the same `targets` gate every surface honors: an explicit `targets.<agentId>` preference, or the detection default when omitted. Disabling a harness REMOVES its owned settings keys, the same disable lifecycle MCP and native files follow: agentplan splices out the keys it owns and drops the claim, re-proving ownership at each removal so a key you edited by hand is preserved. The file's other keys are never touched. Re-enabling re-materializes the owned keys. Keys also leave a file when their declaration is removed while the harness is enabled.

### Override and drop under extends

`sources.settings` exists for base-config distribution, so it inherits the same override and drop fold as `sources.files`, one level finer: the ownership identity is the pair `(to, key)`, not `to` alone. Resolution is a single left-to-right fold over the merge-order entries (base first): a `from` entry binds each of its keys, a later entry for the same `(to, key)` supersedes it, and a `{ to, drop: [...] }` tombstone cancels each key it names.

```jsonc
// base config
"sources": { "settings": [
  { "from": "base/.claude/settings.keys.json", "to": ".claude/settings.json", "keys": ["outputStyle", "statusLine"] },
] }

// downstream config
"sources": { "settings": [
  { "from": "./ci/settings.keys.json", "to": ".claude/settings.json", "keys": ["outputStyle"] }, // override: own outputStyle from a different fragment
  { "to": ".claude/settings.json", "drop": ["statusLine"] },                                      // drop the inherited statusLine, keep the rest
] }
```

Disjoint keys of one file compose: a base owning `.claude/settings.json` `outputStyle` and a child owning its `statusLine` both land, both owned. The same `(to, key)` twice in ONE config layer is an error (a genuine mistake); the same pair across layers is the legal override. A tombstone that matches no live key is a warning (a no-op drop). An entry declares exactly one of `from` or `drop`; both, or neither, is an error. `keys` and `drop` never coexist: `keys` narrows what a `from` entry OWNS, `drop` lists the inherited keys a tombstone suppresses, and there is no drop-all form (a tombstone always names its keys, and an empty `drop` is an error).

### What a settings entry can target

`to` must be a settings file declared by a harness adapter. Anything else is rejected as not a settings file. The generated [support table](../README.md#supported-harnesses) is the exact target and format matrix.

When a settings file also holds MCP servers, its MCP container key is reserved. Settings keys and MCP entries can therefore cohabit the file while remaining disjoint.

## Worked recipes

Harness bridges (instruction files and skills symlinks, such as `CLAUDE.md` and `.claude/skills`) activate automatically when the corresponding tool is detected installed on the system. Detection checks each Agent's declared `globalConfigPaths` under the user's home directory. A root `targets.<agentId>: "enabled"/"disabled"` preference overrides detection for any agent. A bridge has no intrinsic precondition, so the gate alone decides it.

The MCP artifact reads the same `targets` gate and ANDs one intrinsic precondition: a target defaults to enabled when servers are declared and the tool is detected installed. Base-declared servers count, because extending the shared base config is itself the opt-in. To stay in control, disable an agent with `targets.<agentId>: "disabled"`, disable a single server with a per-server `{ "enabled": false }` override, or declare your own servers. Explicit `targets.<agentId>` always wins. Because the gate composes each surface's precondition, an agent set to `"enabled"` with no servers still gets its bridges but no empty `.mcp.json`.

### Enable one local server (detection picks the targets)

Add a server to `mcp`. Every detected tool's target is implicitly enabled. The examples below assume opencode is the installed tool.

```jsonc
{
  "extends": "./agentplan.default.json",
  "mcp": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
    },
  },
}
```

Run:

```
agentplan generate
```

Output:

```
Generate complete.
Config: /path/to/project/agentplan.jsonc

Managed MCP entries:
  written  opencode.json :: local-docs
```

### Enable the Claude Code project `.mcp.json`

Set root `targets.claudeCode` to `"enabled"`. Both local stdio and remote http servers are materialized; remote entries are written as `{ "type": "http", "url": ..., "headers"? }` (transport verified against [Claude Code MCP docs](https://code.claude.com/docs/en/mcp), checked 2026-06-10). The `type` field is emitted for Claude Code and Gemini; Cursor and Junie keep their url-only remote shape.

```jsonc
{
  "extends": "./agentplan.default.json",
  "targets": {
    "claudeCode": "enabled",
  },
  "mcp": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
      "env": {
        "DOCS_TOKEN": "${DOCS_TOKEN}",
      },
    },
  },
}
```

Generated `.mcp.json`:

```json
{
  "mcpServers": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
      "env": {
        "DOCS_TOKEN": "${DOCS_TOKEN}"
      }
    }
  }
}
```

### Enable the Cursor project `.cursor/mcp.json`

```jsonc
{
  "extends": "./agentplan.default.json",
  "targets": {
    "cursor": "enabled",
  },
  "mcp": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
    },
    "search": {
      "url": "https://mcp.example.com/search",
      "headers": {
        "X-Workspace-Id": "${WORKSPACE_ID}",
      },
    },
  },
}
```

Generated `.cursor/mcp.json` (disabled servers are omitted; remote OAuth servers are written as plain `url`/`headers` since Cursor authorizes at runtime):

```json
{
  "mcpServers": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"]
    },
    "search": {
      "url": "https://mcp.example.com/search",
      "headers": {
        "X-Workspace-Id": "${WORKSPACE_ID}"
      }
    }
  }
}
```

### Enable the Junie project `.junie/mcp/mcp.json`

Set root `targets.junie` to `"enabled"`. The generated file uses the same `mcpServers` root as Cursor; Junie authorizes remote OAuth servers interactively at runtime via `/mcp` Authorize.

```jsonc
{
  "extends": "./agentplan.default.json",
  "targets": {
    "junie": "enabled",
  },
  "mcp": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
    },
  },
}
```

Generated `.junie/mcp/mcp.json`:

```json
{
  "mcpServers": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"]
    }
  }
}
```

### Enable the Codex project `.codex/config.toml`

Codex uses a TOML output family, not `mcpServers` JSON. Set root `targets.codex` to `"enabled"`. Disabled servers are emitted as pure `enabled = false` entries so Codex can represent them without exposing inactive connection details.

```jsonc
{
  "extends": "./agentplan.default.json",
  "targets": {
    "codex": "enabled",
  },
  "mcp": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
      "cwd": ".",
      "timeoutMs": 5000,
      "env": {
        "DOCS_TOKEN": "${DOCS_TOKEN}",
      },
    },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${GITHUB_TOKEN}",
      },
      "oauth": {
        "scopes": ["repo"],
        "resource": "https://api.githubcopilot.com",
      },
    },
  },
}
```

Generated `.codex/config.toml`:

```toml
[mcp_servers."github"]
url = "https://api.githubcopilot.com/mcp/"
enabled = true
scopes = ["repo"]
oauth_resource = "https://api.githubcopilot.com"

[mcp_servers."github".http_headers]
Authorization = "Bearer ${GITHUB_TOKEN}"

[mcp_servers."local-docs"]
command = "node"
args = ["scripts/mcp/local-docs.js"]
cwd = "."
enabled = true
startup_timeout_ms = 5000

[mcp_servers."local-docs".env]
DOCS_TOKEN = "${DOCS_TOKEN}"
```

### Disable or remove a server

To suppress an inherited server, add a disabled stub with only `enabled: false`. Connection fields must be absent.

```jsonc
{
  "mcp": {
    "github": {
      "enabled": false,
    },
  },
}
```

`agentplan list` will show `github` as disabled. opencode emits `{ "enabled": false }` for it; `mcpServers`-family outputs (`claudeCode`, `cursor`, `junie`) omit it entirely; Codex emits a pure disabled table entry.

To remove a server entirely, delete its key from `mcp` and run `agentplan generate`. Agentplan will remove it from all managed artifacts only if the artifact hash still matches the lock.

### Disable a harness's MCP entries

Set the harness's root `targets.<agentId>` explicitly to `"disabled"` (here `opencode`):

```jsonc
{
  "targets": {
    "opencode": "disabled",
  },
}
```

Disabling a harness follows the uniform disable lifecycle every surface honors: agentplan removes the managed entries it previously wrote into the harness's user-owned file (for opencode, its `mcp` entries in `opencode.json`) and drops the claim, re-proving ownership at each removal so an entry you edited by hand declines removal and is preserved. The file itself is never deleted and its other keys are never touched. When the harness never materialized any entries, nothing is written and nothing is removed. Either way the server registry still resolves for `list` and `doctor`, and re-enabling re-materializes the owned entries.

### Recover a drifted entry

`agentplan doctor` warns when a managed server entry has been edited outside of Agentplan (drift is per entry, never per file):

```
Warning: managed MCP entry opencode.json :: docs was edited and is now preserved as yours   (owned-entry-drifted)
```

The edited entry is yours now: generate declines to overwrite it while sibling managed entries keep updating, and nothing else in the file is touched. To hand ownership back, either restore the entry's lock-owned value or delete the entry from the file, then run `agentplan generate` — a missing or matching entry is (re)written and re-claimed in the lock. The containing file itself is always yours; Agentplan never deletes or wholly rewrites it.

### Distribute a curated native-file set via a base config

A shared base config can distribute a small set of native files. Downstream projects inherit the files and materialize them on `generate`. This example includes a Claude output style, a `statusline.sh`, and a Cursor sandbox config.

```jsonc
// ./agentplan.default.json (the shared base)
{
  "sources": {
    "files": [
      {
        "from": "base/.claude/output-styles/base.md",
        "to": ".claude/output-styles/base.md",
      },
      { "from": "base/.claude/statusline.sh", "to": ".claude/statusline.sh" },
      { "from": "base/.cursor/sandbox.json", "to": ".cursor/sandbox.json" },
    ],
  },
}
```

```jsonc
// a downstream repo's agentplan.jsonc
{
  "extends": "./agentplan.default.json",
  // Inherits all three native files. Repoint or drop individually as needed:
  "sources": {
    "files": [
      { "to": ".cursor/sandbox.json", "drop": true }, // this repo opts out of the sandbox config
    ],
  },
}
```

`chmod +x` the source `statusline.sh` once so it lands executable. Run `agentplan generate` in the downstream repo and the two remaining files materialize under `.claude/` and update whenever the base's sources change.

The set stays narrow. `.codex/config.toml` and `opencode.json` contain MCP entries, so `sources.files` cannot target them. `.vscode/settings.json` has no owning agent and is not a harness target. `.claude/agents/Explore.md` is a cross-read agent directory and is excluded in v1.

### Distribute settings across harnesses from one base config

A shared base config owns a few settings keys in each harness's own config file, sourced from per-harness fragments. Every repo that extends it inherits the keys and re-splices them on `generate`; the user's own keys in those files are left intact. This is the justifying consumer for `sources.settings`.

```jsonc
// ./agentplan.default.json (the shared base)
{
  "sources": {
    "settings": [
      {
        "from": "base/.claude/settings.keys.json",
        "to": ".claude/settings.json",
        "keys": ["outputStyle"],
      },
      {
        "from": "base/.codex/config.keys.toml",
        "to": ".codex/config.toml",
        "keys": ["model", "approval_policy"],
      },
      {
        "from": "base/opencode.keys.json",
        "to": "opencode.json",
        "keys": ["theme"],
      },
    ],
  },
}
```

The three fragments hold just the owned keys:

```jsonc
// base/.claude/settings.keys.json
{ "outputStyle": "base" }
```

```toml
# base/.codex/config.keys.toml
model = "gpt-5.6"
approval_policy = "on-request"
```

```jsonc
// base/opencode.keys.json
{ "theme": "base-dark" }
```

A downstream repo just extends the base:

```jsonc
// a downstream repo's agentplan.jsonc
{
  "extends": "./agentplan.default.json",
  // Inherits all four keys. Override or drop individually as needed:
  "sources": {
    "settings": [
      { "to": ".codex/config.toml", "drop": ["approval_policy"] }, // this repo keeps its own approval policy
    ],
  },
}
```

Run `agentplan generate` in the downstream repo. Assuming the three harnesses are enabled (detected, or set in `targets`), the owned keys are spliced into each file, next to whatever you already have there. A pre-existing `.claude/settings.json` keeps its keys and gains `outputStyle`:

```json
{
  "permissions": { "allow": ["Bash(git status)"] },
  "outputStyle": "base"
}
```

`.codex/config.toml` gains `model` only (the downstream repo dropped `approval_policy`), beside your own tables:

```toml
model = "gpt-5.6"

# your own keys and tables are untouched
[history]
persistence = "save-all"
```

`opencode.json` gains `theme` the same way. Edit an owned key by hand and agentplan relinquishes just that key on the next run (a `doctor` warning names it), leaving your edit in place while the sibling owned keys keep updating.

### Preview without writing

```
agentplan generate --dry-run --json
```

Reports planned states (`created`, `updated`, `unchanged`, etc.) without writing any files or updating the lock. Use this in CI pre-checks or before major config changes.

## Decisions and failure model

These are deliberate, reviewed decisions. Do not re-litigate them without new evidence.

### Materialize by default

Agentplan writes the per-target file rather than only previewing it. Lock ownership plus drift preservation make a wrong write non-destructive: files are preserved and warnings emitted, never silently clobbered. `agentplan generate --dry-run` provides a describe-only path. A blanket describe-only default would regress the core value for a narrow risk the ownership model already mitigates.

### One unified gate, detection-gated MCP defaults

A single root `targets` map keyed by `AgentId` gates every surface an agent owns. Detection (checking each Agent's `globalConfigPaths` under the user's home directory) defaults the gate on for an omitted agent. The bridges have no intrinsic precondition. The MCP artifact ANDs one: servers must be declared, because writing an MCP file is a behavioral commitment that causes a tool to launch server processes. A target therefore defaults to enabled only when servers are declared and the tool is detected installed. Base-declared servers count, because extending the shared base config is itself the opt-in. Stay in control through your own config: disable an agent with a root `targets` entry, disable a single server with a per-server `{ "enabled": false }` override, or declare your own servers. Explicit `targets.<agentId>` overrides the default in either direction. An agent set to `"enabled"` with no servers still gets its bridges but no empty `.mcp.json`.

### Junie stays a writer

The known Junie CLI-vs-IDE on-disk format split is resolved upstream. Agentplan writes the documented IDE-readable shape, and lock ownership protects any user-maintained file. Revisit only if a user reports the Junie CLI rejecting the generated file.

### OAuth on the `mcpServers` family

Cursor and Junie remote servers that require OAuth are written as plain `url`/`headers`; both tools authorize interactively at runtime. There is no OAuth config field to map, and they are not rejected. Claude Code remote servers are written as `type: "http"` `url`/`headers` and authorize at runtime the same way, so the `oauth` object is dropped there too.

### Output validators are an intentional cross-check

Each output family re-validates generated content even though the input validator already guarantees the canonical shape. This catches mapper drift between the two hand-rolled schemas. The mapper throws on impossible states for the same reason.

### The lock is a ledger, not a report

A lock entry exists only for artifacts the last run owned (written, updated, or confirmed unchanged) and carries exactly the fields read back as ownership proof: `targetId`, `artifactPath`, `contentHash`. Skipped, preserved, and removed targets get no entry; their state is recomputed live by generate, list, and doctor. Earlier versions persisted per-target status snapshots and a servers section, which went stale the moment config changed and caused real bugs when mistaken for authority.

### Write phase is best-effort, not transactional

`generate` writes config, `AGENTS.md`, MCP artifacts, then the lock. A per-target build error surfaces as a clean `UserFacingError` before any write. An environmental failure mid-write (for example, disk full) can leave partially written artifacts with a stale lock. Recovery: delete the partially written MCP files and re-run `agentplan generate`. Full temp-file-plus-rename atomicity is intentionally not implemented; it is over-engineering for a local single-developer config generator.

## Testing approach

Tests are organized around two postures. Behavior tests cover user-observable outcomes that cross config resolution, generation, artifact ownership, lock state, CLI output, `list`, or `doctor`. Each scenario is expressed as a "given / when / then" case against a real temporary workspace with real files. Contract tests cover narrow public contracts that should stay stable across refactors: canonical config validation (`mcp/validator.test.ts`), opencode output validation (`agents/opencode.test.ts`), common `mcpServers` output validation (`agents/mcp-servers.test.ts`), Codex TOML output validation (`agents/output-families.test.ts`), stable target planning states (`mcp/targets.test.ts`), and materializer race guards (`mcp/materialize.test.ts`).

Key test areas:

- Lifecycle tests, in `generate.test.ts` and `generate-cli.test.ts`, cover fresh create, dry-run, repeat no-op, user-owned preservation, lock-owned update, drift preservation, stale cleanup, and recovery. These run the full generate pipeline in a temp workspace.
- Per-family parametrized tests: Cursor and Junie share the `mcpServers` output family. Their lifecycle tests are parametrized over the two targets to keep them in sync rather than duplicated.
- Materialize-layer tests (`mcp/materialize.test.ts`) run a last-moment hash check that refuses to overwrite or delete an artifact that changed after planning but before the write.
- The agent registry invariant sweep (`agent-registry-invariants.test.ts`) is a single test suite that iterates over every Agent in the AGENTS registry and asserts schema fields, validation behavior, and plan metadata are consistent. This automatically covers new targets (including Junie) without per-target boilerplate.
- Secret sentinels: behavior and contract tests assert that `env`, `headers`, OAuth values, and generated artifact contents do not appear in lock metadata, `list` output, or `doctor` output. Tests use recognizable sentinel strings (for example `sk-secret-value`) so accidental leakage causes an obvious assertion failure.
- Test server factories: each test file that needs a workspace uses a shared factory that constructs a minimal `agentplan.jsonc` plus lock in a temp directory. This keeps fixture creation consistent and avoids partial-workspace bugs in tests.

To add coverage for a new scenario: check the behavior matrix in [Agentplan MCP Test Matrix](../agentplan-mcp-test-matrix.md) for the relevant coverage bead, then add a behavior test in `generate-cli.test.ts` (for end-to-end CLI behavior) or a contract test in the appropriate file for narrow adapter rules.

## Troubleshooting

| Symptom                                                                                      | Cause and fix                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `doctor` warns `managed MCP entry <file> :: <name> is missing from the file`                 | The entry was removed out from under the lock. Run `agentplan generate` to restore it.                                                                                                                                                                                                             |
| `doctor` warns `managed MCP entry <file> :: <name> was edited and is now preserved as yours` | You edited a managed entry's value, so it is yours now and updates stop flowing to it. To hand ownership back, restore the lock-owned value or delete the entry, then run `agentplan generate`; to keep your edit, leave it (Agentplan keeps preserving it).                                       |
| My edits to a managed server entry are ignored / it is "preserved"                           | The entry drifted, so Agentplan preserves it as yours. Edit `agentplan.jsonc` instead, then regenerate. See [lifecycle.md](lifecycle.md#owned-entry-per-entry-ownership).                                                                                                                          |
| A declared server does not appear in a tool's file                                           | Either the target is not enabled (not detected installed and not explicitly enabled), or the server is disabled and that surface's mapper omits disabled servers. See [output-families.md](output-families.md).                                                                                    |
| A tool's MCP entries are not written even though the tool is detected/installed              | Detection defaults require servers in the merged config. Base-declared servers count, so extending the shared base config is enough on its own. If neither the base nor your `agentplan.jsonc` declares a server, declare one, or enable the agent explicitly with `targets.<agentId>: "enabled"`. |
| An MCP config file survives `clean` / removing all servers                                   | By design: the file is yours. Removal splices managed entries out and never deletes the containing file or prunes its directories.                                                                                                                                                                 |
| `list` returns exit code 1                                                                   | No lock file. Run `agentplan generate` first.                                                                                                                                                                                                                                                      |
| A tool's file still references an old server after I removed it                              | The entry's value drifted before the removal, so the splice declined and the entry is preserved as yours. Delete the entry by hand, then run `agentplan generate`.                                                                                                                                 |

## See also

- [README](README.md): overview and quick start
- [Harnesses](harnesses.md): harness bridge mechanics
- [Lifecycle](lifecycle.md): artifact ownership and the generate/doctor lifecycle
- [Output Families](output-families.md): `mcpServers` JSON and `codexToml` adapters
- [Agentplan MCP Contract](../agentplan-mcp-contract.md): authoritative contract decisions
- [Agentplan MCP Test Matrix](../agentplan-mcp-test-matrix.md): full coverage matrix
- [MCP Harness Support](../mcp-harness-support.md): per-harness file paths and schema evidence
