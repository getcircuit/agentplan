---
description: CLI reference, config reference, worked recipes, decisions, and testing approach for Agentplan MCP + harness support.
---

# Agentplan usage

Agentplan resolves instruction sources and MCP server config into a generated `AGENTS.md`, harness bridge files, and per-harness MCP artifacts. This document covers the CLI, the `agentplan.jsonc` `mcp` config block, worked recipes, the decisions behind the design, and the testing approach.

## CLI reference

The binary is `agentplan`. Without `--config`, it walks upward from the current directory to find the nearest `agentplan.jsonc` (then `agentplan.json`), stopping at your home directory. Pass `--config <path>` to override.

### generate

Resolves sources, writes `AGENTS.md`, the lock (`agentplan.lock.json`), the schema (`agentplan.schema.json`), harness bridge files, and all managed MCP artifacts.

```
agentplan generate [--config <path>] [--dry-run] [--json | --text]
```

Without `--dry-run`, all files are written. With `--dry-run`, the plan is computed and reported but nothing is written.

Example (text output, the default; pass `--json` for machine-readable output):

```
Generate complete.
Config: /workspace/.acme-workspace/agentplan.jsonc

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
  "configPath": "/workspace/.acme-workspace/agentplan.jsonc",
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

Exit codes: `0` on success (including dry runs and no-ops), `1` on error.

### clean

Removes everything `generate` produced, using `agentplan.lock.json` as the manifest. It is the inverse of `generate`: every artifact the lock owns (instruction copies, harness bridge symlinks, skill runtime symlinks, and custom-agent files) is removed and every managed MCP entry is spliced out of its user-owned config file (the file itself is never deleted), then `AGENTS.md`, then the schema and the lock.

```
agentplan clean [--config <path>] [--dry-run] [--json | --text]
```

Removal re-proves ownership at the moment of each unlink, exactly as `generate` does: a file whose content no longer hashes to the lock proof (you edited it), a symlink retargeted by hand, or an `AGENTS.md` that no longer matches the deterministic re-assembly is preserved, never deleted. `agentplan.jsonc` (your source config) is never touched.

Ordering is safety-critical: artifacts are removed first, and the schema and lock are deleted last, only when nothing was preserved. If any artifact (or `AGENTS.md`) was preserved, the lock and schema are retained so a later run still owns the survivors. Clean never orphans a file the lock owns.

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

Exit codes: `0` on a full clean (or nothing to clean), `1` when any path was preserved, so a script can tell a complete uninstall from one that left your edits behind.

### list

Reads the lock file and reports resolved sources, harness status, declared MCP servers with their materialized harnesses, and the managed MCP entries the lock owns. Requires a prior `generate` run.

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
  .acme-workspace/AGENTS.base.md  base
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

Checks that `AGENTS.md`, the lock, the schema, harness bridges, and every managed MCP entry match the current config and sources. Uses the same materialization plan as `list`, plus a per-entry disk check: each managed server entry the lock owns is extracted from its user-owned config file and its canonical hash compared to the recorded proof.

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
  "extends": ".acme-workspace/agentplan.base.json",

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

### Target table

All five targets share one default rule: a target is enabled when servers are declared in the merged config and the target's tool is detected installed (its `globalConfigPaths` exist under the home directory). Servers declared in the shared base config count, since extending the base config is itself the opt-in, so your own `agentplan.jsonc` needs no `mcp` key. An explicit root `targets.<agentId>` entry overrides the default in either direction.

| Target id    | Artifact              | Notes                                                                                               |
| ------------ | --------------------- | --------------------------------------------------------------------------------------------------- |
| `opencode`   | `opencode.json`       | Detected via `~/.config/opencode`                                                                   |
| `claudeCode` | `.mcp.json`           | Local stdio and remote http servers; remote entries are written as `{ "type": "http", "url": ... }` |
| `cursor`     | `.cursor/mcp.json`    | Detected via `~/.cursor`                                                                            |
| `junie`      | `.junie/mcp/mcp.json` | Detected via `~/.junie`                                                                             |
| `codex`      | `.codex/config.toml`  | Detected via `~/.codex`                                                                             |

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

## Worked recipes

Harness bridges (instruction file copies and skill symlinks, such as `CLAUDE.md` and `.claude/skills`) activate automatically when the corresponding tool is detected installed on the system. Detection checks each Agent's declared `globalConfigPaths` under the user's home directory. A root `targets.<agentId>: "enabled"/"disabled"` preference overrides detection for any agent. A bridge has no intrinsic precondition, so the gate alone decides it.

The MCP artifact reads the same `targets` gate and ANDs one intrinsic precondition: a target defaults to enabled when servers are declared and the tool is detected installed. Base-declared servers count, because extending the shared base config is itself the opt-in. To stay in control, disable an agent with `targets.<agentId>: "disabled"`, disable a single server with a per-server `{ "enabled": false }` override, or declare your own servers. Explicit `targets.<agentId>` always wins. Because the gate composes each surface's precondition, an agent set to `"enabled"` with no servers still gets its bridges but no empty `.mcp.json`.

### Enable one local server (detection picks the targets)

Add a server to `mcp`. Every detected tool's target is implicitly enabled. The examples below assume opencode is the installed tool.

```jsonc
{
  "extends": ".acme-workspace/agentplan.base.json",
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
Config: /workspace/.acme-workspace/agentplan.jsonc

Managed MCP entries:
  written  opencode.json :: local-docs
```

### Enable the Claude Code project `.mcp.json`

Set root `targets.claudeCode` to `"enabled"`. Both local stdio and remote http servers are materialized; remote entries are written as `{ "type": "http", "url": ..., "headers"? }` (transport verified against [Claude Code MCP docs](https://code.claude.com/docs/en/mcp), checked 2026-06-10). The `type` field is emitted for Claude Code and Gemini; Cursor and Junie keep their url-only remote shape.

```jsonc
{
  "extends": ".acme-workspace/agentplan.base.json",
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
  "extends": ".acme-workspace/agentplan.base.json",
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
        "X-Acme-Workspace": "${WORKSPACE_ID}",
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
        "X-Acme-Workspace": "${WORKSPACE_ID}"
      }
    }
  }
}
```

### Enable the Junie project `.junie/mcp/mcp.json`

Set root `targets.junie` to `"enabled"`. The generated file uses the same `mcpServers` root as Cursor; Junie authorizes remote OAuth servers interactively at runtime via `/mcp` Authorize.

```jsonc
{
  "extends": ".acme-workspace/agentplan.base.json",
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
  "extends": ".acme-workspace/agentplan.base.json",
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

### Disable opencode materialization

Set root `targets.opencode` explicitly to `"disabled"`:

```jsonc
{
  "targets": {
    "opencode": "disabled",
  },
}
```

Agentplan will not write `opencode.json`. The server registry still resolves for `list` and `doctor`.

### Recover a drifted entry

`agentplan doctor` warns when a managed server entry has been edited outside of Agentplan (drift is per entry, never per file):

```
Warning: managed MCP entry opencode.json :: docs was edited and is now preserved as yours   (owned-entry-drifted)
```

The edited entry is yours now: generate declines to overwrite it while sibling managed entries keep updating, and nothing else in the file is touched. To hand ownership back, either restore the entry's lock-owned value or delete the entry from the file, then run `agentplan generate` — a missing or matching entry is (re)written and re-claimed in the lock. The containing file itself is always yours; Agentplan never deletes or wholly rewrites it.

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
