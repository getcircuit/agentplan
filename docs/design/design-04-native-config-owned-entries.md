---
description: ADR for per-server-entry MCP ownership inside user-owned native config files (opencode.json, .gemini/settings.json, .codex/config.toml). Replaces whole-file generation for those three targets. Users own the files; agentplan owns only the server entries it wrote, proven semantically per entry.
---

# Design 04: Owned MCP entries in native config files

> FROZEN ADR. The living reference for the shipped surface is [../lifecycle.md](../lifecycle.md#owned-entry-per-entry-ownership) (ownership model, clean, migration, cross-version), [../output-families.md](../output-families.md) (per-server value shape and ownership mode), and [../harnesses.md](../harnesses.md) (the three surfaces, secrets, and Codex trust); where this ADR disagrees with those or the code, the code wins. Divergences from the final implementation are noted inline as "Shipped:".

Status: shipped (superseded by living docs + code). Supersedes the whole-file MCP artifacts for `opencode`, `gemini`, and `codex` only. All other surfaces and all dedicated MCP files (`.mcp.json`, `.vscode/mcp.json`, `.cursor/mcp.json`, `.junie/mcp/mcp.json`) keep whole-file ownership unchanged.

All three increments below shipped, Codex included: the fallback in "Per-format strategy" (ship v1 without Codex, printed-instructions mode) was not taken. `smol-toml` is vendored under `src/vendor/` and `.codex/config.toml` is managed as owned entries.

## Problem

For most harnesses agentplan writes a dedicated MCP file and never touches user settings. For three harnesses the MCP target is the harness's general settings file:

- opencode: `opencode.json` (also holds `permission`, `theme`, ...)
- Gemini CLI: `.gemini/settings.json`
- Codex CLI: `.codex/config.toml`

agentplan currently generates those files whole, containing only the MCP section. A user who wants their own settings in them must hand-edit the generated file, which triggers drift preservation: the file becomes permanently unmanaged and MCP updates stop flowing. The two failure directions are both bad: agentplan owning a foreign tool's settings file, or the user losing MCP management to have settings at all.

A "settings surface" (settings declared inline in `agentplan.jsonc`, the **whole file** stays generated) was designed, adversarially reviewed, and rejected. agentplan does not want to own the config of separate tools. Users should edit these files directly, with the harness's own `$schema`, docs, and examples.

**Superseded by design-06 (2026-07-10):** what was rejected was _whole-file_ settings ownership (and inline-in-`agentplan.jsonc` settings). The per-entry ownership this ADR establishes generalizes cleanly from "MCP server entries" to "any owned key," pulled from a source fragment — a `settings` surface that owns only its declared keys inside the user's file, never the container. That is the sanctioned form and does not contradict this decision; it _is_ this decision, applied to keys. See design-06.

## Decision

Invert ownership for exactly these three files:

- The file belongs to the user. They create it, edit it, format it, commit it or not. agentplan never deletes it and never rewrites content outside its entries.
- agentplan owns only the individual MCP server entries it wrote: members of opencode's `mcp` object, Gemini's `mcpServers` object, and Codex's `[mcp_servers.<name>]` tables.
- The unit of ownership is the server entry, not the containing key. A user-added server next to agentplan's servers is normal cohabitation, not drift. `gemini mcp add`, opencode UI toggles, and hand-added servers coexist with managed entries.

This was the unanimous correction from both adversarial reviews of the draft mechanics: owning the whole `mcp`/`mcpServers` map recreates the original collision one level down, because harness CLIs and users legitimately write into that map.

## Ownership model

### Ledger

The lock records, per target file, a map of managed server names to the hash of each entry's canonical serialization. No whole-file hash for these targets.

### Proofs are semantic

Harness CLIs re-serialize whole files: keys reorder, comments die, indentation changes, while values stay identical. A byte-level proof would divorce spuriously on every such rewrite.

Proof procedure, run at check time and re-run immediately before write:

1. Parse the on-disk file (fail closed: an unparseable file declines the whole surface, touching nothing).
2. Extract the managed entry by name, canonicalize it (sorted keys at every depth, normalized value representation), hash that.
3. The entry is ours when the hash matches the ledger, or the entry is absent.

Consequences, accepted and documented:

- User comments inside a managed entry are forfeit on the next legitimate update. Comments outside managed entries are preserved.
- Formatting inside a managed entry is not drift-detectable. Formatting outside managed entries is never touched.
- JSON numbers carry IEEE-754 double semantics throughout the proof chain. An integer literal outside the safe integer range fails closed at parse (distinct out-of-range literals collapse to one double, which would make two different configs prove identically).
- Adoption requires PROVENANCE, not value-equality. The proof gates ownership FIRST: an entry is agentplan's only when it is absent or its canonical value hashes to the ledger's previous hash. Semantic value-equality proves _continued_ ownership (what we wrote is still there) but never _initial_ ownership (that we wrote it), so a pre-existing entry that coincidentally equals the desired value is the user's and is declined, not adopted — otherwise a later declaration dropping that entry would remove the user's own key. **[corrected 2026-07-12]** An earlier draft here (and the shipped executor) reimplemented the whole-file "adopt byte-identical content" self-heal per entry, adopting a same-value entry even with no previous hash so a crash between file write and lock write would not divorce. A concept review found that this silently claimed a user's coincidentally-equal key and could later delete it. The self-heal now survives only as a no-churn optimization for entries whose provenance already passed (a proven upsert already at its desired value skips the rewrite). The accepted tradeoff — matching what native files chose in design-05 — is that a crash between the file write and the lock write now ORPHANS the entry (the next run declines it as the user's) instead of silently self-healing: never claim data we cannot prove is ours. Migration adoption is unaffected because it is provenance-backed — the whole-file content-hash record proves agentplan authored the file, so migrated entries carry a previous hash and pass the proof; a pure squatter has no such record.

