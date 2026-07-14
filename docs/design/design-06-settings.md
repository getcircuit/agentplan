---
description: ADR for a settings surface — agentplan owns individual declared keys inside a harness's own (co-authored) config file, sourced from a fragment, so a base config can contribute settings across harnesses without owning the file or clobbering the user's keys.
---

# Design 06: Settings

Status: IMPLEMENTED on `feat/native-files` (unpushed). Reviewed first by GPT-5.6-sol (high + medium), then hardened through a multi-model committee (sol/terra/luna/opus via Pi) across the build. Findings are folded in and flagged **[review]**. This is the third member of the co-authored family (after `mcp`), and it generalizes design-04's per-entry ownership from "MCP server entries" to "any declared key." The surface was later made fully adapter-owned and derived, see [design-07](design-07-adapter-owned-surfaces.md); an independent panel affirmed keeping `mcp` and `settings` as distinct kinds. User-facing docs: [usage.md#sourcessettings](../usage.md#sourcessettings). Note: some shapes below were refined in code (e.g. the per-key tombstone is `{ to, drop: [...] }`, where `drop` carries the keys to drop and never coexists with `keys`); the shipped behavior and usage.md are authoritative where they differ.

## Problem

A harness's own config file — Claude Code's `.claude/settings.json`, Codex's `.codex/config.toml`, `opencode.json`, `.gemini/settings.json`, VS Code's `.vscode/settings.json` — is **co-authored**: the user writes their keys, and a shared base (the Shared pilot) wants to contribute a few — an output style, a statusline command, a model default, a sandbox policy. Neither existing surface serves this:

- `files` (whole-file, single-author) would own the entire settings file — clobbering the user's keys, or divorcing the whole file the moment they edit it. That is the exact whole-file ownership design-04 rejected ("never own the container").
- `mcp` owns entries under one key (`mcpServers.<name>`); it does not own arbitrary top-level keys.

This is not a new ownership model. It is design-04's per-entry ownership with the **unit widened from "a server entry" to "a top-level key."** design-04's "no settings surface, ever" retired _whole-file_ settings ownership; this per-key surface is the form that decision pointed at, and is reconciled there.

## Decision

A `sources.settings` surface: the config declares `{ from, to }` entries. agentplan reads the source fragment's top-level keys and writes them into the user-owned target config file, owning **only those keys** — per-key hash, drift-preserve, removal — via the shipped owned-entry engine. Every other key in the target is the user's and is never touched. An optional `keys` array narrows ownership to a subset of the fragment.

This is **cross-harness by construction**, not Claude-anything: `to` may be any harness's config file, JSON or TOML, and the per-harness specifics (format, path, reserved keys, gate) come from the harness adapter, not from this surface.

### Config shape

```jsonc
"sources": {
  "settings": [
    { "from": "shared/.claude/settings.keys.json", "to": ".claude/settings.json" },
    { "from": "shared/.codex/config.keys.toml",    "to": ".codex/config.toml" },
    { "from": "shared/opencode.keys.json",         "to": "opencode.json", "keys": ["theme"] }
  ]
}
```

- Lives under `sources`, beside `sources.instructions`/`skills`/`customAgents`/`files`. **`sources` = external content pulled from a file on disk** (a settings fragment has a `from` — it is external content), regardless of how the output is owned. Top-level is reserved for INLINE declarations and local knobs: `mcp` (server objects declared in `agentplan.jsonc`), `targets`, the `skills` toggle map. Ownership mode (whole-file vs per-key) is an orthogonal per-surface property, documented on each surface, NOT the namespace organizer. (This replaced an earlier "derived-vs-declared destination" rule; see design-05 for the redefinition.)
- `from`: a source file (a curated fragment holding the keys to distribute), resolved against the config root like every other source; content read at generate.
- `to`: the co-authored target config file. Its harness (and thus format/path/reserved-keys/gate) is resolved from the registry.
- **`keys`: OPTIONAL; the default is own-all.** An entry with no `keys` owns EVERY top-level key present in the fragment (inherit the fragment as-is). This is the common case: the `from` file is a curated fragment authored to be distributed, so its top-level keys ARE the set to own, and requiring `keys` made you state that twice. An OPTIONAL `keys` array narrows ownership to a subset of the fragment. The footgun the earlier required-`keys` rule guarded against (point `from` at a full settings file and silently own its `permissions` or adopt keys the user already wrote) is caught by the per-key guards below: a reserved key (the MCP block) is hard-rejected, and an array-valued key like `permissions` is MERGED by element rather than owned whole (see [design-08](design-08-array-element-merge.md)), so own-all keeps the user's array elements instead of clobbering them. `keys` is materialize-only (valid only alongside `from`); a tombstone names the keys to drop in `drop`, never in `keys`.

### Ownership — the shipped engine, unit = key

Reuses design-04's owned-entry machinery, generalized:

- agentplan writes `to[key] = source[key]` for each declared key and records a **per-key hash** (the analogue of a per-server-entry hash).
- A user edit to an owned key → hash mismatch → **drift-preserve**: divorce that one key, warn; agentplan stops updating it until reconciled. Other keys unaffected.
- Dropping an entry or a key → that key is removed from `to`, ownership-proven (the value still matches the recorded hash); the user's keys stay.
- A user-authored key with the same name present before agentplan first owns it (a squatter) is preserved, unclaimed — the owned-entry decline path.
- JSON **and** TOML both work — the design-04 TOML splicer already edits `.codex/config.toml` in place. YAML if a harness ever needs it.

### Composition and inheritance — the design-05 fold, at key granularity

