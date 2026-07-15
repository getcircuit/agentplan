---
description: ADR for making every harness-specific fact live on that harness's adapter. The `mcp` and `settings` surfaces become agent-registry surface KINDS (peers of instruction/skills/customAgents); the central `OWNED_ENTRY_MCP_TARGETS` and `SETTINGS_TARGETS` lists become pure scan-by-kind derivations. No harness path, format, container key, env-syntax, or reserved key is stated outside its adapter.
---

# Design 07: Adapter-owned surfaces (ultimate coherence)

Status: Implemented. Follows design-04 (owned entries) and design-06
(settings). Harness-specific facts live in adapter files; shared registries are
projections of those declarations.

## Problem

design-06 states the intent plainly: "the per-harness specifics (format, path, reserved keys, gate) come from the **harness adapter**, not from this surface." The code does not honor it.

- **MCP was split across two representations.** Before this decision, `McpSurface` lived on the adapter as a thin row containing `surfaceId`, a repeated gate id, `artifactPath`, and diagnostics. Operational fields lived in a parallel central `OWNED_ENTRY_MCP_TARGETS` list, leaving two sources of truth that could disagree.
- **Settings has no registry kind at all.** `SETTINGS_TARGETS` (`src/settings/settings-targets.ts`) is a hand-maintained central list re-stating, per harness, its settings file **path**, **format**, and **owner** — none on the adapter.

Meanwhile `instruction`/`skills`/`customAgents` surfaces live fully ON the adapter, and `native-target.ts` already **derives** its harness dot-dirs by scanning `AGENTS[].surfaces`. The `mcp` kind is half-migrated (thin row + parallel operational list); the `settings` kind never migrated.

## Decision

Make `mcp` and `settings` fully adapter-owned surface **kinds**, peers of `instruction`/`skills`/`customAgents`. **`mcp` already is a kind — ENRICH it:** move the operational fields (container key, `mapServer`, secret-reference rule, `createStrategy`) from `OWNED_ENTRY_MCP_TARGETS` onto `McpSurface`, so the adapter's row is the single source of truth. **`settings` is a new kind — ADD it.** Then `OWNED_ENTRY_MCP_TARGETS` and `SETTINGS_TARGETS` stop being literals and become **projections** — `scan AGENTS[].surfaces, filter by kind` — exactly like `native-target` derives dot-dirs and the instruction/skills/list/doctor projections already do. The parallel `OWNED_ENTRY_MCP_TARGETS` literal is deleted; existing consumers keep importing the same name, now a derivation.

### The invariant

> No harness-specific fact — config path, format, MCP container key, field order, env-reference syntax, reserved key, per-server value mapper, custom-agent directory, suffix, serializer, cross-read rule, extension signal, or trait binding — is stated outside that harness's adapter. Every central registry over harnesses is a projection of `AGENTS[].surfaces` by kind, never a hand-maintained parallel list.

Adding a harness declares its behavior only in its adapter. The shared
`AgentId` contract and the `AGENTS` aggregation still register that adapter;
neither location may restate its behavior.

**[follow-up, complete adapter declarations]** Each harness adapter now has one export: a complete `agent` declaration built with the typed identity helper `defineAgent`. All surface records are full literals inside that declaration, including custom-agent directories, formats, trait bindings, reader rules, and Pi's extension signal. `agents/index.ts` only imports those declarations, aggregates them, and derives projections. The trait binding language stays shared in `custom-agents/trait-bindings.ts`, because it is the portable contract rather than a harness fact.

**[follow-up, declaration API]** Adapters no longer author the internal planner
records directly. Their `AgentDefinition` groups instructions, skills, native
config files, custom agents, and native roots. One config declaration owns its
path and format and may declare `mcp`, `settingsTarget: true`, or both;
`defineAgent` expands it into the separate runtime surface kinds below. Runtime
`surfaceId`, `artifactPath`, `entryLocation`, settings reservation defaults,
skill link targets, and common custom-agent defaults are derived once. An
explicit declaration `id` is needed only for multiple surfaces of one kind; all
current adapters keep their existing lock ids through the `agent.id` default.
Provider-specific doctor behavior is also carried by the adapter's MCP
capability, so central doctor code contains no harness branch.

**[follow-up, complete surface ownership]** The systematization is complete for all six surface families. This ADR made `mcp` and `settings` adapter-owned kinds; a follow-up promoted the last derived fact, the native-file root. `nativeFiles` is now an adapter-owned `Surface` kind (`{ surfaceId, root }`), so `native-target.ts` pairs each row with its owning adapter and derives the gate from `agent.id`, exactly like `OWNED_ENTRY_MCP_TARGETS` and `SETTINGS_TARGETS`. The former derivation from custom-agent and skill paths, including its hardcoded `.github` exception, is deleted (see design-05).

### Surface kinds

In `src/agents/contract.ts`:

- **`McpSurface` (exists) is enriched** with the operational fields moved off `OwnedEntryMcpTarget`. Its normalized shape carries one format-specific `entryLocation` descriptor (JSON may declare birth scaffolding; TOML may declare field order), a required `mapServer`, and an optional `secretReference`; both the splice strategy and reserved container key derive from `entryLocation`. Codex supplies `mapServer` like every sibling, declares its field order there, and omits `secretReference` because its adapter doctor hook performs richer TOML checks. `OwnedEntryMcpTarget` is a projection of this surface.
- **`SettingsSurface` (new) is added** to the union: `{ kind: 'settings'; surfaceId; artifactPath; format: 'json'|'toml' }`. An adapter opts a native config into this projection with `settingsTarget: true`; its owning adapter supplies the gate, and the surface does not repeat an owner field.

### Reserved keys by path, from the registry

A settings surface must reserve the MCP block of any file it co-hosts (`opencode.json`, `.codex/config.toml`, `.gemini/settings.json` are both). Both surfaces live in one registry, so the reserved set is a **by-path scan**: for a settings surface, reserve the `containerKey` of any `mcp` surface with the same **canonical** `artifactPath`. No cross-module import or re-typed literal. This produces all five current reserved sets (`.claude/settings.json` → `[]`, `.codex/config.toml` → `mcp_servers`, `opencode.json` → `mcp`, `.gemini/settings.json` → `mcpServers`, `.vscode/settings.json` → `[]`), since Claude and VS Code keep MCP in a different file. The scan MUST canonicalize both paths, and `.4` adds a settings path-uniqueness invariant test (MCP path uniqueness is already tested; settings is not).

### The gate is unchanged (Decision A)