### Write mechanics

- Replace or insert only entries whose proof passes. A drifted entry (user edited inside it) is declined individually; sibling managed entries still update. Doctor reports drift per entry, with the diff.
- Entry removed from canonical config: remove the entry from the file, leave everything else, never delete the file. Server count reaching zero drops the emptied `mcp`/`mcpServers` container key only when nothing else (such as user comments) remains inside it; a container still holding user comments is kept, emptied, because user-authored content is never destroyed and that promise outranks removing the section.
- File does not exist and there are servers to write: create it containing only the managed section (plus `$schema` for opencode, written only at file birth and never owned or updated afterwards; birth composes the initial document directly rather than editing an empty file, so `$schema` needs no second edit pass). The file is user-owned from creation; only the entries are managed.
- Every write is atomic at the containing-file level (existing `writeAtomic`), and re-proves at touch time (existing executor discipline).

### Post-edit invariant (mandatory)

Before any write lands: parse(output) minus managed entries must semantically equal parse(input) minus managed entries. Any violation, and any input that fails to parse, declines the surface without touching the file. This bounds the blast radius of splicer bugs to declined writes instead of corrupted user config.

### New executor machinery

`ArtifactWrite`/`ArtifactRemoval` and `clean` are whole-file constructs. Reusing them naively makes `clean` delete the user's settings file. This design adds a first-class owned-entry operation kind carried through planning, apply, doctor, list, and clean:

- clean removes managed entries only, never these files. Owned-entry operations never prune parent directories: the containing file and its tree are user-owned.
- doctor/list report per-entry state (managed, drifted, user-owned sibling).
- Surface disjointness still holds at file granularity: exactly one surface owns a given file path's managed entries. A sibling surface owning files beside it (the codex custom-agents surface writes `.codex/agents/*.toml` next to `.codex/config.toml`) is fine and must keep passing the disjointness assertion; only same-path ownership is forbidden.
- All managed entries for one file are grouped into a single containing-file write per apply, never independent edits against successively stale text.
- The lock is outcome-aware: entry ledger records are constructed or filtered after execution, from per-entry outcomes, so an entry whose write declined at touch time (user edited it between plan and apply) is never claimed in the lock. This mirrors the skills runtime, which already filters declined operations out of its ledger; the MCP path today writes plan-derived lock entries unconditionally and must not for owned entries.

## Per-format strategy

### JSONC (opencode, Gemini)

The vendored `jsonc-parser` (Microsoft, already in `src/vendor/`) does comment-preserving, position-aware key edits and is production-tested on `agentplan.jsonc`. Entry replacement is `modify` at path `mcp.<name>` / `mcpServers.<name>`.

Required test coverage before shipping: comments before/inside/after the managed section, trailing commas, duplicate root keys (define as uneditable, preserve), absent root object, `$schema` insertion at file birth only.

### TOML (Codex)

The existing hand-rolled TOML code is a generated-subset writer/parser and cannot read arbitrary user TOML (no multi-line strings, inline tables, or dotted keys). Locating table spans in user TOML requires real lexing: a multi-line string may contain a line that looks like a table header.

Decision: vendor `smol-toml` (BSD-3-Clause, zero transitive deps, spec-compliant TOML 1.0, battle-tested) for semantic parsing: fail-closed input validation, canonical entry values for proofs, and the post-edit invariant. Splicing stays hand-rolled and conservative: a table-span scanner that handles the common shapes and declines anything it cannot confidently span. With the invariant as the net, a scanner miss is a declined write, never corruption.

