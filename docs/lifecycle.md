---
description: End-to-end MCP pipeline, the ownership state machine, and per-phase behaviour with example output lines.
---

# Agentplan MCP Lifecycle

How a raw `mcp` config block becomes a managed on-disk artifact, gets updated or preserved, and is cleaned up when a target is removed.

## Contents

- [Pipeline overview](#pipeline-overview)
- [Ownership and the state machine](#ownership-and-the-state-machine)
  - [Lock ownership and content hashes](#lock-ownership-and-content-hashes)
  - [Status x reason table](#status-x-reason-table)
  - [Projection into generate, list, and verify states](#projection-into-generate-list-and-verify-states)
- [Per-phase walkthrough](#per-phase-walkthrough)
  - [1. created](#1-created)
  - [2. unchanged](#2-unchanged)
  - [3. updated](#3-updated)
  - [4. preserved-drifted](#4-preserved-drifted)
  - [5. removed](#5-removed)
  - [User-owned file preserved](#user-owned-file-preserved)
  - [Materializer race guard](#materializer-race-guard)
  - [Empty-directory pruning](#empty-directory-pruning)
  - [Relocated-artifact (orphan) cleanup](#relocated-artifact-orphan-cleanup)
- [Disabled-server handling](#disabled-server-handling)
- [Failure model](#failure-model)
- [Lock compatibility across agentplan versions](#lock-compatibility-across-agentplan-versions)
- [See also](#see-also)

## Pipeline overview

Each `agentplan generate` run passes through these steps in order. Module names are the source files that implement each step.

1. **Load raw config** (`generate.ts` `generate`). Read `agentplan.jsonc` (user config, JSONC) and load the base config from its `extends` path. Both are parsed as plain unknown values; no assumptions about shape yet.

2. **Merge** (`mcp/config.ts` `resolveMcpConfig`). Call `mergeRawMcpConfig` on the two raw values, then pass the merged result through `validateMcpConfig`. Merge rules:
   - Root `targets` is a keyed shallow map: user values override base values per `AgentId`.
   - `mcp` is a bare keyed server map: user values replace base values per server name. One special case: when the user entry is `{ "enabled": true }` with no other keys and a base entry exists, `mergeRawServers` reconstructs `{ ...baseServer, enabled: true }` so the user can re-enable an inherited server without restating its connection details.

3. **Validate** (`mcp/validator.ts` `validateMcpConfig`). Parse the merged value into the canonical model: a bare `Record<serverName, McpServer>` for `mcp` plus the separately resolved root `targets: Record<AgentId, McpTargetPreference>`. The validator:
   - rejects unknown keys and the removed v1 keys (`mcp.servers`, `mcp.targets`, `harnesses`), each with a message naming the v2 replacement
   - infers each server's local/remote discriminant from `command` vs `url` and rejects an explicit server `type`
   - checks that every `AgentId` in root `targets` is a known agent; an unrecognised id is an error, not a warning
   - validates each server as `DisabledMcpServer | LocalMcpServer | RemoteMcpServer` and produces path-aware error messages like `mcp["my-server"].command: is required for enabled local MCP servers`
   - returns a `ValidationResult` (ok or fail with error list), never throws
   - an omitted `mcp` block parses to an empty server map, so a config that declares no servers is always valid

4. **Build artifacts** (`generate.ts` `buildMcpArtifacts`). For every Agent in `AGENTS` that has an `mcp.buildArtifact`, call the target-specific builder when the target is enabled. Each builder renders the output-family content (JSON or TOML) and returns `{ content, contentHash }`. If a builder throws for an explicitly enabled target, the error is wrapped in a `UserFacingError`; a detection-defaulted target degrades to a skip with a warning instead (see the failure model).

5. **Plan** (`mcp/targets.ts` `buildMcpMaterializationPlan`). For every entry in `MCP_TARGETS` (derived from the same `AGENTS` registry), compute an `McpTargetPlan` that combines:
   - `resolveTargetPreference`: determines whether the target is `enabled` or `disabled` and whether that preference came from an `explicit` config entry, from `detected` (servers declared and tool detected installed), or from the `default` disabled fallback.
   - `resolveTargetStatus`: the full status x reason state machine (see table below).
   - `buildServerPlans`: for each server, decide `emit` or `omit-disabled` based on `server.enabled` and `target.supportsDisabledEntries`.
   - The returned `McpMaterializationPlan` also carries `orphanedArtifacts`: lock entries whose recorded `artifactPath` no longer matches the target's current registry path.

6. **Materialize** (`mcp/materialize.ts` `materializeMcpArtifacts`). Walk each `McpTargetPlan` and:
   - For `remove`: call `canModifyArtifact` (last-moment hash check) before `fs.unlinkSync`, then `pruneEmptyParentDirs`.
   - For `write` or `update`: call `canModifyArtifact` before writing; create parent directories if needed, then `fs.writeFileSync`.
   - All other statuses (`unchanged`, `preserve`, `skip`): no filesystem operation.
   - After processing targets, remove any orphaned artifacts that still pass `canModifyArtifact`.

7. **Lock** (`generate.ts` `buildMcpLock`). Write `agentplan.lock.json` with an `mcp` section that is a pure ownership ledger: one record per owned artifact (plan status `write`, `update`, or `unchanged`), carrying exactly `targetId`, `artifactPath`, and `contentHash`. Unowned targets get no entry, there is no servers section, and secret-bearing fields (`env`, `headers`, OAuth values) never appear: the ledger holds hashes and paths, nothing else. Live status comes from rerunning the plan, which `list` and `doctor` always do.

## Ownership and the state machine

### Lock ownership and content hashes

Agentplan owns an artifact when the lock records a `contentHash` that matches the current on-disk SHA-256 of that file. The proof is:

```
lock.mcp.targets[i].contentHash  ==  sha256(fs.readFileSync(artifactPath))
```

`canModifyArtifact` re-checks this at write time, not just at plan time, so an edit made after the plan is built cannot be overwritten or deleted.

When no lock entry exists for a path, Agentplan treats any existing file as user-owned and preserves it. When a lock entry exists but the hashes do not match, the file has drifted and is also preserved.

### Status x reason table

`resolveTargetStatus` and `resolveRemovedTargetStatus` in `mcp/targets.ts` implement this state machine. The input conditions are evaluated top-to-bottom per target.

| Condition                                                                                                    | `status`                                         | `reason`                   |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ | -------------------------- |
| Target was detection-defaulted and its builder rejected a declared server shape (degraded; checked first)    | `skip`                                           | `unsupported-server-shape` |
| No servers exist AND preference came from `default` (not explicit), and no prior lock entry                  | `skip`                                           | `no-mcp-servers`           |
| No servers exist AND preference came from `default`, prior lock entry exists, artifact is missing            | `skip`                                           | `locked-artifact-missing`  |
| No servers exist AND preference came from `default`, prior lock entry exists, artifact present, hash drifted | `preserve`                                       | `content-drifted`          |
| No servers exist AND preference came from `default`, prior lock entry exists, artifact present, hash matches | `remove`                                         | `no-mcp-servers`           |
| Preference is `disabled`, no prior lock entry                                                                | `skip`                                           | `target-disabled`          |
| Preference is `disabled`, prior lock entry, artifact missing                                                 | `skip`                                           | `locked-artifact-missing`  |
| Preference is `disabled`, prior lock entry, artifact present, hash drifted                                   | `preserve`                                       | `content-drifted`          |
| Preference is `disabled`, prior lock entry, artifact present, hash matches                                   | `remove`                                         | `target-disabled`          |
| Target is enabled, no servers exist (explicit `enabled` preference with empty server map)                    | `remove` or `skip` (same removal rules as above) | `no-mcp-servers`           |
| Target is enabled, has desired artifact hash, artifact is missing, prior lock entry exists                   | `write`                                          | `locked-artifact-missing`  |
| Target is enabled, has desired artifact hash, artifact is missing, no prior lock entry                       | `write`                                          | `target-enabled`           |
| Target is enabled, artifact exists, no prior lock `contentHash`                                              | `preserve`                                       | `user-owned-artifact`      |
| Target is enabled, artifact exists, prior hash exists, on-disk hash differs from prior hash                  | `preserve`                                       | `content-drifted`          |
| Target is enabled, artifact exists, on-disk hash matches prior hash, on-disk hash matches desired hash       | `unchanged`                                      | `content-matches`          |
| Target is enabled, artifact exists, on-disk hash matches prior hash, desired hash differs                    | `update`                                         | `content-outdated`         |
| Target is enabled, no desired artifact yet (build phase not yet run)                                         | `write`                                          | `target-enabled`           |

### Projection into generate, list, and verify states

`mcp/state-projection.ts` maps the planning `status` + `reason` pair into the user-facing states reported by the three commands.

**Generate state** (`projectMcpGenerateState`):

| plan `status` | plan `reason`         | generate state         |
| ------------- | --------------------- | ---------------------- |
| `write`       | any                   | `created`              |
| `update`      | any                   | `updated`              |
| `unchanged`   | any                   | `unchanged`            |
| `remove`      | any                   | `removed`              |
| `preserve`    | `user-owned-artifact` | `preserved-user-owned` |
| `preserve`    | `content-drifted`     | `preserved-drifted`    |
| `skip`        | any                   | `skipped-inactive`     |

**List state** (`projectMcpListArtifactState`):

| plan state                                             | list state             |
| ------------------------------------------------------ | ---------------------- |
| `unchanged`                                            | `managed-in-sync`      |
| `preserve` + `user-owned-artifact`                     | `user-owned-preserved` |
| `preserve` + `content-drifted`                         | `managed-drifted`      |
| `write`                                                | `missing-managed`      |
| `update` or `remove`                                   | `stale-managed`        |
| `skip` + `locked-artifact-missing` + prior hash exists | `missing-managed`      |
| any other `skip`                                       | `inactive-target`      |

**Verify messages** (`projectMcpVerifyState`):

The messages below are the literal text (with `<path>`/`<id>` standing in for the artifact path and target id). `cli.ts` prefixes each with `Error:` or `Warning:`.

| condition                                       | severity | message                                                                                                                                                |
| ----------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `write`                                         | error    | `missing managed MCP artifact <path>; rerun agentplan generate`                                                                                        |
| `update` or `remove`                            | error    | `stale managed MCP artifact <path>; rerun agentplan generate`                                                                                          |
| `preserve` + drifted                            | error    | `diverged managed MCP artifact <path>; Agentplan will not overwrite it automatically; restore the lock-owned content or remove it before regenerating` |
| `preserve` + user-owned                         | warning  | `user-owned MCP artifact preserved: <path>; Agentplan will leave it untouched`                                                                         |
| `skip` + `locked-artifact-missing` + prior hash | error    | `missing managed MCP artifact <path>; rerun agentplan generate`                                                                                        |

## Per-phase walkthrough

Example output lines below show the generate-state label that the CLI reads from `projectMcpGenerateState`.

### 1. created

Target is enabled, servers exist, artifact path does not exist on disk (or the prior lock entry is gone so Agentplan re-writes it).

Plan: `status: write`, `reason: target-enabled` (or `locked-artifact-missing` when there was a prior entry but the file was deleted).

Materializer: `canModifyArtifact` returns `true` because the file does not exist. `fs.mkdirSync` creates parent directories, then `fs.writeFileSync` writes the content. Lock records `contentHash`.

```
created opencode opencode.json
```

### 2. unchanged

On-disk hash matches both the prior lock hash and the desired hash.

Plan: `status: unchanged`, `reason: content-matches`.

Materializer: no filesystem operation.

```
unchanged claudeCode .mcp.json
```

### 3. updated

On-disk hash matches the prior lock hash (Agentplan owns it) but the desired hash differs (config changed).

Plan: `status: update`, `reason: content-outdated`.

Materializer: `canModifyArtifact` confirms current hash still matches prior lock hash, then overwrites with `fs.writeFileSync`. Lock records the new `contentHash`.

```
updated opencode opencode.json
```

### 4. preserved-drifted

On-disk hash does not match the prior lock hash: the file was edited after the last `agentplan generate`.

Plan: `status: preserve`, `reason: content-drifted`.

Materializer: no write. The plan carries no `contentHash` update so the lock is not refreshed for this target.

Warning emitted by `addMcpPlanWarnings`:

```
preserving existing opencode.json because it changed since Agentplan last wrote it; restore the lock-owned content or remove it before regenerating
```

Generate state: `preserved-drifted`. Verify state: error.

### 5. removed

Target is disabled or all servers were removed, a prior lock entry exists, artifact is present, and the hash still matches the prior lock hash.

Plan: `status: remove`, `reason: target-disabled` or `no-mcp-servers`.

Materializer: `canModifyArtifact` confirms hash match, then `fs.unlinkSync`. Empty parent directories are pruned. Lock records no `contentHash` for this target (status is not `write`, `update`, or `unchanged` so `isLockOwnedTargetStatus` returns false).

```
removed junie .junie/mcp/mcp.json
```

### User-owned file preserved

A file exists at the artifact path but the lock has no entry for it (never generated by Agentplan).

Plan: `status: preserve`, `reason: user-owned-artifact`.

Materializer: no write.

Warning:

```
preserving existing opencode.json because it is not managed by agentplan.lock.json; remove it before regenerating if Agentplan should own it
```

Generate state: `preserved-user-owned`.

### Materializer race guard

`canModifyArtifact` in `mcp/materialize.ts` is called immediately before each write or delete, not just at plan time. If the file was modified between the plan being built and the materializer running, the current on-disk hash will no longer match `previousContentHash`, and `canModifyArtifact` returns `false`. The materializer skips that target silently rather than clobbering the file.

The check is:

```typescript
function canModifyArtifact(artifactPath, previousContentHash) {
  if (!fs.existsSync(artifactPath)) return true // missing: safe to write
  if (!previousContentHash) return false // no lock claim: never touch
  if (!fs.statSync(artifactPath).isFile()) return false
  return hashText(fs.readFileSync(artifactPath, 'utf8')) === previousContentHash
}
```

### Empty-directory pruning

When a `remove` or orphan cleanup deletes a nested artifact (for example `.junie/mcp/mcp.json`), `pruneEmptyParentDirs` walks upward from the deleted file's parent directory, removing each directory that is now empty, stopping at the project root or the first non-empty directory. It never removes a directory that contains other files or escapes the `rootDir` boundary.

### Relocated-artifact (orphan) cleanup

`readPreviousMcpTargets` in `generate.ts` splits the previous lock's `mcp.targets` into `current` and `orphaned` entries. A lock entry is orphaned when its recorded `artifactPath` no longer matches `MCP_TARGETS[targetId].rootRelativePath`: the artifact moved to a new canonical path between releases.

`buildMcpMaterializationPlan` passes orphaned entries through as `plan.orphanedArtifacts`. The materializer removes each orphaned artifact when `canModifyArtifact` confirms it is still lock-owned, then prunes empty parent directories. This prevents a renamed target from leaving a stale file at the old path.

## Disabled-server handling

Whether a disabled server is included in a generated artifact depends on the output family, not the server list itself.

`buildServerPlans` in `mcp/targets.ts` sets each server plan's `status` to `emit` or `omit-disabled`:

```typescript
if (server.enabled) {
  return { serverName, enabled: true, status: 'emit', reason: 'server-enabled' }
}
if (target.supportsDisabledEntries) {
  return {
    serverName,
    enabled: false,
    status: 'emit',
    reason: 'server-disabled',
  }
}
return {
  serverName,
  enabled: false,
  status: 'omit-disabled',
  reason: 'server-disabled-not-supported',
}
```

`supportsDisabledEntries` is declared per-target in the Agent registry:

| Target       | `supportsDisabledEntries` | Effect                                                                                    |
| ------------ | ------------------------- | ----------------------------------------------------------------------------------------- |
| `opencode`   | `true`                    | Disabled servers are emitted as `{ "enabled": false }` entries with no connection details |
| `claudeCode` | `false`                   | Disabled servers are omitted from `.mcp.json`                                             |
| `codex`      | `true`                    | Disabled servers are emitted as `[mcp_servers."name"]` tables with `enabled = false` only |
| `cursor`     | `false`                   | Disabled servers are omitted from `.cursor/mcp.json`                                      |
| `junie`      | `false`                   | Disabled servers are omitted from `.junie/mcp/mcp.json`                                   |

The `emit` vs `omit-disabled` status is visible in `agentplan list` output so engineers can confirm which servers reached which targets.

## Failure model

**Per-target build errors.** If a target's `buildArtifact` throws (for example, a target whose output family cannot represent a declared server shape), the outcome depends on how the target was enabled. An explicitly enabled target re-throws as `UserFacingError` before any file is written:

```
Cannot materialize MCP for claudeCode: <reason>
```

A detection-defaulted target instead degrades to `skip` with reason `unsupported-server-shape` and a warning; the other targets still materialize and the run succeeds.

**Config validation errors.** `resolveMcpConfig` returns a `ValidationResult`. When it is not `ok`, `resolveConfig` throws a `UserFacingError` with the path-aware error details:

```
invalid MCP config in agentplan.jsonc
mcp["my-server"].command: is required for enabled local MCP servers
```

**Write phase is best-effort.** The materializer does not use temp-file-and-rename. A disk-full or permission error mid-write can leave a partially written artifact with a stale lock. Recovery: delete the partially written file and rerun `agentplan generate`.

**Preserved files are not errors.** Preservation (user-owned or drifted) emits a warning, not a hard failure. The remaining targets continue to be processed.

For the full list of reviewed decisions, see [Agentplan MCP Contract](../agentplan-mcp-contract.md#decisions-and-failure-model).

## Lock compatibility across agentplan versions

`agentplan.lock.json` and the MCP artifacts are gitignored, per-checkout state, while the agentplan code is tracked. Switching branches in place therefore runs one version's code against another version's lock. Three mechanisms keep that survivable:

- **Verify treats foreign locks as stale, not broken.** Unknown top-level lock keys and a foreign `schemaVersion` produce a warning naming the remedy (rerun `agentplan generate`), never a hard error. Main carries the same tolerance, so the round trip is green in both directions.
- **Byte-identical adoption re-records ownership.** When another version rewrites the lock and drops the `mcp` section, the artifacts on disk still match what this version would write, so the next `generate` adopts them as managed (`unchanged` / `content-matches`) and restores the ownership records. No file is orphaned or demoted.
- **Proof-less lock entries carry no authority.** Only entries carrying their proof field (`contentHash` for files, `linkTarget` for symlinks, in both the `mcp` and `artifacts` sections) are read back as ownership records, so a foreign lock cannot trick the planner into claiming or removing a user's file.

The one cross-version surface that is not derived state is `agentplan.jsonc` itself: an `mcp` block there is meaningful to this version and an accepted, ignored forward-compat key on main.

## See also

- [usage.md](usage.md) for CLI flags, config examples, and full decision rationale
- [output-families.md](output-families.md) for how each output family (opencode, mcpServers, codexToml) renders server entries
- [harnesses.md](harnesses.md) for how `supportsDisabledEntries` and other per-target metadata are declared
- [Agentplan MCP Contract](../agentplan-mcp-contract.md) for the authoritative contract and reviewed decisions
- [Agentplan MCP Test Matrix](../agentplan-mcp-test-matrix.md) for the coverage plan grounded in this lifecycle
