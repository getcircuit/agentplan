---
description: ADR for a nativeFiles surface: agentplan materializes declared harness-native whole files (output styles, statuslines, sandbox configs, harness-specific agents) into shared harness directories with per-file ownership, so they auto-update on generate instead of being hand-copied.
---

# Design 05: Native files

Status: IMPLEMENTED on branch `feat/native-files` (beads tracked task–.7), reviewed per-bead by GPT-5.6-sol, full `yarn check` green. This doc is now the design reference for the shipped surface; `[review]`/`[implemented]` notes record the decisions and their corrections. Shape is explicit `from`/`to` pairs: a config is read by humans far more than the validator runs, so it must read as paths (source → destination) on sight. An earlier mirror-root keyed-map form was rejected for hiding the destination behind an implicit strip-the-key rule. The `from`/`to` shape and registry-based attribution survived five adversarial reviews (GPT-5.5, GPT-5.6-terra, Qwen3.7-max, GLM-5.2, GPT-5.6-sol, all high) plus a blind first-principles pass (Opus 4.8). Every review found the SHAPE sound but the reuse claims overstated; the corrections are folded below and flagged **[review]**. The last pair (GLM + Sol) found two blockers in the newest, previously-unreviewed parts: (1) override-by-declared-`to` missed **cross-layer partial-directory shadowing** (a child file landing inside an inherited dir mapping collides at expansion, not caught by the fold) — now a hard error; (2) an outcome-only ledger cannot provide **both** squatter-protection and crash-recovery (a byte-identical squatter and a pre-lock-crash write are indistinguishable) — now a stated tradeoff with a transition table. They also caught that the archetype listed forbidden owned-entry paths (`.codex/config.toml` et al.) as carryable. Both must-confirm gates the reviews raised are now resolved by the config owner: (1) the justifying consumer is base-config distribution via `extends` along the **curated-vs-barebones** axis (real today) — independent of `example-org/workspace` (a separate agentplan-based root-materializing system, agnostic to that axis) and of whether Shared itself adopts agentplan; the earlier "Shared at workspace root" framing conflated two unrelated systems and is dropped; (2) consumers DO use `extends` for these pairs, so per-entry override + drop is now a v1 requirement (see Override and suppression). Allowlist width is settled: harness dirs only.

## Problem

Some harness-adjacent artifacts are plain whole files with no translation need: a Claude output style, a `statusline.sh`, a `.cursor/sandbox.json`, a Claude-specific agent definition that the portable custom-agent schema deliberately rejects. Design-04's round-one review ruled that a file-drop surface must be earned by "a use case git can't serve." That use case is **base-config distribution via `extends`**: a shared agentplan base config declares a curated native-file set, and downstream configs inherit it — the same already-real mechanism that distributes instructions, skills, and MCP servers today. The alternative is manual copy that goes stale silently; auto-update on `generate` is the point of a materializer.