`smol-toml` clears the vendoring bar (load-bearing hard problem, trusted, zero deps, permissive BSD-3-Clause, battle-tested; the vendoring doc's permissive-license examples should gain BSD-3-Clause); a position-aware TOML CST parser does not (transitive dep, weaker trust tier), which is why splicing is hand-rolled with a semantic verification net rather than CST-driven.

Fallback if the TOML cost overruns: ship v1 without Codex. Codex MCP management becomes printed setup instructions, with owned-entry mode following.

Shipped: the fallback was not needed. Codex ships as an owned-entry surface backed by vendored `smol-toml` (parse/canonicalize) plus the hand-rolled conservative table-span splicer described above.

### Codex specifics

Verified on codex-cli 0.134.0: project-local `.codex/config.toml` is read only in trusted projects (`trust_level` in `~/.codex/config.toml`), walking repo root to cwd, and Codex ignores provider/auth/profile/notify/otel keys in project config with a startup warning. Therefore:

- doctor warns when the project is not Codex-trusted: generate "succeeds" into a file Codex will ignore.
- Canonical MCP config that would emit Codex-ignored keys is a validation error for the codex target.
  - Shipped: the blocked-key validation is a defensive guardrail — the owned-entry codex path only ever emits `[mcp_servers.*]` tables, so the gate is structurally unreachable from current output; it is positively tested at unit level.

## Secrets

Managed entries now land in files users commit. MCP `env`/`headers` values must use environment indirection where the harness supports it (verify per harness), and doctor errors on secret-looking literals inside a managed entry of a git-tracked file.

## Migration

Existing locks record whole-file ownership of these three files, in two places today: unified `artifacts[]` records and legacy `mcp.targets[]` records, unioned by the ownership reader. Migration runs pre-plan, per target file:

1. Read the whole-file record for the surface from either shape (unified wins on conflict, matching the existing union semantics).
2. File hash-matches the whole-file record: agentplan authored every byte. Parse it, split each managed server into a per-entry ledger record, drop the whole-file record.
3. File does not match (today's drift-divorced population, the users this design exists for): parse the file; every entry whose canonical value equals what agentplan would generate is adopted as a per-entry record; everything else stays user-owned. No consent prompt needed because adoption only claims entries that are semantically agentplan's own output. Zero recognizable entries: no records created, file is plainly the user's, doctor says so.
4. Unparseable file: no migration, preserve, doctor reports it.
5. The whole-file record is dropped for migrated surfaces only. During the mixed rollout (increment 2 ships opencode/Gemini while codex still uses the whole-file path) per-entry records and the legacy `mcp:codex` whole-file record coexist in one lock; their ledger ids are disjoint by construction (per-entry ids vs `mcp:<surfaceId>`), so the union reader cannot double-count ownership.

### Cross-version behavior

There is no fail-loud lock guard, deliberately: the lock is gitignored per-checkout state shared across in-place branch switches, and the documented invariant is that an unknown or newer lock shape degrades to warn-and-preserve, never a hard failure. Per-entry records are therefore additive under the existing `schemaVersion` (mirroring the whole-file to unified `artifacts[]` migration, which also did not bump). An older agentplan reading a migrated lock finds no whole-file record for these surfaces, resolves them as user-owned, and preserves the file: safe. The accepted, documented cost is that older checkouts stop managing these targets (warnings, no updates) until they upgrade; the narrow theoretical window where an old checkout's own stale lock still hash-matches an unmodified file (and would rewrite it whole) can only recreate the file's pre-migration generated content, losing nothing of the user's.

Behavior change to document: `clean` used to delete these files when owned; after migration it removes entries only. The old "generated wrapper file" is intentionally left behind as a user file.

## Git convention

The file's commit status is the user's choice, and agentplan is engineered so committing is safe: deterministic canonical output (sorted server names, stable serialization), semantic proofs so a pulled re-serialization never divorces, no secret literals. Guidance: team-shared servers belong in the shared `agentplan.jsonc` layer; user-local server additions in a committed file will churn PRs and belong in the user config layer instead.

## Out of scope

- No **whole-file** settings surface. Users edit native config files directly; agentplan never regenerates a foreign tool's whole settings file. (Superseded 2026-07-10: a **per-key** `settings` surface — owning only its declared keys inside the user's file, sourced from a fragment — is the sanctioned form and rides this same per-entry engine. See design-06. What stays "ever" is whole-file ownership of a co-authored file, not the word "settings.")
- Dedicated MCP files (`.mcp.json` and friends) keep whole-file ownership. Per-entry ownership generalizes there naturally if a harness starts storing non-MCP settings in them, but there is no urgency and no migration now.
  - Shipped: this deferral was revisited. An ownership audit (with vendor-doc citations) confirmed the four remaining whole-file MCP surfaces have the exact same cohabitation hazard as the original three — `claude mcp add --scope project` writes `.mcp.json`, Cursor's UI writes `.cursor/mcp.json`, Junie's MCP Installation Assistant writes `.junie/mcp/mcp.json`, and VS Code's "MCP: Add Server" writes `.vscode/mcp.json` (which also legitimately carries a top-level `inputs` array and `sandbox` key that whole-file generation would destroy). Per-entry ownership now covers ALL MCP config files: the general machinery here (registry, generic JSONC planner, migration, clean's path denylist, per-surface secrets predicates) extended to the four with no engine changes — only registry rows, the VS Code `servers` container key, and the four surfaces' `ownershipMode: 'owned-entries'` / `buildArtifact: null` flips. No MCP surface uses the whole-file path any longer. Living detail is in the docs linked at the top.