`mcp` and `settings` keep riding the one shared gate, `resolveAgentGate(agent) = explicit targets[agent] ?? (detected ? enabled : disabled)` (`src/gate.ts`). This refactor moves WHERE surfaces are declared, not HOW they are gated. In particular, a detected-but-unmentioned harness still resolves to enabled, and an explicit `targets.<agent>: "disabled"` still suppresses the write — the design-06 disabled-skip contract holds verbatim. No new per-surface precondition (only MCP's intrinsic "servers declared" remains). Making settings opt-in was considered and rejected: it would fracture the surface-neutral gate for one surface, and declaring a settings entry already expresses intent.

## What is protected, and the one honest behavior change [review: terra]

The MCP surfaces are shipped and their generated output is hash-critical. The relocation is mechanical (move each surface literal from the central list onto its adapter; derive the list back) and MUST preserve:

- Same `artifactPath`, `containerKey`, `mapServer`, `secretReference`, and `createStrategy` per surface — every **generated config-file byte** is identical.
- Codex preserves its TOML entry shape while using the same per-server planner contract as every sibling.
- Guard: the full MCP + toml/jsonc-strategy suites stay green, plus a field-for-field assertion that the derived `OWNED_ENTRY_MCP_TARGETS` equals the pre-refactor list as a SET.

**The one thing that is NOT byte-identical: projection ORDER.** The current MCP list order (`opencode, gemini, claudeCode, cursor, junie, copilot, codex`) differs from `AGENTS` order (`opencode, claudeCode, codex, cursor, junie, gemini, copilot`), and `list.ts` propagates projection order into its output rows (`desiredTargets`, `materializedTargets`, per-server rows) and the lock's `artifacts` array is concatenated in projection order (not re-sorted). A scan-by-kind cannot reproduce the hand-written order, and reordering `AGENTS` is forbidden (it drives target ids and every other projection). So the projection sorts by a **deterministic law** (by `surfaceId`), making order a stable rule instead of a declaration-position accident. This is a documented behavior change to list/report/lock-array ORDER only — never to a generated file's content. Tests over these surfaces assert order-insensitively (sort before compare, as the settings e2e already does); no golden snapshot pins positional order.

## Every `Surface` consumer must handle the new kinds [review: terra]

`mcp` and `settings` join the `Surface` union, so the type checker will force every exhaustive `switch`/scan over surfaces to handle them. Increment `.2` MUST enumerate ALL of them — not a vague "projections" — and decide per consumer whether the new kind participates: at minimum `surfaceWritePaths()` (repo containment), `materializedOutputs()` (generated-output collision guard), and the list/doctor/schema projections. The registry invariant to add and test: **every materializing surface contributes its write path to both the containment guard and the output-collision guard** — so a new surface kind cannot silently escape either. (Settings' effective write path is its fixed `artifactPath`; the per-key owned-entry protection via `OWNED_ENTRY_SURFACE_PATHS` continues to guard whole-file deletes.)

## Codex must stop duplicating its surface facts [review: terra]

Relocating the central MCP literal is not enough to satisfy the invariant if a harness retains a private planning path. Codex previously re-stated its surface facts in a specialized planner. The follow-up removes that planner: Codex declares `mapServer` on its MCP capability and flows through `buildOwnedEntryMcpPlan` with every sibling. Its trust and secret checks remain provider-specific implementations, but enter through the same adapter-declared doctor hook as any future provider check.

## Increments

1. **Types** — enrich the existing `McpSurface` with the operational field slots and ADD the `settings` kind to the `Surface` union; enumerate and handle EVERY exhaustive `Surface` consumer (containment, output-collision, list/doctor/schema); add the "materializing surface contributes its write path to both guards" invariant + test. No behavior change (central lists still literal; the enriched slots unpopulated until `.3`). (`.2`)
2. **MCP relocation** — populate each adapter's `McpSurface` operational fields (from `OWNED_ENTRY_MCP_TARGETS`); derive `OWNED_ENTRY_MCP_TARGETS` by scan-by-kind sorted by `surfaceId` and delete the literal; route the Codex specialized planner + `doctor.ts` through the projection (no duplicated path/key/strategy); prove every generated file byte-identical + the derived set equals today's field-for-field. (`.3`)
3. **Settings relocation** — move each settings surface onto its adapter; derive `SETTINGS_TARGETS`; reserved keys via the canonical by-path registry scan; add the settings path-uniqueness invariant. (`.4`)
4. **Tests derive + assert the gate** — the design-06 e2e tests derive target paths from the registry and assert ownership via the record id (`settings-entries:<owner>`), not a hardcoded `.claude`; the fixture stops silently enabling a non-scenario harness. (`.5`, closes sol Major 1)
5. **Co-hosted clean interaction** — managed MCP + settings on one file, then `clean`: both records clean disjointly, the file and the user's keys survive (JSON and codex TOML). (`.6`, sol Major 2)
6. **Minors** — broaden the array-policy assertion; add LIVE squatter/reserved/dup/override rows. (`.7`)

## Out of scope (named ceilings)

- **No new harnesses or new gate semantics.** Same 8 harnesses, same gate (A).
- **Detection paths (`globalConfigPaths`) already live on the adapter** (`AgentDetection`); folding them into the surface model is not required by the invariant and is not done here.
- **No collapse of the surface kinds into one mega-kind.** `mcp` (container = one key) and `settings` (container = document root) stay distinct kinds; the coherence is "all declared on the adapter," not "one surface type."

## Abstraction-level evaluation — RESOLVED (`tracked task`)

The "is this the right granularity — keep two kinds or collapse to one?" question was put to four INDEPENDENT reviewers (opus + gpt-5.6 luna/sol/terra; the author recused for sunk-cost bias). **Unanimous verdict: KEEP the two distinct kinds.** The consistent reasoning: the ENGINE is already the shared thing (parameterized on `containerPath`, design-04), and unifying it was correct; but the two SURFACE kinds carry a genuine difference — `mcp` maps canonical per-server objects through a secrets/env gate, `settings` selects arbitrary user keys from a fragment — that a merged `{ containerPath, valueSource, reservedKeys, secretsGate? }` type would demote to optional fields, recreating the discrimination one level down where TypeScript can't prevent invalid combinations. The higher `{read-from, write-to, ownership-unit, format}` unification (folding in `nativeFiles` too) is the "over-unification trap": it flattens the whole-file-vs-owned-entry discipline split (whole-file deletes on clean + hashes whole; owned-entry never deletes + proves per entry). design-07 correctly unified the engine without over-unifying the kinds.

**The collapse-trigger (deferred, cheap):** a THIRD co-authored surface — a nested-container region (`containerPath: ['a','b']`) — is already an engine value but is neither `mcp` nor `settings`; it would force a third near-clone kind and degrade "adding a harness touches only its adapter" into "adding a surface KIND touches every exhaustive switch." At that point, collapse to one `ownedEntry` kind with a `valueSource` discriminator becomes the right move. Today N=2 and the engine is already collapsed, so this is a cheap local refactor deferrable to the moment such a surface lands — pre-collapsing now pays for a refactor that may never come.

**Byproduct findings (not abstraction — real, beaded separately):** (1) disabled-target lifecycle differed by kind (MCP removed prior entries; settings retained file + claim) — **RESOLVED**: the owner chose "all remove", so a disabled settings target now removes its owned keys too (proof-checked, a user-edited key preserved), matching MCP and native files. The disable lifecycle is now uniform across all six surfaces and the `retainedRecords` channel that carried a disabled settings claim forward is deleted; (2) co-hosted MCP + settings on one file write as two sequential read-modify-writes, not one transaction — a crash between them leaves valid-but-partial state (self-heals next run) but violates design-04's "one containing-file write per apply"; (3) the former separate MCP container key and strategy fields could drift — **RESOLVED**: normalized `entryLocation` is now the single source for both strategy and reserved footprint.
