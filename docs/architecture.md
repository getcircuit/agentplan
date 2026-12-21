---
description: 'How agentplan plans and writes generated files, proves ownership through its lock, merges into user-owned config, cleans up, and fails safely.'
---

# agentplan architecture

This document explains how `agentplan generate` turns `agentplan.jsonc` into files, and the ownership rules every surface follows. Read it before changing a planner, the lock, `clean`, or a harness adapter. Config keys are in [usage.md](usage.md); harness facts are in [harnesses.md](harnesses.md).

One rule underlies the rest: agentplan changes a path only when its lock proves that agentplan wrote what is there now. Anything it cannot prove belongs to the user and is left alone, usually with a warning.

## Contents

- [Module layout](#module-layout)
- [Generate pipeline](#generate-pipeline)
- [Ownership](#ownership)
- [Owned entries](#owned-entries)
- [Harness files](#harness-files)
- [Array merge](#array-merge)
- [Adapters](#adapters)
- [Clean](#clean)
- [Failure model](#failure-model)
- [Testing](#testing)

## Module layout

```text
cli.ts                  CLI entry: parses argv, prints reports, sets exit codes
src/
  cli/                  command registry, argument parsing, report formatting
  agents/               one adapter per harness, plus contract.ts and index.ts
  artifacts/            surface-neutral engine: ledger, executor, entry strategies
  mcp/                  MCP validation, merge, per-entry planning
  settings/             sources.settings planning and array merge
  skills/               skill discovery, preferences, the .agents/skills runtime
  custom-agents/        custom-agent parsing, trait translation, rendering
  install/, update/     self-install, update and uninstall
  vendor/               committed bundles of jsonc-parser, smol-toml, valibot
  generate.ts           loads config and builds the plan
  surface-inputs.ts     reads the config and its bases once for every surface
  generate-workspace.ts assembles every surface and applies it
  apply.ts              the write transaction and the lock write
  clean.ts, doctor.ts, list.ts
  ui.ts                 loopback dashboard server
ui/                     Svelte dashboard source, built into dist/ui
```

Dependencies point one way: `cli.ts` calls the engine, the engine calls the planners, and the planners call `artifacts/` and `validation.ts`. `gate.ts` and `mcp/validator.ts` import only types and `validation.ts`, so every planner can share them without a cycle.

The CLI and the dashboard are two frontends over one engine. Engine functions return plain data, and `cli.ts` never writes generated files itself. `src/ui.ts` serves `dist/ui` on loopback behind a per-launch token.

Config edits from the dashboard are a separate two-step mutation: `config-edit.ts` writes `agentplan.jsonc`, then regenerates. The config write is never rolled back. If regeneration fails, the result carries `runtimeStale`, and the next `generate` reconciles the files.

## Generate pipeline

```mermaid
flowchart LR
  C[agentplan.jsonc + extends] --> M[merge] --> V[validate] --> P[plan per surface]
  L[(lock: prior claims)] --> P
  P --> W[write files, links, packages, entries] --> NL[(new lock, written last)]
```

1. Load `agentplan.jsonc` and every config it `extends`.
2. Merge layers. Base sources come first; `harnesses` and `mcp` merge per key, with user values winning. A user entry of `{ "enabled": true }` re-enables an inherited server.
3. Validate into the canonical model. Errors name the path, for example `mcp["my-server"].command`.
4. Read the prior lock. A lock with another `schemaVersion` grants no ownership, except that `generate` takes over the records of a 1.x lock.
5. Plan each surface: instructions, skills, MCP, settings, custom agents and harness files. Planning reads the disk and writes nothing. `--dry-run`, `list` and `doctor` stop here.
6. Apply. `apply.ts` checks that no two surfaces claim one path, then writes in fixed order: MCP and settings entries (one write per file), instructions and bridge links, custom agents, harness files, the skills runtime, the lock, and `agentplan.schema.json`.

The lock is written after every file it describes. A crash can leave a new file without a claim, but never a claim for a file that was not written.

## Ownership

`agentplan.lock.json` (`schemaVersion` 2) holds one `artifacts[]` ledger for every surface and no harness state: detection and the gate are recomputed on every read. Every command reads the lock through one reader (`readLock` in `src/lock.ts`), and only a lock with this `schemaVersion` carries ownership. A lock from an older version grants nothing to doctor, list and clean: they ignore its records, and clean removes nothing. Generate takes over a 1.x lock (see below) and rebuilds ownership from scratch for any other older lock. A lock that is unreadable or from a newer version stops every command that would rewrite it (see below). Each record names a path, a kind, and the proof that agentplan wrote it. The kinds are defined in `src/artifacts/ledger.ts`:

| Kind                  | Proof                                 | Used by                                                           | Drift means                             |
| --------------------- | ------------------------------------- | ----------------------------------------------------------------- | --------------------------------------- |
| `file`                | `contentHash` of the bytes            | `AGENTS.md`, instruction bridges, custom agents                   | the bytes changed                       |
| `symlink`             | `linkTarget`                          | skill links in harness directories                                | the link points elsewhere               |
| `package`             | `packageSha256` of the package tree   | copied skills in `.agents/skills`                                 | a file in the package changed           |
| `owned-entries`       | a canonical hash per entry name       | MCP servers (`mcp-entries:`), settings keys (`settings-entries:`) | that entry's value changed              |
| `harness-file`        | `contentHash` plus the executable bit | `sources.harnessFiles` (`harness-file:<to>`)                      | the bytes or the executable bit changed |
| `owned-array-entries` | element hashes per array path         | arrays in settings keys (`settings-array:`)                       | an owned element is gone or edited      |

For a whole path, the decision looks like this:

```mermaid
flowchart TD
  S{Lock claim for this path?} -- yes --> H{Disk matches the proof?}
  H -- yes --> U[update or remove]
  H -- no --> K[keep the file and the old claim, warn]
  S -- no --> E{Path empty?}
  E -- yes --> Wr[write and claim]
  E -- no --> A{Bytes match output, or generated header with no lock?}
  A -- yes --> Ad[adopt]
  A -- no --> Us[user's file: leave alone]
```

Three kinds of output are adopted without a claim. Instruction files are adopted when their bytes equal the output, or when they start with the generated header and there is no lock file at all. Once a lock exists, only its records prove ownership, so a header-marked file it does not record stays the user's. Skills bridge links are adopted when they point at the desired target. Skill packages are adopted when their `.agentplan-owned` marker matches the package. An unprovable bridge is left alone with a warning: `bridge-unowned` for a hand-written `CLAUDE.md`, and `bridge-preserve-drifted` for one that starts with the generated header. An unprovable `AGENTS.md` is reported. Custom-agent files, harness files and owned entries never adopt an unclaimed value, even an identical one, because agentplan cannot tell its own pre-lock write from the user's file. A crash before the lock write can therefore orphan a new custom-agent file, harness file or entry.

The executor re-checks each proof just before it writes or deletes (`canModifyArtifact`), so an edit made after planning survives. The new lock is built from outcomes: an applied or unchanged write records the new proof, and a declined one keeps the old claim. The lock stores proofs only; `list` and `doctor` recompute status every time.

A record without its proof field, or of an unknown kind, is dropped on read, so its path counts as the user's. `parseLockDocument` in `src/lock.ts` classifies the lock for every command, and only a lock with this version's `schemaVersion` grants ownership. An older lock grants none: `generate` warns with `lock-schema-version` and rebuilds ownership from scratch, while `agentplan skills generate`, which updates only skill records, stops and asks for a full `generate`.

A 1.x lock is the one exception, and only for `generate`. `takeOverLock1x` in `src/upgrade-from-1x/lock-1x.ts` translates each 1.x record to its 2.0 id and kind (`claudeCode` becomes `claude-code`, `native-file` becomes `harness-file`), drops records with no 2.0 equivalent, and replaces each proof with what is on disk now. `generate` plans every surface against those records, so its first run overwrites everything the 1.x lock recorded, edits included, and deletes recorded files it no longer generates. Two proofs it cannot take over: a skill package proves itself by its on-disk marker, so an edited package stays preserved, and an array element proves itself by its own hash, so an element the user edited stays theirs. No other command reads a 1.x lock's records, so nothing but an explicit `generate` overwrites an edit on the strength of one. A lock a newer agentplan wrote is never rewritten as an older version: `generate`, `skills generate` and `clean` stop and ask for an upgrade, and `doctor` reports an error. An unreadable lock stops the same commands, because writing a fresh lock would silently drop every record it held; restore it from version control, or delete it so `generate` rebuilds ownership from scratch.

## Owned entries

MCP config files and harness settings files belong to the user. Harness tools write them too (`claude mcp add`, `gemini mcp add`, VS Code's "MCP: Add Server"), and `.vscode/mcp.json` holds the user's `inputs`. So agentplan owns only the MCP server entries and settings keys it wrote. Owning the whole file, or the whole `mcpServers` map, was rejected because it collides with those writers.

```mermaid
flowchart TD
  D{Entry still declared and harness enabled?} -- yes --> X{Entry hash matches lock?}
  X -- yes or new --> Up[upsert]
  X -- edited --> Pr[keep this entry]
  D -- no --> R{Hash matches?}
  R -- yes --> Sp[remove entry; file stays]
  R -- no --> Pr
  Up & Sp --> I{Rest of file unchanged?}
  I -- no --> Dec[skip whole file]
```

- The proof hashes each entry's value with keys sorted at every depth (`artifacts/canonical-value.ts`), so a tool that reformats the file does not break ownership.
- An existing entry with no record is the user's, even when it equals the desired value.
- All entries for one file land in one write. An edit inside one entry declines only that entry.
- Before writing, the parsed output minus the managed entries must equal the parsed input minus the same entries (`postEditInvariantHolds`). A failure, or an input that does not parse, skips the whole file, so a splicer bug cannot corrupt user config.
- An absent file is created with only the managed section. OpenCode files also get `$schema` at creation, which is never managed afterward.
- The container key goes only when nothing else is inside it. agentplan never deletes these files or prunes their directories, and `clean` refuses a whole-file delete of any path in `owned-entry-paths.ts`, whatever the lock says.
- A disabled harness has its entries removed through the same proof.
- A file can hold both an MCP block and settings keys (`opencode.json`, `.gemini/settings.json`, `.codex/config.toml`). The adapter reserves the MCP container key from `sources.settings`, and the two records use different id prefixes.

The secret-bearing fields `env` and `headers` reach the generated file only. They never appear in:

- the lock, which stores entry names and hashes
- `list` or `doctor` output
- validation errors or any other command output

`doctor` also errors on secret-looking literals in managed entries of git-tracked files.

Known limits: comments inside a managed entry are lost on its next update, settings own top-level keys only, and an adapter's MCP container is one fixed key path, such as `mcpServers` or OpenCode's `mcp.servers`.

## Harness files

`sources.harnessFiles` copies harness files verbatim, one `harness-file:<to>` record per copied file. The harness directories are shared, so agentplan creates them but never claims or prunes them.

- A destination must sit under a root an adapter declares in `harnessFiles`. Widening this to paths like `.devcontainer` or `.vscode/settings.json` was rejected: those run commands or reconfigure tools, and other writers share them.
- `.claude/agents` and `.codex/agents` are rejected because several harnesses read them and agentplan cannot check an opaque file for every reader.
- Layers fold by the exact declared `to` before expansion. Two declarations that expand to one file are an error, never an override, so dropping one file from an inherited directory means dropping the mapping and declaring the subset.
- The executable bit comes from the source mode (`mode & 0o111`). It is set on the temp file before the rename, and reconciled even when the bytes are unchanged.
- Sources must be UTF-8 text, the walker refuses symlinked directories, and globs support `*` and `**` only.

Known limits: content is copied without rendering variables, and a clone with `core.fileMode=false` shows permanent mode drift.

## Array merge

A settings key can hold arrays the user extends, such as Claude's `permissions.allow`. Owning the whole value would erase the user's elements, and rejecting arrays would block shared policy. So agentplan owns individual elements, identified by the hash of their value, in an `owned-array-entries` record per array path (`settings/array-merge.ts`).

- An element agentplan never recorded is the user's and stays in place.
- A new desired element is appended after the user's, in fragment order.
- An owned element no longer desired is removed.
- Three cases are declined with `settings-array-merge-declined`: the user wrote an identical element (`user-squatter-collision`), the user removed an owned element (`owned-element-removed`, not re-added), or an owned hash appears twice (`owned-duplicate-ambiguous`).
- Edits touch exact paths only, and a container such as `permissions` is never deleted, even when empty.

Known limits, each declining the write: TOML arrays of tables, TOML arrays of inline tables, and an array that spans lines with a nested array or inline table on a line of its own. A comment inside a TOML array is lost when the array is rewritten, and an owned array that spanned lines is rewritten on one line. agentplan never writes a TOML datetime it would own (`settings-array-merge-datetime-unsupported`). Placement is append-only.

## Adapters

No harness fact lives outside its adapter in `src/agents/`: paths, formats, container keys, mappers, env-reference syntax, reserved keys, agent directories and trait bindings. `HARNESS_BRIDGES`, `OWNED_ENTRY_MCP_TARGETS` and `SETTINGS_TARGETS` are projections of the adapters, sorted by surface id. A harness that uses existing surface kinds touches only its adapter and the registry list; [harnesses.md](harnesses.md) has the contract.

MCP and settings are separate surface kinds over one engine. MCP maps canonical server objects and checks secrets; settings copies keys from a fragment. One merged kind was rejected because it would turn those differences into optional fields the type checker cannot validate.

One gate covers every surface of a harness (`gate.ts`): an explicit `harnesses.<id>` wins, otherwise detection decides. MCP also needs at least one declared server.

## Clean

`agentplan clean` undoes what the lock owns, without reading the config. It gives up the lock's claims before it removes the content they cover:

```mermaid
sequenceDiagram
  participant Clean
  participant Lock
  participant Disk
  Clean->>Disk: predict each record (read-only)
  alt bad or overlapping record
    Clean-->>Clean: stop, change nothing
  else
    Clean->>Lock: write surviving claims (or delete lock)
    Clean->>Disk: remove content, re-checking each proof
  end
```

A removed or missing item drops its claim; a drifted item keeps it. Clean stops unchanged when the lock is unreadable or from another version, a record cannot be parsed, two records claim the same thing, or a path goes through a symlinked parent. A crash after the lock write leaves agentplan files without a claim, never a claim a later clean could use on a file the user re-created. `--dry-run` reports the prediction.

Owned-entry files lose only their managed entries. `AGENTS.md` goes only when the lock records it and its bytes still match the recorded hash.

## Failure model

- Config errors stop the run before any write, as a `UserFacingError` listing each path.
- A path collision between surfaces aborts before any write.
- Mappers throw on impossible states, so a mapper that drifts from the validator fails loudly.
- Each write goes through a sibling temp file and `renameSync` (`writeAtomic`): readers see the old bytes or the new ones. This is not a power-loss guarantee.
- A disk or permission error can stop a run partway. Because the lock is written last, rerun `agentplan generate`: instruction files, skills bridge links and marker-owned skill packages that match are adopted again, but an unclaimed custom-agent file, harness file or MCP or settings entry counts as the user's and is kept with a warning. Delete it by hand to let agentplan write it again.
- A regular file or a dangling symlink where an output's folder belongs, at any depth, is the user's: each output under it is preserved, and the run continues.
- A preserved file is a warning. When an error remains, or agentplan cannot update an instruction file or skill it owns, `generate` prints "Generate incomplete." and exits 1.

## Testing

Behavior tests run real temporary workspaces and check what a user sees: files, lock state, CLI output, `list` and `doctor`. They live in `src/generate-cli.integration.test.ts` and `test/*.integration.test.ts`, with fixtures in `test/utils/`. Contract tests sit beside their module, such as `mcp/validator.test.ts` and each adapter's tests. These suites guard the rules above:

- `agent-registry-invariants.test.ts` iterates every adapter and plants sentinel secrets that must never reach the lock, `list` or `doctor`.
- `lock-invariant.test.ts` is a seeded property test of the never-overwrite rule.
- `test/owned-entry-invariant-violation.integration.test.ts` injects a broken splicer and expects the file untouched.
- `artifacts/materialize.test.ts` checks that a file edited between planning and writing survives.

Add an end-to-end case for new user-visible behavior, and a contract test beside the module for an output rule.