- User-global config (`~/.codex/config.toml`, `~/.claude/settings.json`) stays untouched: project-local only.

## Increments

1. Owned-entry operation kind in the artifact engine + ledger records + doctor/list/clean plumbing. Purely additive: no surface emits owned-entry operations yet, so this merges with zero behavior change, and older readers ignore the new records per the cross-version section. No schemaVersion bump.
2. opencode + Gemini via `jsonc-parser`, with the test matrix below. Migration included. Ships WITH the secrets doctor check and env indirection for these two targets: the ADR's "committing is safe" claim is false without it, so increment 2 is not shippable secrets-last.
3. Vendor `smol-toml`; Codex scanner + invariant + its secrets coverage; or the instructions-mode fallback.

## Test matrix

Every scenario below ships as an e2e/integration test (real files on disk, real generate/doctor/clean runs through the CLI entry points, per `test/` conventions), not unit tests against seams. Each increment lands with its slice of this matrix; an increment without its tests does not merge.

- First generate on a fresh repo (no file) / over an existing user file with settings / over an existing user file with its own MCP servers.
- User edits outside managed entries; inside a managed entry (per-entry decline, siblings update); harness CLI re-serializes the whole file (no divorce).
- `gemini mcp add` cohabitation round-trip: user server survives generate; managed servers survive the harness rewrite.
- Server removed from canonical config; server count to zero; file never deleted.
- Unparseable input file: whole surface declines, zero writes.
- Post-edit invariant violation (injected splicer bug): declined write, file untouched.
- Crash between file write and lock write: next run adopts semantically, no divorce.
- Migration: matching whole-file lock; drifted file with recognizable entries; drifted file with nothing recognizable.
- clean: entries removed, file and user content preserved; old-lock clean behavior documented.
- Touch-time decline (entry edited between plan and apply): write declined AND the lock does not claim the entry.
- Grouped sibling updates: several managed entries in one file update in one write.
- Mixed-lock coexistence: per-entry records (opencode/Gemini) plus legacy whole-file `mcp:codex` record in one lock; union reader neither double-counts nor drops either.
- Old-reader compatibility: an older agentplan against a migrated lock resolves these targets as user-owned and preserves the files.
- `$schema` written at file birth survives later entry updates untouched.
- Secrets doctor check: secret-looking literal inside a managed entry of a git-tracked file errors; env-indirected values pass.
- Codex: untrusted project warning; blocked-key validation; TOML edge cases (multi-line strings containing header-lookalikes, inline tables, dotted keys, user's own `[mcp_servers.foo]`).

## Review provenance

Drafted 2026-07-06 after two adversarial review rounds (fresh Claude Fable 5 and GPT-5.5, independent, repo access). Round 1 reviewed and rejected the settings-surface design; round 2 reviewed the key-level draft and produced the three structural corrections adopted here: per-entry ownership instead of whole-key, semantic proofs instead of byte hashes, and the mandatory post-edit invariant with a real TOML parse. Round 3 (Claude Opus 4.8 and GPT-5.5, independent, ADR-vs-codebase) returned REQUEST CHANGES with a minimal edit set, applied in full: the fictional fail-loud lock guard replaced with the real degrade-to-preserve cross-version behavior, outcome-aware lock writing with per-file grouping, the concrete migration algorithm over unified and legacy lock shapes, secrets moved into the first shippable increment, the `.codex/` sibling-surface reconciliation, and the added test-matrix rows.