The axis this surface serves is **curated vs barebones**, not "workspace vs Shared". At Acme, [`example-org/shared`](https://github.com/example-org/shared) is a sibling-launched, harness-agnostic config. `nativeFiles` carries only files beneath a registered harness-owned native root that are not reserved by another surface, such as Claude output-style files, `statusline.sh`, and `.cursor/sandbox.json`. Settings files travel through the settings surface; MCP containers travel through MCP; subagent definitions travel through custom agents. [`example-org/workspace`](https://github.com/example-org/workspace) is an independent consumer that materializes the resulting workspace surfaces.

Because the consumer is `extends`-based, downstream configs must be able to **override** and **drop** individual inherited pairs — a base cannot be all-or-nothing. That capability is part of v1, specified in the config shape below.

These are **native** files: harness-native, deliberately non-portable, copied verbatim. The name states the boundary. This is NOT a settings surface (rejected, design-04 history) and NOT entry ownership (files here have a single author: the config owner). It is whole files, declared as source → destination pairs, owned per-file.

## Decision

A `nativeFiles` surface: the config declares explicit `{ from, to }` pairs. agentplan materializes each as an owned whole-file artifact — one `OwnedArtifact` per resulting file, id `native-file:<toPath>` (a new id namespace; no collision with `mcp:`, `mcp-entries:`, `custom-agent:`, `skill:`, `instructions:`), target directories are shared homes never claimed or pruned wholesale, a user-edited or user-authored file at the target is preserved (ownership re-proven by content hash at write time).

**[review]** The lock ledger must be built from materialization **outcomes** AND the **prior** ledger, not from the plan. The custom-agents planner appends a record _before_ materialization regardless of whether the write declines; reused unchanged, a user-authored `.cursor/sandbox.json` present on first run would be preserved yet still recorded — violating "a user file gets no lock record." But `ownedSkillLedger` (`src/apply.ts:565-579`) alone is also insufficient: it only filters declined _desired_ records and has no prior-ledger input, so it cannot **retain** a prior record when an owned file's update declines on drift. The surface needs an explicit prior-record-aware transition table:

| prior record? | write outcome                                                   | resulting record                                                    |
| ------------- | --------------------------------------------------------------- | ------------------------------------------------------------------- |
| none          | declined (squatter)                                             | none — user file untouched, unclaimed                               |
| none          | applied / unchanged                                             | record desired proof                                                |
| exists        | applied / unchanged                                             | record desired proof                                                |
| exists        | declined (user edited on drift)                                 | **retain** prior record (stays managed-but-drifted; doctor sees it) |
| exists        | removal applied (file gone)                                     | drop record                                                         |
| exists        | removal declined (user edited the file we were about to orphan) | retain prior record                                                 |

**[review]** This exposes a real, unavoidable tradeoff the draft must state, not paper over: an unowned byte-identical squatter and a native file successfully written _just before a crash_ (pre-lock) are **indistinguishable** on rerun — both are "file exists, no prior record." This surface chooses **squatter protection**: the "none + declined → none" row means a pre-lock crash can orphan a freshly created native file (removable manually). Auto-recovering it would require adopting byte-identical files, which would also silently adopt user squatters. Recovering orphans instead needs a write-ahead journal — out of scope for v1, named as the upgrade.

### Config shape

```jsonc
{
  "sources": {
    "files": [
      { "from": "shared/.cursor/", "to": ".cursor/" }, // folder → folder
      {
        "from": "shared/.claude/output-styles/*.md",
        "to": ".claude/output-styles/",
      }, // glob → folder (NOT .claude/agents — a cross-read dir, rejected in v1)
      { "from": "shared/.claude/statusline.sh", "to": ".claude/statusline.sh" }, // file → file
    ],
  },
}
```

Read each line left-to-right: **where the file lives → where it goes**, the `cp`/`rsync` direction. Nothing is derived or hidden. `from` accepts all three of a file, a glob, or a folder; `to` a file or a folder.

- `from`: a literal file path, a glob, or a folder (trailing `/`, copied recursively as `<dir>/**/*`). Resolved against the workspace config root with the existing source-glob machinery. Under `extends`, a base config's entries still resolve against the extending workspace's config root. Content is copied verbatim at generate.
- `to`: root-relative, containment-checked. **Trailing `/` = a directory target; otherwise a file target.** The trailing-`/` = directory convention is symmetric across `from` and `to`.
- A bare `from` that resolves to a directory on disk is a config error with a hint to add the trailing `/` (or a glob) — so "directory" is always spelled explicitly, never inferred silently.
- Under `sources` as `sources.files`. **`sources` means external content pulled from a file on disk** — instructions, skills, custom agents, and these whole files all read their bytes from a source path, so `files` belongs beside them. Top-level is reserved for INLINE declarations and local knobs: `mcp` (server objects declared in the config), `targets`, the `skills` toggle map, and `extends`. (This replaced an earlier "`sources.*` = derived destination, so a declared-destination surface stays top-level" rule; the redefinition is the principle now.) The user-facing key is `sources.files`; the internal concept name stays `native-file` (ownership kind, lock record, id namespace, the `native-*` modules), exactly as `sources.instructions` maps internally to AGENTS.md and bridges.
- No `target` field. Harness identity is derived from the destination path, not declared — see Harness attribution.

### Override and suppression under `extends`

The distribution consumer needs downstream configs to adjust an inherited set, so the resolved pair list is not a naive concat. Entries from base and child concat in merge order (base first), then resolve **by `to` at declaration granularity**:

```jsonc
// base config
"sources": { "files": [
  { "from": "shared/.claude/statusline.sh", "to": ".claude/statusline.sh" },
  { "from": "shared/.cursor/sandbox.json",  "to": ".cursor/sandbox.json" }
] }

// downstream config
"sources": { "files": [
  { "from": "./ci/statusline.sh", "to": ".claude/statusline.sh" },  // repoint: same `to`, own source
  { "to": ".cursor/sandbox.json", "drop": true }                    // drop the inherited sandbox
] }
```

- **Resolution is a single left-to-right fold** over the merge-order entry list, keyed on the exact declared `to`: a repoint sets that binding, a drop deletes it, a later declaration supersedes an earlier one. This is the only rule; it makes the middle-drops-then-inner-re-adds case deterministic.
- **Repoint**: a downstream entry whose declared `to` exactly equals an ancestor's wins (last in the fold). A **same-layer** duplicate `to` is a config error (a genuine mistake).
- **Drop**: a tombstone entry `{ "to": <path>, "drop": true }` removes the binding for that exact declared `to`. If a still-later layer re-declares a real `from` for it, that wins (order decides). An entry has exactly one of `from` or `drop: true`; both, or neither, errors.
- Granularity is the **exact declared `to` string**. **[review]** Override/drop does NOT reach inside a directory mapping: a base `{ to: ".cursor/" }` and a child `{ to: ".cursor/sandbox.json" }` have different declared keys, so the fold leaves both bindings alive — they then collide at expansion. That collision is a **hard error** (see Order of operations), NOT a silent override. To shadow one file inside an inherited `dir → dir` mapping, the child must `drop` the directory declaration and redeclare the subset it wants. This is the earlier "can't drop one file from a directory mapping" ceiling, stated as the enforcement rule.
- **[review]** `mergeLayers` (`src/declared-config.ts:77-92`) flattens per-section arrays and loses layer identity, so it cannot drive this fold. `nativeFiles` is the first surface that does NOT flow through `mergeLayers`/`ConfigLayer`; it needs a layer-tagged entry list (`{layer, entry}[]`) and its own resolver, shared by `generate` AND the UI read path (`resolve-state.ts` also walks `extends` and must report provenance and tolerate a `drop:true` shape). Call this out as a deliberate structural break from the one-merge pattern, proportionate but not free.

### Expansion and mapping (each an owned file after expansion)

An entry expands to zero or more concrete file drops; one `native-file:<expandedToPath>` lock record per resulting file. A folder `from` is treated as `<dir>/**/*` before expansion, so it collapses into the glob cases. The cases:

- **literal `from` + file `to`** → 1:1.
- **literal `from` + dir `to`** → `to/<basename(from)>`.
- **glob (or folder) `from` + dir `to`** → each match maps to `to/<match path relative to the fixed prefix>`. **[review]** The fixed prefix is defined at **segment** granularity: the complete literal path segments before the first segment containing a wildcard (for `foo*/**/*.md` the prefix is the parent of `foo*`, not `foo`; for a folder `from` it is the folder itself). So `shared/.claude/output-styles/**/*.md` (or `shared/.cursor/`) into a dir `to` **mirrors the subtree**, it does not flatten — two same-named files in different source dirs land at distinct targets instead of colliding.
- **glob (or folder) `from` + file `to`** → config error (N sources cannot share one filename; a directory cannot collapse to a single file).

**[review]** Two source-matcher ceilings the existing machinery imposes (`src/source-glob.ts`), both named, not silently inherited: (a) `isGlobPattern` recognizes `*` only — brace alternation (`{a,b}`) is NOT expanded and a `from` relying on it is treated as a literal path (which then matches nothing → the missing-literal error). Documented unsupported; do not spec braces as both "literal" and "error" (an earlier draft did). (b) The walker follows directory symlinks with no cycle detection, so a `loop -> .` recurses infinitely (DoS) and an external symlink escapes the tree. This affects **explicit globs too, not just folder sugar** — both must route through **one native-source walker that rejects symlinked directories everywhere**, not a special case only for the folder form.

Order of operations: `extends` override/drop resolves first (the left-to-right fold by declared `to`, above), yielding the effective entry list; then each entry expands; then validation runs on the **expanded set** — every resulting `to` is checked for containment, allowlist membership (Harness attribution), and reserved-target membership. **[review]** Any duplicate expanded `to` is a **hard error regardless of the layer(s) it came from** — same-layer duplicates and cross-layer partial-directory shadowing alike. Expansion collisions are never resolved by override; only exact-declared-`to` matches are (in the fold, before expansion). A literal `from` naming a missing file is an error (the user named a specific thing); a **glob matching zero files is a warning**, not an error (a valid pattern that currently matches nothing is legitimate — e.g. before the source dir is populated). A tombstone `to` that matches no inherited declaration is a warning (the drop is a no-op — possibly a typo or an already-removed base entry).

Stale removal composes for free: when a glob stops matching a file it previously materialized, that file's lock record is orphaned and the file removed — the same ledger-driven cleanup skills and custom-agents already do. No manual pruning when the source set shrinks.

### Harness attribution (registry, not config)

The hardest constraint — restrict targets to known harness directories (anti-dumping-ground) — is enforced by matching each **expanded `to`** against a registry allowlist of native roots, each carrying an owner. This lives in the agent registry, not the config, which is why there is no `target` field.

**[design-07]** Each native root is an explicit adapter declaration, not a derived fact. A harness lists `{ root }` under `surfaces.nativeFiles`; `defineAgent` supplies its runtime identity and `native-target.ts` derives the gate from the owning agent. This replaced the earlier leading-dot-segment inference and its hardcoded `.github` exception. Copilot declares no native root because `.github` is shared repository infrastructure. The seven roots remain `.opencode`, `.claude`, `.codex`, `.cursor`, `.junie`, `.gemini`, and `.pi`. The declaration is attribution-only: concrete files still come from `sources.files` and are owned per file.

It must model **readers, not just owners** — a native file's harness is not derivable from its path prefix alone:

- `.claude/agents/` is read by Claude **and** Cursor **and** Codex (`src/agents/index.ts` — Cursor auto-loads `.claude/agents` and `.codex/agents` beyond `.cursor/agents`). The existing custom-agent planner already runs reader-aware conflict checks for this class of problem — reuse it.
- Some native files are root-level exact paths, not prefix-derived (a harness config living at the repo root). A prefix-to-harness map cannot classify them; pattern matching can. (Note the specific root-level MCP files `.mcp.json`/`opencode.json` are themselves owned-entry surfaces and forbidden as a `to` — they illustrate the classification problem but are not carryable here.)

Consequences:

- The allowlist is a set of path patterns with `{owner, readers}`, not a prefix map.
- A `to` matching no allowlisted pattern is a **hard error** (fail-loud), consistent with the repo's collision/overlap culture (`src/apply.ts` treats path collisions as planner bugs; `src/source-output-guard.ts` treats read/write overlap as data-loss). No skip-with-report.
- **[implemented]** The per-harness materialization gate (skip `.cursor/…` targets when Cursor is disabled) reads the owner from this registry entry — still zero config fields. `planNativeFiles` receives the same resolved `enabledTargets` set every other surface gates on and excludes any expanded `to` whose attributed `owner` is disabled: it never enters `writes`/`desired`, and any prior lock record for it is orphan-removed under the standard content-hash proof (a user-edited native file is preserved). The earlier "deferred until a real distribution consumer exists" stance is retired — native files were the lone surface not honoring `targets`, and this closes that gap without touching ownership or config shape.
- **[review] Reader attribution is not content-safety.** The registry can name which harnesses _read_ a shared dir, but a native file is opaque bytes — the registry cannot prove a Claude-native `.claude/agents/Explore.md` (with `model`/`permissionMode` fields the portable schema rejects) is valid or safe for Cursor and Codex, which also read `.claude/agents/`. The existing reader-aware check works only because custom agents are _parsed_. So v1 either **excludes cross-read agent directories** (dropping the Explore case until a per-reader format policy exists) or requires the registry entry to assert "readers tolerate the owner's native format." This is an open v1 scoping decision, not something the reader-aware machinery solves for free.
- **Scope: harness dirs only** (settled, all three reviewers agreed). Not widened to "known-safe config dirs." The blast radius of "harness dirs only" is zero — the status quo plus a new surface — while "known-safe" is unbounded until precisely defined, and admits high-risk targets (`.devcontainer/devcontainer.json` runs arbitrary commands on container build; `.vscode/settings.json` reconfigures terminals/formatters). It would also reintroduce the multi-writer whole-file ownership conflict design-04 exists to exclude. A security-grade consumer (hardened sandbox/devcontainer) earns its own design review with a threat model and exact registry patterns establishing a single writer per file — later, not by loosening this allowlist.

### Ownership and lifecycle

- These are agentplan-generated outputs: removal from config removes the file when ownership is proven, and `clean` removes them. `.gitignore` is user-owned and Agentplan does not read or modify it.
- Drift = preserve, per the universal rule. A squatting user file at `to` is never overwritten (no lock record + non-empty path = user's).
- FORBIDDEN targets (hard validation errors, checked at config parse because several are written outside the surface plan): any owned-entry surface path (the seven MCP config files); Agentplan’s generated outputs and meta files — `AGENTS.md`, the config file, the sibling lock and schema, and anything at or under the managed runtime roots (`.agents/skills`) — plus the user-owned `.gitignore`.
- Cross-surface same-path collision is a config error, but **[review]** it splits across two phases, because the collision target is not known at parse time. Reserved static paths (owned-entry surfaces, AGENTS.md, lock, schema, `.gitignore`, `.agents/skills`) are validated at **parse**. A `to` colliding with a `customAgents`-rendered file cannot be — `materializedOutputs` enumerates custom-agent _directories_, not the per-agent _output files_, which are only computed at plan time (`src/materialized-outputs.ts`, `src/custom-agents/runtime-artifacts.ts`). That check runs as a **post-plan preflight disjointness pass** over all assembled surface plans. **[review]** The seam already exists: `generateWorkspace` assembles every surface plan before apply (`src/generate-workspace.ts:415-425`), and `assertSurfacesDisjoint` already compares custom-agent writes at file granularity (`src/apply.ts:379-460`) — no new enumeration is needed. The only defect is timing: that assertion currently runs _after_ AGENTS.md is written. Fix = hoist the disjointness call above the AGENTS.md write and add `nativeFiles` to the pre-lock surface set; keep the existing assertion as a defensive backstop. Same directory as a custom-agent file is fine (file-granular); same file is not.
- Source/output overlap: each `from` routes through the existing materializable-sources guard as a source candidate and each expanded `to` as a dynamic output candidate — rejecting `from`==`to`, a `from` that reads an agentplan-generated file, and a `to` under a generated root, before any source is read.

### Executable bit (from source mode, not config)

`statusline.sh` must land executable. The exec bit is a property of the **source file on disk**, not a config field. `chmod +x shared/.claude/statusline.sh` once, and the bit rides along with the verbatim copy. No `executable: true` field (keeps `to`/`from` plain strings), no chezmoi-style `executable_` filename prefix, no separate exec-path list (split brain). **[review]** The mechanics need more than the current write path, though:

- Record and reconcile only the **executable bits** (`mode & 0o111`), not the full mode — the requirement is "runnable," and copying the source's read/write bits would leak unrelated permission state. The mask correctly excludes setuid/setgid/sticky (0o4000/0o2000/0o1000).
- **[review] Mode publication must be atomic.** `writeAtomic` creates a umask-masked temp file and renames it (`src/write-atomic.ts`). A `chmod` _after_ the rename opens a crash window where correct bytes are published non-executable, and (per the ledger table) no lock lands to trigger repair. So the writer must `chmod` the **temp file before the rename**, carrying desired exec bits on `ArtifactWrite`.
- Mode reconciliation must also run when **content is unchanged**: a byte-identical write short-circuits to `unchanged` before any chmod site (`src/artifacts/materialize.ts`), so a non-exec→exec flip with identical bytes would no-op. On byte-identical content, `chmod` only when the exec bits differ, and report the result as `applied`, not `unchanged`.
- Old-reader behavior, corrected: `native-file` is a new record kind, so an old parser drops the record (`parseOwnedArtifacts` skips unknown kinds, `src/artifacts/ledger.ts:107-140`) — but an old `clean` then counts it as _unaccounted_ and **retains the whole lock as cruft** (`unaccountedCount > 0` ⇒ keep). Files stay safe; the stale lock just persists until a new-enough `clean` runs. This is acceptable (no data loss, self-heals on upgrade) and does not warrant a `schemaVersion` bump — but it is lock-retention-by-unaccounted, not the "degrade-to-preserve" mechanism earlier claimed.
- Ceiling: `git core.fileMode=false` clones lose the source bit, so the copy lands non-exec and doctor reports permanent mode drift. Documented, not blocked.

### Binary sources (v1 ceiling)

**[review]** The artifact write path is text-only: `ArtifactWrite.content` is a `string`, ownership is proven by reading the target as UTF-8 and hashing the string (`src/artifacts/materialize.ts`, `src/validation.ts`). A non-UTF-8 `from` (PNG, font, compiled binary) would be corrupted on read and drift-hashed incorrectly. v1 defines "valid source" as UTF-8-decodable and **rejects a binary source with a fatal decode error during pre-plan source resolution** — NOT at config parse, since which files a glob/folder matches is unknown until expansion. The real Shared set (statusline.sh, JSON, TOML, md) is all text, so text-only is not a crippling limit; but the check must run at read time, per matched file. Byte-faithful copies (Buffer-capable `ArtifactWrite` + byte hashing across write/doctor/clean) are a named upgrade, materially more than "an additive lock field."

### Out of scope (named ceilings, upgrade paths exist)

- Path/variable rendering inside file content (`{workspace}`, `{repo:name}` — the Shared sibling-path problem). v1 copies verbatim; files whose content embeds machine-relative paths are not yet good candidates, and the API gives no signal before shipping such a file.
- Dropping a single file out of an inherited **directory** mapping (`dir → dir`). Override/drop granularity is the declared `to`, so you can repoint or drop the whole directory declaration, not one file within it. Re-declare the subset explicitly if you need finer control.
- Source-≠-target only via restaging is fine; no relocation beyond what `from`/`to` express.
- The settings-entries definition kind (owning keys inside `.claude/settings.json` etc.) — separate work on the owning-a-new-definition-kind recipe.
- Array-element ownership (Shared `permissions` lists) — unsolved by design; possibly never.
- Per-harness materialization gate — **IMPLEMENTED**. Native files honor the shared `targets` gate: a `to` under a disabled harness's root is not written, and a previously-written one is removed when ownership still proves. Settings use the same gate but remove only their proven keys, never the co-authored containing file. A user-edited native file at a now-disabled `to` is preserved by the same content-hash removal proof.
- Remote sources — composes later with the remote-skill-sources design.

## Increments

1. Engine: mode-aware write outcome carrying desired exec bits (`mode & 0o111`), `chmod` on the temp file BEFORE atomic rename, applied on the `unchanged` path too (reporting `applied` when bits differ); a new `native-file` lock record recording that mode; doctor mode-drift detection. One native-source walker (globs + folder sugar) that rejects symlinked directories; UTF-8 decode check per matched file at read time.
2. Ledger: prior-record-aware transition table (retain a prior record on declined update/removal; no record for a declined squatter; drop on applied removal) — NOT `ownedSkillLedger` alone (it has no prior-record input). Document the squatter-protection-over-crash-recovery tradeoff.
3. Registry: native path-pattern allowlist with `{owner, readers}` per pattern; a per-pattern stance on whether readers tolerate the owner's opaque format (or exclude cross-read agent dirs from v1).
4. Config resolution: a layer-tagged `nativeFiles` entry list with its own resolver (NOT `mergeLayers`), shared by generate and `resolve-state.ts`; left-to-right fold by declared `to` (repoint / `drop` tombstone / same-layer duplicate error) BEFORE expansion.
5. The surface: parse/validation (schema + UI autocomplete, `from`-xor-`drop`, bare-dir error), planning, a post-plan preflight disjointness pass hoisted above the AGENTS.md write, apply, and doctor/list/clean rows (repoint shows surviving-`from` provenance).
6. Docs: usage + lifecycle sections; pilot recipe (Shared, carryable subset only) as documentation, not code.

## Test matrix (e2e per scenario, per the design-04 discipline)

Reserved-target rejection per reserved path (checked on the expanded set); `from`==`to` and generated-source overlaps rejected pre-read. Allowlist: `to` outside every allowlisted native pattern rejected; root-level allowlisted target (`.mcp.json`-style path) handled by pattern, not prefix; reader-aware — a `to` in a cross-read dir (`.claude/agents`) attributed to the right owner/reader set. Mapping: literal `from` + file `to` 1:1; literal `from` + dir `to` lands at `to/<basename>`; glob `from` + dir `to` mirrors the subtree (nested source path preserved, not flattened); folder `from` + dir `to` mirrors the whole folder (treated as `<dir>/**`); glob or folder `from` + file `to` rejected; a bare `from` that is a directory on disk rejected with the add-trailing-slash hint; glob matching zero files warns and materializes nothing; a glob that stops matching a previously-written file removes it; two entries expanding to the same `to` rejected; same `from` fanned to two `to`s allowed (independent locks). Ownership: fresh drop (file + parent dirs created, shared dir never claimed); source edit → next generate updates; user squatter at `to` preserved; drift preserve + doctor row; config removal removes the file and prunes nothing shared; clean removes, dry-run parity. Executable: exec bits (`mode & 0o111`) copied to target; **non-exec→exec flip with byte-identical content still chmods** (reconciliation on the unchanged path); full read/write mode NOT leaked; chmod drift detected; old parser drops the `native-file` record and old `clean` retains the lock as unaccounted (no file loss). Ledger outcome: a user-authored squatter at `to` on first run is preserved AND records no `native-file` lock (the outcome-based ledger, not plan-based). Binary/symlink: a binary `from` rejected at parse; a symlinked directory inside a folder `from` rejected (no infinite recursion, no tree escape); a brace-only `from` (`{a,b}.md`) treated as literal (documented). Collisions: cross-surface same-path with a rendered custom-agent rejected in the **post-plan preflight** before any output is written; same directory as a custom-agent file allowed. Missing literal source = config error naming the entry. Extends: a downstream entry with the same declared `to` as a base entry repoints (child source wins, one file materialized); a `{to, drop:true}` tombstone removes an inherited pair (nothing materialized, no lock record); a drop followed by a later re-declare materializes the re-declared source (fold order); a same-layer duplicate `to` errors; a tombstone matching no inherited `to` warns; an entry with both `from` and `drop`, or neither, errors. **Partial-directory shadowing across layers**: a base `dir → dir` mapping and a child `file → file` whose target lands inside it expand to a colliding `to` and **hard-error** (NOT a silent override); the child must `drop` the directory declaration and redeclare the subset. Ledger tradeoff: a user squatter at a fresh `to` records nothing; an owned file the user edited on drift RETAINS its record (doctor sees it); a pre-lock crash on a fresh native file leaves it orphaned (no auto-adopt) — asserted, not recovered.
