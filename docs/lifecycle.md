---
description: End-to-end generate pipeline, the unified artifacts ownership model, and per-entry MCP materialization.
---

# Agentplan generate lifecycle

The generate transaction covers all surfaces: instructions, skills, MCP, settings, custom agents, and native files. Every surface writes into the same unified `artifacts[]` ledger in `agentplan.lock.json`, so ownership and drift detection use one proof model across all of them. This doc covers the MCP slice and the shared ownership model every surface uses.

Agentplan owns an artifact in one of four modes: whole-file (it authored every byte, proven by a content hash), symlink (a link it wrote, proven by its target), package (a complete copied skill package, proven by its marker and content-tree hash), or owned-entry (it owns selected MCP server entries or settings keys inside a user-owned config file, proven per entry by a semantic hash). Whole-file, symlink, and package ownership cover instructions, skills, custom agents, and native files; every MCP target and settings target uses owned-entry ownership. See [Owned-entry (per-entry) ownership](#owned-entry-per-entry-ownership).

It traces how a raw `mcp` config block becomes a managed on-disk artifact, gets updated or preserved, and gets cleaned up when a target is removed.

## Contents

- [Pipeline overview](#pipeline-overview)
- [Ownership](#ownership)
  - [Lock ownership and content hashes](#lock-ownership-and-content-hashes)
  - [Owned-entry (per-entry) ownership](#owned-entry-per-entry-ownership)
  - [Native-file (per-file) ownership](#native-file-per-file-ownership)
  - [Settings-key (per-key) ownership](#settings-key-per-key-ownership)
  - [Owning a new definition kind](#owning-a-new-definition-kind)
  - [Clean (lock-driven uninstall)](#clean-lock-driven-uninstall)
- [Whole-file removal mechanics](#whole-file-removal-mechanics)
  - [Materializer race guard](#materializer-race-guard)
  - [Empty-directory pruning](#empty-directory-pruning)
  - [Retired-surface (orphan) cleanup](#retired-surface-orphan-cleanup)
- [Disabled-server handling](#disabled-server-handling)
- [Failure model](#failure-model)
- [Lock compatibility across agentplan versions](#lock-compatibility-across-agentplan-versions)
- [See also](#see-also)

## Pipeline overview

Each `agentplan generate` run passes through these steps in order. Module names are the source files that implement each step.

1. Load raw config (`generate.ts` `generate`). Read `agentplan.jsonc` (user config, JSONC) and load the base config from its `extends` path. Both are parsed as plain unknown values; no assumptions about shape yet.

2. Merge declared config (`declared-config.ts`, `mcp/config.ts`). Instruction layers compose in declaration order. MCP calls `mergeRawMcpConfig` and then `validateMcpConfig`. Merge rules:
   - `sources.instructions` normalizes strings and include lists into ordered source patterns and collects exclude patterns. Base sources precede user sources.
   - Root `targets` is a keyed shallow map: user values override base values per `AgentId`.
   - `mcp` is a bare keyed server map: user values replace base values per server name. One special case: when the user entry is `{ "enabled": true }` with no other keys and a base entry exists, `mergeRawServers` reconstructs `{ ...baseServer, enabled: true }` so the user can re-enable an inherited server without restating its connection details.

3. Validate (`mcp/validator.ts` `validateMcpConfig`). Parse the merged value into the canonical model: a bare `Record<serverName, McpServer>` for `mcp` plus the separately resolved root `targets: Record<AgentId, McpTargetPreference>`. The validator:
   - rejects unknown keys and the removed v1 keys (`mcp.servers`, `mcp.targets`, `harnesses`), each with a message naming the v2 replacement
   - infers each server's local/remote discriminant from `command` vs `url` and rejects an explicit server `type`
   - checks that every `AgentId` in root `targets` is a known agent; an unrecognised id is an error, not a warning
   - validates each server as `DisabledMcpServer | LocalMcpServer | RemoteMcpServer` and produces path-aware error messages like `mcp["my-server"].command: is required for enabled local MCP servers`
   - returns a `ValidationResult` (ok or fail with error list), never throws
   - an omitted `mcp` block parses to an empty server map, so a config that declares no servers is always valid

4. Migrate and read prior ownership (`mcp/owned-entry-migration.ts` `migrateOwnedEntryLock`, `mcp/targets.ts` `readUnifiedMcpOwnership`). Before any planner runs, a pre-plan transform converts any pre-design-04 whole-file MCP claim in the lock into per-entry `mcp-entries:<surfaceId>` records (the three migration cases are described in the **Owned-entry migration** note below). Then `readUnifiedMcpOwnership` reads the migrated lock for whole-file `mcp:<id>` / legacy `mcp.targets[]` records that belong to RETIRED surfaces — a surface no longer registered at all, so not one of the owned-entry surfaces the migration handles. Those are the only whole-file MCP claims left; each is scheduled for cleanup in step 6.

5. Plan (`instructions.ts`, `harnesses.ts`, `mcp/owned-entry-planner.ts`, `mcp/materialize.ts`). Instruction resolution discovers each source pattern once and shares the selected files with generation, verification, and the dashboard. Canonical `AGENTS.md` selects universal sources. Each dedicated bridge selects universal sources plus entries targeting its agent. Agentplan applies exclusions to the resolved paths for each output, then keeps the first occurrence of each file. The harness adapter owns the destination and determines whether targeted delivery is possible. MCP planning then walks every owned-entry surface in `OWNED_ENTRY_MCP_TARGETS`, maps each enabled server, and plans its per-entry edits. The plan removes retired whole-file outputs after verifying ownership.

6. Materialize (`apply.ts` `applyGenerateOutputs`, `artifacts/owned-entry.ts` `executeOwnedEntryOperation`, `artifacts/materialize.ts` `materializeArtifacts`). `generate.ts` assembles a `SurfacePlan[]` array; the MCP surface carries retired-surface orphan removals as plain `operations` and every live MCP surface's owned-entry operation as `ownedEntryOperations`. `applyGenerateOutputs` walks each surface in fixed order: it runs the orphan removals through the surface-neutral `materializeArtifacts` (`canModifyArtifact` last-moment hash check before `fs.unlinkSync`, then `pruneEmptyParentDirs`), and runs each owned-entry operation through `executeOwnedEntryOperation`, which applies all managed entries for one file in a single containing-file write (see [Owned-entry (per-entry) ownership](#owned-entry-per-entry-ownership)). A within-surface guard enforces that no path appears both as an orphan removal and as an owned-entry operation.

7. Lock (`apply.ts` `buildOwnedEntryLedgerRecord`, `generate.ts` `buildLock`, `apply.ts` `applyGenerateOutputs`). `applyGenerateOutputs` writes `agentplan.lock.json` after all surfaces materialize. Every surface's ownership lives in one unified `artifacts[]` ledger:
   - `instructions.sources` records each contributing concrete source, its provenance, and its `targets` when targeted. Universal rows omit `targets`, preserving the existing lock shape.
   - `artifacts[]` (unified ownership ledger): one record per owned artifact across all surfaces. Each entry carries `{ id, path, kind }` plus the proof field: `contentHash` for files, `linkTarget` for symlinks, `packageSha256` for copied packages, `entries` for owned-entry records. MCP ownership is recorded per entry under `mcp-entries:<surfaceId>` ids (`kind: 'owned-entries'`), built after execution from each write's outcomes by `buildOwnedEntryLedgerRecord` — only entries whose write applied or was already unchanged are claimed. No `mcp:<surfaceId>` whole-file record is written any more; one only survives as a deferred Case-C carry-forward (`migration.carryForward`) for an owned-entry surface whose file did not parse this run. Harness instruction bridges carry their own audience-specific content hashes; skills symlinks land beside them from the harness plan. Skill runtime and custom-agent entries are merged at apply time. Unowned surfaces get no entry. Secret-bearing fields never appear. Entries without a proof field carry no authority and are dropped on readback.

   The ledger is written in a single atomic write (temp file plus `renameSync`) after all pre-lock surfaces AND the skills runtime materialize. For instructions, `list` reports the sources recorded at generation. `doctor` checks the generated files against the current instruction resolution.

   **Lock format migration.** For the retired-surface cleanup channel, readers tolerate both whole-file shapes older locks wrote (`schemaVersion` stays `1`, no bump): unified `mcp:<id>` entries and the legacy top-level `mcp.targets[]` section. `readUnifiedMcpOwnership` (`mcp/targets.ts`) unions the two, unified winning per surface and the legacy section filling any surface still missing, so a retired surface's old file is never orphaned across the change. Records for a still-registered owned-entry surface are excluded here (the owned-entry migration owns those instead).

   **Owned-entry migration.** A lock written before design-04 records whole-file ownership of any MCP config file (`opencode.json`, `.gemini/settings.json`, `.codex/config.toml`, `.mcp.json`, `.cursor/mcp.json`, `.junie/mcp/mcp.json`, `.vscode/mcp.json`), in either shape (unified `mcp:<surfaceId>` or legacy `mcp.targets[]`). A pre-plan transform (`migrateOwnedEntryLock` in `mcp/owned-entry-migration.ts`) converts that whole-file claim to per-entry `mcp-entries:<surfaceId>` records before the owned-entry planners run, per surface: **Case A**, the file still hash-matches the whole-file record (Agentplan authored every byte), so every container entry is adopted as a managed entry, including a server the config since dropped so the planner removes it; **Case B**, the file no longer matches (the drift-divorced population this design exists for), so only entries whose on-disk canonical value equals what the surface would generate now are adopted, and everything else stays user-owned; **Case C**, the file does not parse, so migration is deferred, the whole-file record is carried forward, and a warning is emitted. The whole-file record is dropped only for a surface that migrated. Adopted hashes use the same canonicalization law the planner uses, so an adopted entry self-heals to `unchanged` on the next plan rather than rewriting.

## Ownership

### Lock ownership and content hashes

Agentplan owns an artifact when the lock records a proof that matches the current on-disk state. The unified `artifacts[]` ledger carries every surface's ownership records: harness, skill, and custom-agent files by `contentHash` (and symlinks by `linkTarget`), and MCP surfaces per entry under `mcp-entries:<surfaceId>` records (`kind: 'owned-entries'`, see [Owned-entry (per-entry) ownership](#owned-entry-per-entry-ownership)).

```
lock.artifacts[i].contentHash  ==  sha256(fs.readFileSync(path))   // kind: 'file'
lock.artifacts[i].linkTarget   ==  fs.readlinkSync(path)            // kind: 'symlink'
```

No MCP surface records whole-file `mcp:<surfaceId>` ownership any more; such a record only survives as a deferred Case-C carry-forward (see **Owned-entry migration**). An older lock may still carry a retired surface's whole-file claim in the legacy `lock.mcp.targets[]` section; `readUnifiedMcpOwnership` reads it only to schedule that retired file's cleanup.

`canModifyArtifact` re-checks the relevant proof at write time, not just at plan time, so an edit made after the plan is built cannot be overwritten or deleted.

When a lock entry exists but its proof does not match, Agentplan preserves the file and retains the historical hash. Instruction claims are derived from execution outcomes: successful or unchanged writes record the desired hash; declined writes and removals retain the previous claim. Repeating generation or disabling a harness never turns an edited file into an owned replacement.

Canonical `AGENTS.md` has the file claim `instructions:canonical`; each harness bridge has its own audience-specific instruction claim. All instruction writes use the artifact executor. Without a prior claim, Agentplan adopts an instruction file when its bytes exactly match the desired output, or when it starts with the generated header. The header rule keeps upgraded setups updating: earlier versions did not record `AGENTS.md`. Once written, the file has a claim, and later edits are preserved. A bridge file with neither, such as a hand-written `CLAUDE.md` or a `CLAUDE.md` symlink, is the user's and is left alone without a warning. An unprovable `AGENTS.md` is reported instead, because it is the main output.

When Agentplan cannot update an instruction file it owns, `generate` prints "Generate incomplete." and exits 1, the same rule it applies to a blocked skill. A dry run does not list that write.

Other whole-file surfaces preserve existing unclaimed files according to their own adoption rules.

### Owned-entry (per-entry) ownership

Every MCP target writes into a file another writer legitimately touches — a harness's general settings file, or a shared MCP config file the harness's own "add server" flow writes into. For all of them the file belongs to the user; Agentplan owns only the individual MCP server entries it wrote inside it. It never generates the whole file, never rewrites content outside its entries, and never deletes the file. A user-added server next to a managed one is normal cohabitation, not drift. This is the owned-entry ownership mode (design-04); the design record is [design/design-04-native-config-owned-entries.md](design/design-04-native-config-owned-entries.md).

The seven owned-entry surfaces and their files are: `opencode` (`opencode.json`), `gemini` (`.gemini/settings.json`), `codex` (`.codex/config.toml`), `claudeCode` (`.mcp.json`), `cursor` (`.cursor/mcp.json`), `junie` (`.junie/mcp/mcp.json`), and `copilot`/VS Code (`.vscode/mcp.json`). After the design-04 ownership audit no MCP surface uses the whole-file path any longer: `claude mcp add --scope project`, Cursor's UI, Junie's MCP Installation Assistant, and VS Code's "MCP: Add Server" each write servers into these same files, and `.vscode/mcp.json` additionally carries legitimate top-level user content (an `inputs` array, a `sandbox` key) that whole-file generation would destroy.

Every MCP surface is materialized this way — there is no whole-file MCP write path. An adapter declares the native config once (`path`, `format`, optional `schema`) and nests its MCP capability (`container`, mapper, disabled-server policy, optional field order, diagnostics, and secret-reference syntax). `defineAgent` derives the internal `McpSurface` entry location. The owned-entry planner, executor, resolver, and migration consume only that normalized form, so the strategy used by generate is the one clean and doctor resolve. `OWNED_ENTRY_MCP_TARGETS` is a projection, not another declaration. Most harnesses use `mcpServers`; OpenCode uses `mcp`, Copilot uses `servers`, and Codex uses `[mcp_servers.<name>]` TOML tables.

**Per-entry ledger records.** Owned entries are recorded in the same unified `artifacts[]` ledger, under an `mcp-entries:<surfaceId>` id with `kind: 'owned-entries'`. The record carries `entries`, a map of managed server name to a hash of that entry's canonical value (`entries: Record<serverName, hash>`); there is no whole-file `contentHash`. Whole-file `mcp:<surfaceId>` records and owned-entry `mcp-entries:<surfaceId>` records have disjoint ids by construction, so the union reader never double-counts a surface across a mixed lock.

**Proofs are semantic, not byte-level.** Harness CLIs and users re-serialize these files (keys reorder, comments die, indentation changes) while entry values stay identical. The proof canonicalizes each entry (sorted keys at every depth, normalized value representation) and hashes that (`hashCanonicalValue` in `artifacts/canonical-value.ts`), so a legitimate whole-file re-serialization never divorces a managed entry. The per-server value Agentplan writes is byte-identical to what the old whole-file renderer emitted, so the harness-visible schema is unchanged; only the write mechanism changed (see [output-families.md](output-families.md)).

**Write and clean mechanics.** All managed entries for one file are applied in a single containing-file write per run (`executeOwnedEntryOperation` in `artifacts/owned-entry.ts`), never independent edits against successively stale text. Each entry re-proves ownership at touch time: a user edit inside one managed entry declines only that entry, while sibling managed entries still update; a drifted entry is left as the user's. An entry dropped from the canonical config is spliced out of the file; the container key (`mcp` / `mcpServers` / `servers` / `[mcp_servers]`) is removed only when nothing else (such as user comments, or a sibling `inputs`/`sandbox` root key) remains inside it. Before any write lands, a mandatory post-edit invariant holds: `parse(output)` minus the managed entries must semantically equal `parse(input)` minus the managed entries (`postEditInvariantHolds`). A violation, or an input that fails to parse, declines the whole surface without touching the file, bounding a splicer bug to a declined write rather than corrupted user config.

**File birth.** When the file is absent and there are servers to write, Agentplan creates it containing only the managed section. The file is user-owned from creation. For `opencode` only, the initial document also carries the `$schema` field (`https://opencode.ai/config.json`), written once at birth and never owned or updated afterward; `gemini` and `codex` get no `$schema`.

**Outcome-aware lock.** The per-entry ledger record is built from the write's per-entry outcomes, not from the plan: only entries whose write applied or was already unchanged are claimed. An entry whose write declined at touch time (the user edited it between plan and apply) is never recorded as owned (`buildOwnedEntryLedgerRecord`).

**Disabled-harness handling.** Disabling a whole MCP target (an explicit `targets.<agentId> = "disabled"`, or the detection default for an undetected agent) is the target-level analogue of dropping a server: the owned-entry planner upserts nothing for that surface and removes every entry it previously claimed, then drops the `mcp-entries:<surfaceId>` record. Removal re-proves ownership per entry through the same write path, so a hand-edited managed entry declines removal and is preserved, and the user-owned file and its other keys are never touched. Re-enabling re-materializes the owned entries. This is a distinct axis from a disabled per-server (`enabled: false`), covered in [Disabled-server handling](#disabled-server-handling); the settings and native-file surfaces cite this handling as the disable lifecycle they follow.

### Native-file (per-file) ownership

The native-file surface (`sources.files`) distributes whole harness-native files verbatim (a Claude output style, a `statusline.sh`, a `.cursor/sandbox.json`). Each resulting file is owned whole-file, one `native-file:<toPath>` record in the same unified `artifacts[]` ledger, proven by a `contentHash` of its bytes plus the recorded executable bit. This is a distinct record kind from the whole-file `file` records the harness and skill surfaces write; the config-shape, mapping, and allowlist rules are documented in [usage.md](usage.md#sourcesfiles), and the deep reference is [design/design-05-native-files.md](design/design-05-native-files.md).

Ownership follows the universal rule. A user-authored or user-edited file at the target is preserved: drift (bytes no longer hashing to the recorded proof) is never overwritten, and a squatter already sitting at the target on the first run — no lock record plus a non-empty path — is left unclaimed, exactly as the whole-file and owned-entry surfaces treat a pre-existing file. The target directories are shared harness homes: agentplan creates them as needed but never claims or prunes them, so removing the last native file never deletes the harness dir.

**Harness gate.** A native file materializes only when its owning harness is enabled in `targets`. `planNativeFiles` receives the same resolved `enabledTargets` set every other surface gates on and excludes any `to` whose attributed owner is disabled: it is never written, and any prior lock record for it is orphan-removed under the standard content-hash proof, so a disabled harness's native files are cleaned up like every other whole-file surface (a user-edited one is preserved). This closes the last gap where a surface did not honor `targets` (the gate design-05 deferred is now enforced in `planNativeFiles`).

**Outcome-based ledger.** The native-file records are built from materialization outcomes and the prior ledger, not from the plan: a record is claimed only when the write applied or was already unchanged, a declined write (a squatter, or a user edit on drift) claims nothing new and never discards a prior claim, and a prior record whose file the run removed is dropped only when the removal provably landed. A user squatter therefore records no `native-file` lock even though its path was declared. The load-bearing consequence is a named tradeoff: an unowned byte-identical squatter and a native file written just before a crash (pre-lock) are indistinguishable on rerun, and the surface chooses squatter protection over crash recovery — a pre-lock crash can orphan a freshly created native file (removable by hand) rather than risk silently adopting a user's file. (Real crash recovery would need a write-ahead journal, out of scope for v1.)

**Lifecycle surfaces.** Removing a native-file entry from config (or dropping it downstream) removes the file and its lock record. `clean` removes every native file the lock owns, re-proving ownership at each unlink so a drifted one is preserved. `.gitignore` is outside Agentplan’s ownership boundary. `doctor` reports both content drift and executable-bit drift — a native file whose bytes still match the proof but whose exec bit was flipped is flagged, since the recorded mode is part of the ownership claim.

### Settings-key (per-key) ownership

The settings surface (`sources.settings`) owns individual top-level keys inside a harness's own co-authored config file (design-06). It reuses the owned-entry engine exactly as the MCP surfaces do, with one difference: the container is the document ROOT (`containerPath: []`), not one block key, so the managed entries ARE the file's top-level keys. Each owned key is recorded in the unified `artifacts[]` ledger under a `settings-entries:<surfaceId>` id (`kind: 'owned-entries'`), its value proven by the same per-entry canonical hash the MCP entries use. The config-shape, `keys` semantics, reserved-key, and override/drop rules are documented in [usage.md](usage.md#sourcessettings); the design record is [design/design-06-settings.md](design/design-06-settings.md).

How an entry resolves: the `(to, key)` fold reads each entry's `from` fragment (in the target's format), attributes `to` to a registered settings file, and rejects a declared key the file reserves (its co-hosted MCP block key, or VS Code's `inputs`). The surviving `(to, key)` bindings become one grouped owned-entry operation per target file, written through the same `executeOwnedEntryOperation` path the MCP operations use, with the root-container strategy (`createSettingsStrategy`, JSONC or TOML by the target's format).

Ownership follows the universal owned-entry rules: a user edit to an owned key drift-preserves that one key, a squatter of the same name is left unclaimed, a key dropped from config is spliced out (ownership re-proven), and `clean` removes only the owned keys and never the file. The gate matches MCP and native files: a DISABLED harness's settings keys are spliced out and its `settings-entries:<id>` claim dropped, proof-checked at each removal so a user-edited owned key is preserved. The file's other keys are never touched. Re-enabling re-materializes the keys (birthed proven), the same disable lifecycle every surface honors.

Co-hosted case: `opencode.json`, `.codex/config.toml`, and `.gemini/settings.json` are BOTH an MCP owned-entry file and a settings target. One file then carries two owned-entry records, `mcp-entries:<id>` for the MCP block and `settings-entries:<id>` for the top-level keys. The ids share a path but use disjoint prefixes, and the two surfaces own disjoint keys (a settings entry may not target the reserved MCP block key), so they compose without collision: each reader claims only its own record, and `clean` splices each out independently, leaving the file and the user's keys.

### Owning a new definition kind

The machinery below the registry is definition-kind-agnostic: the ledger's `owned-entries` record shape, the executor and `OwnedEntryFormatStrategy` contract (`artifacts/owned-entry.ts`), apply's operation execution and outcome-aware ledger building, and doctor's generic per-entry disk checks know nothing about MCP servers — they see named entries, canonical hashes, and a strategy. Only the registry, planner, and resolver are MCP-specific. To own a new definition kind X inside a user-owned file Y:

1. **Strategy.** Reuse `createJsoncOwnedEntryStrategy({ containerPath })` when X's entries live as members of a container in a JSONC file (`['key']` for a single top-level key, `[]` for the document root). A new strategy is needed only for a new format.
2. **Registry.** Give X its own declaration group and normalized surface vocabulary. Do not extend `OWNED_ENTRY_MCP_TARGETS`: its server mapper and secret-reference fields are MCP-specific, and the MCP planner, migration, and scanner iterate them.
3. **Ledger id prefix.** A disjoint prefix (`x-entries:`) and an id function next to `mcpOwnedEntriesLedgerId`. Prefix disjointness is what keeps readers from double-counting records across kinds.
4. **Planner.** X's own planner emitting `OwnedEntryOperation[]` (upserts from X's desired state, removals from the prior record's entry names), mirroring `buildOwnedEntryMcpPlan`.
5. **Generate wiring.** Push X's operations into the surface plan's owned-entry operations; apply's execution and ledger building are generic and need no change.
6. **Resolver.** An X resolver keyed on its prefix (mirroring `resolveOwnedEntryStrategy`), injected into doctor and clean so they can splice X's entries from the lock alone.
7. **Clean guard — do not skip this.** **Union X's owned paths into clean's `OWNED_ENTRY_SURFACE_PATHS` never-whole-file-delete guard.** Without it, a stale or malformed whole-file `file` record pointing at X's file could still be routed into a whole-file unlink — the exact hazard owned-entry ownership exists to prevent.
8. **Secrets/doctor checks.** Only if X's entries can carry credentials. The MCP secrets gate ignores foreign-prefix records by construction, so X inherits nothing automatically.
9. **Tests.** Strategy round-trip, planner operation shape, resolver prefix matching, clean splice + never-delete for X's paths, and doctor per-entry states.

Known ceiling: adapter MCP locations currently require one top-level container segment. Case-A migration enumerates that strategy-declared container, so adding another top-level key needs no migration change. Supporting a document-root or nested MCP container would require widening the adapter contract, reserved-key derivation, and migration together; the JSONC strategy itself already accepts an arbitrary `containerPath`. The TOML value mapping remains Codex-shaped until a second TOML kind requires a broader contract.

### Clean (lock-driven uninstall)

`agentplan clean` (`clean.ts` `cleanWorkspace`) is the inverse of generate and reuses the same ownership proof to undo a workspace. It reads the unified `artifacts[]` ledger through `readLockOwnedArtifacts` (the same root-containment-guarded reader the skills generator uses), turns each entry into a removal operation (`ArtifactRemoval` proving ownership by `contentHash`, `ArtifactLinkRemoval` proving it by `linkTarget`), and runs them through the unchanged `materializeArtifacts` executor. Because `canModifyArtifact` re-proves ownership at the unlink, a drifted file or retargeted symlink is preserved, not deleted.

Clean removes canonical `AGENTS.md` through the same artifact executor, using its historical `instructions:canonical` content hash. Changing or deleting instruction sources does not invalidate that proof. Clean refreshes the canonical file's contents and directory-entry identity before revoking its claim; an edited or replaced file keeps its historical claim. Without a claim, clean removes `AGENTS.md` only when its bytes exactly match what generate would write now, which covers locks from versions that did not record it. Any other unclaimed `AGENTS.md` is preserved. Clean never takes ownership from a generated header alone.

Clean runs as one three-phase transaction that always revokes authority before it strips the content that authority covers, uniformly for every record kind. **Phase A (predict, read-only):** each lock record is classified with no disk mutation through the shared planners (`planRemovalResult` / `planLinkRemovalResult` for whole paths, `planOwnedEntryRemovals` for owned entries, `planArrayCleanEdit` for settings arrays), and each record's SURVIVING claim is computed: a record whose content will be stripped or is already absent ends its claim, while a drifted or unresolvable record keeps its claim. **Phase B (decide):** if any raw lock artifact could not be parsed, two valid records claim the same logical mutation grain, or a record reaches its target through a symlinked parent, the lock cannot be safely rewritten, so clean fails closed, strips NOTHING, and leaves the lock byte-for-byte; otherwise the new lock is the surviving claims, an empty set (with no preserved `AGENTS.md`) meaning the lock will be deleted, else rewritten. **Phase C (commit, revoke-first):** the new lock is written (or deleted) FIRST, atomically revoking the stripped records' authority, and only THEN is each record's content stripped, each strip re-proving both ownership content and the Phase-A parent/file identity at execution. A crash between the lock write and the strips, or a strip that re-proves-and-declines, leaves agentplan content orphaned but never leaves a stale claim a later clean could turn on a re-created file. The lock is never left claiming a record whose content was stripped, and never deleted while a file it cannot prove it owns remains. `--dry-run` runs the same read-only predictions and reports the would-be plan without writing or stripping anything.

A partial clean (a drifted survivor keeps the lock alive) therefore REWRITES the lock, dropping the removed and already-missing records' claims and keeping only the survivors', rather than retaining the old lock verbatim. Byte-for-byte retention is reserved for the one case clean cannot safely rewrite: a lock holding a record it cannot parse.

One physical workspace-root mutation lock serializes full generate, skills-only generate, config-edit regeneration, and clean across agentplan processes. The lock spans each command's read, plan, content writes, and manifest write, so one mutating command cannot restore or overwrite another command's claims mid-transaction. A live owner makes contenders wait; a stale owner stops the contender with the private lock path for explicit recovery. The supported concurrency model covers agentplan processes and a stable external namespace during each synchronous commit; editor or filesystem replacements settle before the command starts.

For every owned-entry file, clean removes managed entries only and **never deletes the file** (`clean.ts` `cleanWorkspace`). Each record's managed entries are spliced out in place, re-proving ownership per entry so a drifted entry is preserved; a spliced-out or already-missing entry's hash is dropped from the rewritten claim while a drifted entry's hash is kept, so no stale entry hash can later delete a user's re-added identical server or key. A record whose strategy cannot be resolved is left untouched and its full claim kept (fail-closed). Owned-entry removals never prune parent directories: the containing file and its tree are user-owned (including Junie's nested `.junie/mcp/`, created at birth but never pruned). This invariant is enforced by physical path identity, not by ledger id: every owned-entry surface's artifact path (the seven listed above) is in `OWNED_ENTRY_SURFACE_PATHS`, derived from the registry, and any whole-file `file` record pointing at one of those paths (a malformed or renamed id, or a Case B/C claim clean's migration could not convert) is excluded from whole-file removal and its claim kept, so no lock state can route one of these paths into a whole-file unlink.

Because clean has no config in scope, it runs the owned-entry migration below in degrade-to-preserve mode: a whole-file record for one of these surfaces that still hash-matches an Agentplan-authored file (Case A) is converted to per-entry ownership so removal splices entries out; a drift-divorced (Case B) or unparseable (Case C) file cannot be judged without the config, so its whole-file claim is preserved and the lock retained until a later `generate` (which has the config) can migrate it.

## Whole-file removal mechanics

Live MCP materialization is per entry (see [Owned-entry (per-entry) ownership](#owned-entry-per-entry-ownership)). The only whole-file MCP work left at apply time is cleaning up a retired surface's orphaned file, which rides the surface-neutral `materializeArtifacts` removal channel alongside the harness, skill, and custom-agent surfaces. The three guards below protect that channel.

### Materializer race guard

`canModifyArtifact` in `artifacts/materialize.ts` is called immediately before each write or delete, not just at plan time. If the file was modified between the plan being built and the materializer running, the current on-disk hash will no longer match `previousContentHash`, and `canModifyArtifact` returns `false`. The materializer skips that operation silently rather than clobbering the file.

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

When an orphan cleanup deletes a nested artifact at a retired surface's old path, `pruneEmptyParentDirs` walks upward from the deleted file's parent directory, removing each directory that is now empty, stopping at the project root or the first non-empty directory. It never removes a directory that contains other files or escapes the `rootDir` boundary. Owned-entry surfaces never prune (their files and directories are user-owned).

### Retired-surface (orphan) cleanup

`readUnifiedMcpOwnership` (`mcp/targets.ts`) reads the whole-file MCP ownership left in the lock, unioning the unified `mcp:<id>` ledger entries with the legacy `mcp.targets[]` section. No registered MCP surface owns a whole file any more, so every record it returns belongs to a RETIRED surface: one no longer in the registry (records for a still-registered owned-entry surface are excluded, since the owned-entry migration owns those). Each returned record is a whole-file claim whose file must be cleaned up.

`planMcpOrphanRemovals` (`mcp/materialize.ts`) turns each retired-surface record into a lock-owned removal carrying its content-hash proof. The materializer removes each file only when `canModifyArtifact` confirms it is still lock-owned, then prunes empty parent directories, so a user-modified file at the old path survives and a retired surface never leaves a stale file behind.

## Disabled-server handling

Whether a disabled server reaches a file is the job of that surface's per-server mapper, not a registry flag. When the mapper returns `undefined`, the owned-entry planner upserts nothing for that server and removes any entry it previously claimed. Two behaviors exist:

- `opencode` persists disablement in its config, so `mapOpencodeServerEntry` maps a disabled server to a `{ "enabled": false }` stub (never `undefined`).
- Claude Code, Cursor, Junie, Gemini, and Copilot omit disabled servers by returning `undefined` (Gemini and Copilot/VS Code keep enablement outside the file; the others have no in-file disabled stub). Codex maps a disabled server to a pure `enabled = false` table.

The mappers live privately in each adapter and are attached to its exported `agent` surface. `OWNED_ENTRY_MCP_TARGETS` projects them; see [output-families.md](output-families.md) for each per-server value shape.

## Failure model

Config validation errors: `resolveMcpConfig` returns a `ValidationResult`. When it is not `ok`, `resolveConfig` throws a `UserFacingError` with the path-aware error details:

```
invalid MCP config in agentplan.jsonc
mcp["my-server"].command: is required for enabled local MCP servers
```

Write phase is best-effort but per-file atomic: each managed file write goes through a temp file plus `renameSync` (`writeAtomic`), giving process-level atomicity. A concurrent reader always sees either the old bytes or the new bytes, never a torn file. This is not a power-loss or fsync durability guarantee. A disk-full or permission error can still abort the run partway through the surface sequence, leaving some artifacts written and others not. The lock follows every artifact write (including the skills runtime), so a crash before the lock leaves artifacts whose byte-identical content the next run re-adopts, never a lock claiming files that were not written. Recovery: rerun `agentplan generate`.

Preservation (user-owned or drifted) emits a warning, and the remaining targets continue to be processed. A preserved file is not an error, except that a blocked update to an instruction file or skill Agentplan owns makes `generate` report "Generate incomplete." and exit 1.

For the full list of reviewed decisions, see [Agentplan MCP Contract](../agentplan-mcp-contract.md#decisions-and-failure-model).

## Lock compatibility across agentplan versions

`agentplan.lock.json` and the MCP artifacts are gitignored, per-checkout state, while the agentplan code is tracked. Switching branches in place therefore runs one version's code against another version's lock. Three mechanisms keep that survivable:

- Verify treats foreign locks as stale, not broken. Unknown top-level lock keys and a foreign `schemaVersion` produce a warning naming the remedy (rerun `agentplan generate`), never a hard error. Main carries the same tolerance, so the round trip is green in both directions.
- Semantic-identical adoption re-records ownership. When another version rewrites the lock and drops an MCP surface's record, each managed entry still on disk re-proves against what this version would write, so the next `generate` re-adopts it as an unchanged owned entry and restores the ownership record. No file is orphaned or demoted.
- Proof-less lock entries carry no authority. Only entries carrying their proof field (`contentHash` for files, `linkTarget` for symlinks, `entries` for owned-entry records in the `artifacts` ledger, plus the legacy `mcp.targets[]` `contentHash` read for retired-surface cleanup) are read back as ownership records, so a foreign lock cannot trick the planner into claiming or removing a user's file.

Owned-entry `mcp-entries:<surfaceId>` records are additive under the same `schemaVersion` (`1`, no bump), mirroring the whole-file-to-unified `artifacts[]` migration that also did not bump. Full generate has no fail-loud lock guard: an unknown or newer lock shape degrades to warn-and-preserve, never a hard failure. `skills generate` is the exception: it updates only skill records, so it stops before any write and asks you to run `agentplan generate`, which can re-establish every surface. An older Agentplan reading a migrated lock finds no whole-file record for any owned-entry surface (only `mcp-entries:` records it does not recognize, dropped as proof-less on readback), resolves them as user-owned, and preserves the file. The documented cost is that older checkouts stop managing these targets (warnings, no updates) until they upgrade; nothing of the user's is lost.

The one cross-version surface that is not derived state is `agentplan.jsonc` itself: an `mcp` block there is meaningful to this version and an accepted, ignored forward-compat key on main.

## See also

- [usage.md](usage.md) for CLI flags, config examples, and full decision rationale
- [output-families.md](output-families.md) for how each output family (opencode, mcpServers, codexToml) renders server entries
- [harnesses.md](harnesses.md) for how each MCP surface and its per-target metadata are declared
- [Agentplan MCP Contract](../agentplan-mcp-contract.md) for the authoritative contract and reviewed decisions
- [Agentplan MCP Test Matrix](../agentplan-mcp-test-matrix.md) for the coverage plan grounded in this lifecycle