**[review]** This surface exists _for_ base-config distribution via `extends`, so it needs the same override/drop/dedup story design-05 built for files — one level down. Ownership identity is the pair **`(to, key)`**. The key set for a materializing entry is DISCOVERED from the fragment when `keys` is omitted, and DECLARED when `keys` is present; either way the fold operates on `(to, key)` pairs:

- **Disjoint fragments into one file** are allowed and merge: a base owns `.claude/settings.json` `outputStyle`; a child owns `.claude/settings.json` `statusLine` — both land, both owned.
- **Same-layer duplicate `(to, key)`** is a config error (two entries claiming one key in one layer is a mistake).
- **Cross-layer duplicate `(to, key)`** is an intentional override: the downstream entry's source wins.
- **Per-key tombstone** drops the named inherited keys without dropping the whole target: `{ to, drop: ["statusLine"] }`, so a child can stop inheriting `statusLine` while keeping `outputStyle`. The tombstone carries its targets in `drop`: `drop` is the list of inherited keys to drop, and never coexists with `keys` (there is no drop-all form). `keys` narrows OWNING and is materialize-only.

### Riding the harness adapters

The surface is thin; the per-harness knowledge lives in the registry adapter, resolved from `to`:

1. **format** — JSON or TOML (or YAML later); picks the splicer.
2. **target path** — validation that `to` is that harness's known config file.
3. **reserved keys** — keys another surface owns or the user must keep: the `mcp`/`mcpServers`/`mcp_servers` block (owned by `mcp`), VS Code's `inputs`. A `settings` entry targeting a reserved key is a **hard error** — no double-owner.
4. **the gate** — an entry whose `to` belongs to a harness disabled in `targets` has its owned keys **removed**, proof-checked: the keys agentplan owns are spliced out and the claim dropped, but the file's other keys and any user-edited owned key (a removal declined by the per-key proof) are preserved. The same disable lifecycle every surface honors — MCP and native files remove what they own on disable too.

### Relationship to the other surfaces

Three families, each named for its domain, engine hidden:

Placement follows the `sources` rule (external content pulled from disk) — NOT ownership. Ownership is the orthogonal column:

| surface            | placement          | owns                         | authorship    |
| ------------------ | ------------------ | ---------------------------- | ------------- |
| `sources.files`    | under `sources`    | the whole file               | single-author |
| `sources.settings` | under `sources`    | declared top-level keys      | co-authored   |
| `mcp`              | top-level (inline) | server entries under one key | co-authored   |

`files` and `settings` both sit under `sources` because both pull external content from a file; `mcp` is top-level because its servers are declared inline. That two of these are co-authored and one single-author is an ownership fact carried per-surface, not a placement rule.

`mcp` and `settings` **share the executor, not the surface**. **[review]** Do NOT fold `mcp` into `settings`: `mcp` carries canonical server definitions, per-harness server mapping, env-reference secret rules, and nested (per-server) ownership that a generic key-owner would lose. The repo's own "a new definition kind gets its own registry and vocabulary" rule applies — same engine underneath, separate public surface.

## Out of scope (named ceilings)

- **[review, superseded] Non-scalar keys.** This originally proposed a v1 stance of REJECT arrays: owning a top-level key owns its _whole value_ (fine for a scalar `model` or a wholly-authored object `statusLine`), while a co-authored array (Claude's `permissions`) had "no stable sub-identity" and was refused. [design-08](design-08-array-element-merge.md) supersedes that: a content hash IS a working element identity, so an array-containing key now MERGES by element (owning what agentplan wrote, keeping the user's, declining on unproven ownership) instead of being rejected. A scalar or a whole object with no array inside still rides this whole-value path unchanged.
- Deep-path ownership (`statusLine.command` rather than `statusLine`) — a natural extension, deferred; top-level keys only in v1.
- Remote sources — composes later with the remote-source design.

## Increments

1. Registry: mark each harness's config file as a `settings` target with its format, reserved-key set, and gate — reusing the owned-entry surface registry.
2. Engine: per-key read/splice/hash reusing the owned-entry executor (JSON + TOML), generalized from the server-entry shape to a declared-key shape.
3. Resolution: `(to, key)`-keyed fold across `extends` layers (override / drop tombstone / same-layer-duplicate error), mirroring design-05's file fold.
4. The surface: parse/validate (`keys` optional with own-all default, keys-xor-drop with `drop` carrying the keys to drop, reserved-key rejection; array-containing keys route to the [design-08](design-08-array-element-merge.md) element merge), plan, apply (post-execution ledger like `mcp`), doctor/list/clean rows, gitignore is N/A (these files are the user's, not gitignored).
5. Docs: usage + lifecycle; pilot recipe (Shared settings fragments across claude/codex/opencode).

## Test matrix (e2e per scenario)

Own a scalar key (JSON) and a TOML key; user's other keys untouched; user edit to an owned key drift-preserves that key only; drop an entry removes its keys, keeps the user's; squatter key preserved. Reserved-key rejection (targeting the `mcp` block errors). Cross-harness: the same shape owns keys in `.claude/settings.json`, `.codex/config.toml`, `opencode.json`. Gate: a disabled harness's owned keys are removed (proof-checked, so a user-edited key is preserved), the same disable lifecycle every surface honors. Composition: base + child own disjoint keys of one file (both land); same-layer duplicate `(to,key)` errors; cross-layer duplicate overrides; per-key tombstone drops one inherited key, keeps the sibling. Non-scalar: owning a whole object key (no array inside) works; a key whose value contains an array merges by element per [design-08](design-08-array-element-merge.md). Own-all: an entry with no `keys` owns exactly the fragment's top-level keys; an explicit `keys` array narrows to a subset; a tombstone names its keys in `drop`, an empty `drop` is an error, and carrying both `keys` and `drop` is an error.
