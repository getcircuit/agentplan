---
description: Design spec for remote skill sources from GitHub. Lets an agentplan.jsonc declare a `github:owner/repo[/subpath][@ref]` skill source that agentplan resolves to a commit SHA, fetches through the gh CLI, caches under the data-home, lock-pins, and then flows through the same preference cascade, proxy rendering, and non-clobber ownership as a local skill. Covers syntax, resolution, cache, lock, network discipline, staleness/update, the vercel-skills migration, and the ordered increments.
---

# Remote Skill Sources (GitHub)

**Status:** design spec. Nothing here is implemented yet. This is the contract the increments in [§9](#9-increment-plan) build against.

## Problem

Today a skill source is a local directory. `sources.skills` is a `SourceBucket { global: string[]; scoped: string[] }` (`src/declared-config.ts:19`), and every entry is resolved on disk by `resolveSourcePath` (`src/skills/skill-helpers.ts:193`): it `expandHome`s a leading `~`, `path.resolve`s against `ctx.rootDir`, optionally expands one glob segment, and returns existing, non-symlink directories. A skill that many repos want (the Acme "vercel-skills" set) has to be **vendored** — copied into each repo and committed — because there is no way to point at a package that lives somewhere else.

Vendoring couples every consuming repo to a copy: updates are N manual syncs, drift is invisible, and the copies bloat each repo's diff. This feature lets a config declare a skill package that lives on GitHub and have agentplan resolve, fetch, cache, lock, and use it — so one upstream package is shared across repos with a pinned, reproducible SHA.

The hard invariants this must not break:

- **Zero new runtime dependency.** Fetching reuses the `gh` CLI already assumed present for releases (`src/update/gh-release.ts`, `src/update/release.ts`). No npm package, no bundled HTTP client.
- **Offline `generate` when the cache is warm and the ref is pinned.** `generate` today reads only the filesystem; it must stay that way. Network access is an explicit, separate step.
- **Non-clobber ownership.** A remote skill is materialized through the exact same runtime planner (`src/skills/runtime-artifacts.ts`) as a local one: it links or proxies under `.agents/skills/`, proves ownership by content hash / link target, and never takes over a user directory.

---

## 1. Source syntax

### Grammar

A remote source is a single string in `sources.skills`, distinguished from a local path by the `github:` scheme prefix:

```
github:<owner>/<repo>[/<subpath>][@<ref>]
```

- `owner` — GitHub org or user. Required. `[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?`.
- `repo` — repository name. Required. `[A-Za-z0-9._-]+`.
- `subpath` — optional path within the repo to the skill package **or** to a directory that contains skill packages. When omitted, the repo root is the search root. `listSkillDirectories` (`src/skills/skill-helpers.ts:142`) walks it exactly as it walks a local source root: it descends until it finds a `SKILL.md`, so a subpath may point at one package or at a tree of them.
- `ref` — optional branch, tag, or commit SHA after `@`. When omitted, the repository's **default branch** is used. A ref is a _request_; resolution ([§2](#2-resolution--fetch)) pins it to a concrete SHA.

The `github:` prefix is the sole discriminant. A string that starts with `github:` is a remote source; anything else stays a local path and goes through `resolveSourcePath` unchanged. `github:` is not a valid local path prefix today, and `expandHome`/`path.resolve` never produce it, so there is no ambiguity and no need to reserve a sigil.

`subpath` segments and `ref` are validated at parse time: no `..` segment (mirrors `isContainedRelativePath` in `src/artifacts/ledger.ts:36` and the tar-name check in `src/update/tar-safety.ts:39`), no leading `/`, no backslashes. An invalid remote source string is a `config-shape-*` error ([§1 schema](#config-schema-additions)), not a silent drop.

### Which bucket

Remote sources are declared in the **existing `global` and `scoped` buckets**, not a new one. The bucket already means "exposure" — `global` links directly and keeps the skill's own name; `scoped` namespaces per repo and renders a proxy (`SourceExposure` in `src/skills/skill-helpers.ts:19`, and `discoverSourceSkills` iterates `global` then `scoped` in `src/skills/generate-skills.ts:342`). A remote skill needs the same choice, so it reuses the same buckets. See the open decision in [§10](#10-open-questions--decisions-for-the-maintainer) on the default exposure and the namespace a remote skill takes.

The `SourceBucket` type in `src/declared-config.ts:19` does not change — a `github:` string is just another `string` in `global` or `scoped`. `configLayer` (`src/declared-config.ts:59`) and `mergeLayers` (`src/declared-config.ts:77`) already concatenate these arrays across the `extends` chain, so a remote source inherits and merges with no change to the declared-config reader.

### Examples

```jsonc
// agentplan.jsonc — a shared package on the default branch, pinned at resolve time
{
  "extends": ".acme-workspace/agentplan.base.json",
  "sources": {
    "skills": {
      "global": [
        "knowledge/skills", // local, unchanged
        "github:example-org/vercel-skills@v3", // remote, tag ref
      ],
      "scoped": [
        "github:example-org/acme-skills/frontend", // remote subpath, default branch
      ],
    },
  },
  "skills": {
    "*": "disabled",
    "vercel-react-best-practices": "enabled", // same preference keys as local
  },
}
```

```jsonc
// A single skill package pinned to an exact commit (fully reproducible with no resolve needed)
"github:example-org/vercel-skills/skills/motion@8f4c2a1e0b9d3f6a7c5e1b2d4f6a8c0e2f4a6b8c"
```

### Config-schema additions

Two touch points, both already the seam for skill-source validation:

1. **`src/config-shape.ts` — `validateStringArray` under `sources.skills`.** The `config-shape-sources-skills` check (`src/config-shape.ts:125`) today only asserts each entry is a `string`. Extend it to also parse `github:`-prefixed strings and emit a new `config-shape-sources-skills-remote` diagnostic (via `diagError`) when the grammar is malformed (missing owner/repo, `..` segment, empty ref). Plain local strings are untouched.
2. **`src/skills/generate-skills.ts` schema builder.** `buildSkillsSchemaProperty` (`src/skills/generate-skills.ts:1071`) already describes the `skills` preference object for editor autocomplete; the `sources.skills.*` arrays are described by the JSON Schema `agentplan.schema.json` items. Add a `pattern`/`description` to the source-array items schema documenting the `github:` form so editors surface it. `skillPreferenceKeyPatternSource` (`src/user-config-contract.ts:28`) is unaffected — remote skills use the **same public preference keys** as local ones ([§6](#6-integration)), so no preference-key grammar changes.

No new top-level config key, so `userConfigAllowedKeys` (`src/user-config-contract.ts:8`) is unchanged.

---

## 2. Resolution & fetch

Resolution turns a `github:` source into a concrete, cached, on-disk skill-package directory that the rest of the pipeline treats as local. It happens **only** during an explicit resolve/update step ([§5](#5-network-discipline)), never during `generate`.

### Ref → SHA

A `ref` (branch/tag/SHA) is pinned to a concrete commit SHA before anything is fetched, so the cache and lock key on an immutable identity. Reuse the `gh`-shelling pattern in `src/update/release.ts:45` (`spawnSync('gh', args, { encoding: 'utf8' })` with a `runGh` seam for tests):

```
gh api repos/<owner>/<repo>/commits/<ref> --jq .sha
```

`gh api` resolves a branch, tag, or short/long SHA to the full 40-char commit SHA in one call, carries the user's `gh` auth (so private repos work with no extra config), and returns a clean nonzero status + stderr on failure. A ref that is already a full SHA still round-trips through this call so an invalid/nonexistent SHA is caught at resolve time rather than at fetch time. When the source omits `@ref`, resolve the default branch first (`gh api repos/<owner>/<repo> --jq .default_branch`) then its head SHA — or collapse to `.../commits/HEAD` which follows the default branch.

### Fetch

With the SHA known, fetch the package tree. **Recommended: `gh api` tarball, streamed and extracted like a release asset.**

```
gh api repos/<owner>/<repo>/tarball/<sha>    # → gzipped tar of the repo at that commit, on stdout
```

Stream stdout to disk exactly as `downloadGhReleaseAsset` (`src/update/gh-release.ts:21`) streams `gh release download -O -`, then extract with the **existing tar-safety guard** (`src/update/tar-safety.ts` — `assertSafeTarEntries` on `tar -tzf` names and `tar -tvf` types) before writing any file. The GitHub tarball wraps everything in a single top-level `<owner>-<repo>-<sha7>/` directory; strip that one leading component (or generalize the `package/`-root assertion in `checkTarEntries` to "one stable top-level dir") and, when a `subpath` is set, keep only entries under it.

Why the tarball and not the alternatives:

- **`gh repo clone --depth 1`** pulls `.git`, needs a working `git`, and leaves a repo we do not want; it is heavier and its output is not a reviewable static artifact.
- **`git fetch`** has the same `.git` baggage and adds a second required binary. `gh` is already the one assumed tool.
- **Per-file `gh api .../contents/<path>`** means one request per file and manual tree-walking; the tarball gets the whole `SKILL.md` + `references/` subtree in one request and reuses the streaming + tar-safety code verbatim.

The tarball path adds **zero new runtime dependency**: `gh` and system `tar` are already used by the update path.

### Package validation

After extraction, the fetched directory is validated as a real skill package by the **same** rules a local package faces — do not add a parallel validator:

- The search root must contain at least one `SKILL.md` reachable by `listSkillDirectories` (`src/skills/skill-helpers.ts:142`).
- Each discovered `SKILL.md` must pass `generationSkillIssues` (`src/skills/generate-skills.ts:504`): a valid frontmatter `name` matching `skillNamePattern`, a `description`, and a non-empty body. A package that fails this produces the existing `skill-invalid-frontmatter` warning and is skipped, identically to a local one.
- Reserved instruction files are checked by the existing `reservedInstructionFilesInPackage` (`src/skills/reserved-files.ts`).

A remote fetch that lands zero valid packages is a resolve-time error (the user pointed at the wrong repo/subpath/ref), reported before the lock is written.

### Error taxonomy

Resolve/fetch surfaces errors through the existing `Diagnostic` channel (or the `UserFacingError` in `src/skills/generate-skills.ts:251` for the CLI), each with an actionable `fix`:

| Case                          | Signal                                                           | Message shape                                                                                                                       |
| ----------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Ref/repo not found            | `gh api` nonzero, stderr `Not Found`                             | `remote-skill-ref-not-found` — "ref `<ref>` not found in `<owner>/<repo>`"                                                          |
| Not authenticated / no access | `gh` nonzero, stderr auth text                                   | `remote-skill-auth` — reuse the release message pattern: "Run: `gh auth status --hostname github.com`" (`src/update/release.ts:87`) |
| Rate limited                  | `gh api` nonzero, stderr `rate limit` / HTTP 403                 | `remote-skill-rate-limited` — "GitHub API rate limit hit; retry later or authenticate `gh`"                                         |
| Unsafe archive                | `assertSafeTarEntries` throws                                    | `remote-skill-unsafe-archive` — names the offending entry (existing message)                                                        |
| No valid package              | zero `SKILL.md` after fetch, or all fail `generationSkillIssues` | `remote-skill-no-package` — "no valid skill package found under `<subpath>`"                                                        |
| `gh` missing                  | `spawn` `ENOENT`                                                 | `remote-skill-gh-missing` — "the GitHub CLI (`gh`) is required to fetch remote skills"                                              |

---

## 3. Cache

Fetched skills live **outside the repo**, under the agentplan data-home, so a warm cache makes `generate` offline and the repo never commits a fetched copy.

### Location

Root at `resolveAgentplanDataRoot()` (`src/install/app-paths.ts:44`) — `<userDataRoot>/agentplan`, honoring `AGENTPLAN_DATA_HOME` / `XDG_DATA_HOME`, macOS `~/Library/Application Support` else `~/.local/share`, with the win32 guard (`assertSupportedPlatform`, `src/install/app-paths.ts:15`) already applied. Add a `resolveAgentplanSkillCacheRoot()` sibling returning `<agentplanDataRoot>/skill-cache`.

The cache is **user-global, not per-repo** — the whole point is sharing one fetched copy across repos. It is not under `.agentplan/` in the repo, so it is never committed and never gitignored per-repo. (An alternative repo-local `.agentplan/cache/` is possible but re-fetches per checkout and pollutes the repo; see [§10](#10-open-questions--decisions-for-the-maintainer).)

### Layout

Keyed by host / owner / repo / **full commit SHA** — the SHA makes each entry immutable and content-addressable:

```
<agentplanDataRoot>/skill-cache/
  github.com/
    example-org/
      vercel-skills/
        8f4c2a1e0b9d3f6a7c5e1b2d4f6a8c0e2f4a6b8c/   ← full repo tree at that commit
          skills/
            vercel-react-best-practices/
              SKILL.md
              references/...
```

The `subpath` is **not** part of the cache key — the whole repo tree at that SHA is cached once, and different `subpath`s of the same commit resolve into the one cached tree. `host` is fixed to `github.com` for the `github:` scheme (a future `https:`/GHE scheme would key by its host).

### Why this keeps `generate` offline

Because the key is the resolved SHA and the lock pins that SHA ([§4](#4-lock)), `generate` can compute the exact cache directory for every remote source **from the lock alone**, with no network call:

1. Read the resolved SHA + subpath for each `github:` source from the lock.
2. Compute `<skill-cache>/github.com/<owner>/<repo>/<sha>/<subpath>`.
3. If that directory exists, hand it to `discoverSourceSkills` (`src/skills/generate-skills.ts:330`) exactly as a resolved local dir — the rest of the pipeline is byte-for-byte the local path.
4. If it is **absent** (cold cache, e.g. a fresh clone or a teammate who never resolved), `generate` does **not** fetch. It emits a diagnostic — `remote-skill-cache-miss`, "run `agentplan skills resolve`" — and skips that source, mirroring how a missing local source dir is skipped by `resolveSourcePath` returning `[]`. This preserves the offline invariant absolutely: a cold cache degrades to "skill not present," never to a silent network fetch mid-generate.

---

## 4. Lock

The resolved commit SHA is recorded in the lock so a warm-cache `generate` is fully reproducible and a teammate can rehydrate the exact same tree.

### Where it goes

The lock already carries an opaque `skills?: unknown` section (`src/lock.ts:35`) owned by the skills subsystem and merged by the CLI (`src/apply.ts:231`, `...(skillOutputs ? { skills: skillOutputs.lock } : {})`). The per-skill lock entry is `SkillLockEntry` (`src/skills/generate-skills.ts:139`): `name`, `namespace`, `source`, `sourcePath`, `enabled`, `materialization`, etc. Two things are added, both inside the skills-owned section, so the top-level `Lock` shape (`src/lock.ts:18`) and `schemaVersion: 1` do **not** change:

1. **A remote-sources resolution table** — a new sibling array in the skills lock section, `remoteSources`, recording each `github:` source's pinned identity:

   ```jsonc
   "skills": {
     "remoteSources": [
       {
         "source": "github:example-org/vercel-skills@v3",  // the verbatim config string
         "host": "github.com",
         "owner": "getcircuit",
         "repo": "vercel-skills",
         "subpath": "",
         "ref": "v3",                                      // the requested ref (or null)
         "sha": "8f4c2a1e0b9d3f6a7c5e1b2d4f6a8c0e2f4a6b8c",// the resolved commit (the pin)
         "resolvedAt": "2026-07-01T00:00:00Z"              // when it was pinned (for staleness)
       }
     ],
     "skills": [ /* the existing SkillLockEntry[] */ ]
   }
   ```

   `generate` reads `remoteSources` to compute cache dirs offline ([§3](#3-cache)); `resolve`/`update` are the only writers of `sha`.

2. **Per-skill provenance on `SkillLockEntry`.** A remote-discovered skill's `sourcePath` today would be a path _inside the user cache_, which is not root-relative and would fail the runtime artifact model (paths must stay inside the repo — `isContainedRelativePath`, `src/artifacts/ledger.ts:36`). Instead, a remote skill's `source` retains its `github:` identity and the entry gains an optional `remote?: { sha: string; subpath: string }` marker. The **materialized** artifact under `.agents/skills/` is still root-relative and owned normally ([§6](#6-integration)); only the _provenance_ points at the cache.

### Ownership model fit

The unified `artifacts` ledger (`src/lock.ts:30`, `OwnedArtifact` in `src/artifacts/ledger.ts:26`) is untouched. A remote skill's runtime artifact is the same `symlink` (global) or `file` (scoped proxy `SKILL.md`) it would be for a local skill, proven by `linkTarget` or `contentHash`. The cache lives outside the repo, so it is never a ledger artifact — the ledger only ever records paths inside the repo. See [§6](#6-integration) and the global-exposure symlink note there.

### schemaVersion & migration

**No `schemaVersion` bump.** The additions live entirely inside the skills-owned `skills?: unknown` blob, which is already opaque to the top-level lock reader. An old lock (no `remoteSources`, entries with no `remote` marker) is a lock with zero remote sources — every reader treats a missing `remoteSources` as `[]` and a missing `remote` marker as "local," which is exactly correct. There is no migration to run: a config that adds its first `github:` source simply grows a `remoteSources` array on the next `resolve`. This matches the project's forward/legacy-tolerant stance (`src/config-shape.ts:33` doc comment; `mcp` key note in `src/user-config-contract.ts:1`).

---

## 5. Network discipline

**Hard rule: `generate` never touches the network.** Whether invoked as `agentplan generate`, `agentplan skills generate`, or via `session-start`, generate reads only the filesystem — config, lock, and the warm skill-cache. It computes cache dirs from the lock's pinned SHAs ([§3](#3-cache)) and, on a cache miss, emits a diagnostic and skips — it does **not** fetch. This preserves the property that `session-start` auto-running agentplan is a pure, offline, deterministic local operation.

Fetching and re-pinning are **explicit commands** the user runs deliberately:

- **`agentplan skills resolve`** — for every `github:` source in the config, resolve its ref → SHA, fetch+cache any SHA not already cached, validate the packages, and write/update the `remoteSources` table in the lock. Idempotent: a source already pinned to a still-valid SHA whose cache is warm does nothing. This is the command a teammate runs after a fresh clone to rehydrate the cache from the already-pinned SHAs. **Add `resolve` to `SKILLS_SUBCOMMANDS`** (`src/cli/commands/skills.ts:177`) in the `skills-runtime` group, next to `generate`.
- **`agentplan skills update [<source-pattern>]`** — re-resolve refs to their _current_ head SHA (advancing the pin), fetch, validate, rewrite `remoteSources`. This is the deliberate "take the newer version" action. Optional pattern narrows it to one owner/repo. Also a new subcommand.

`resolve` implicitly runs a `generate` afterward (or prints "run generate") so the newly cached tree is materialized. `generate` on its own assumes the lock's pins are authoritative and the cache is the user's responsibility to warm via `resolve`.

Test seam: both commands take the `runGh` injection seam already established in `src/update/release.ts:23`, so resolution/fetch is tested with no real network and no real `gh`.

---

## 6. Integration

A resolved remote skill is **indistinguishable downstream** from a local one. The whole design funnels a `github:` source into a resolved on-disk directory, then hands that directory to the existing pipeline:

1. **Discovery.** `discoverSourceSkills` (`src/skills/generate-skills.ts:330`) iterates the `global` then `scoped` buckets and calls `resolveSourcePath` per entry. A remote source resolves (offline, from the lock's SHA) to `<skill-cache>/.../<sha>/<subpath>`; that absolute dir is fed into the same `sourceOwner` (`src/skills/skill-helpers.ts:323`) + `listSkillDirectories` loop as a local resolved dir. The one change is _where_ the resolved dir comes from (cache lookup vs `resolveSourcePath`), not what happens to it after.
2. **Preference cascade.** Remote skills use the **same public preference keys** — `bestPolicyMatch` (`src/skills/skill-helpers.ts:602`), `classifyPreferenceKey`, and the `RULE_KIND_TIER` cascade (`src/skills/skill-helpers.ts:512`) run on `entry.publicName`, `namespace`, `skillsets`, and source keys derived from the resolved dir. A `github:` skill named `vercel-react-best-practices` answers to `vercel-react-best-practices`, `<namespace>:vercel-react-best-practices`, `source:<namespace>/...`, `*`, and any `skillset:` it declares, identically to a local skill.
3. **Proxy rendering & exposure.** `global` → linked directly (keeps its own name); `scoped` → namespaced public name via `publicNameForFolderScopedSkill` (`src/skills/skill-helpers.ts:306`) and a generated proxy `SKILL.md` via `generatedProxySkillFile`. `desiredRuntimeEntry` (`src/skills/generate-skills.ts:994`) builds the `DesiredSkillRuntimeEntry` with no remote-awareness.
4. **Non-clobber ownership.** `planSkillRuntimeArtifacts` (`src/skills/runtime-artifacts.ts:71`) classifies the runtime path and only writes what it can prove it owns (`classifyRuntimeDir`, `proxyRemovalProof`, `managedLinkTargets`). A remote skill's runtime artifact is owned by `contentHash` (proxy) or `linkTarget` (link) exactly like a local one; a user directory at the same name is preserved.
5. **List / doctor.** `list-skills.ts` and `doctor-skills.ts` read the lock's `SkillLockEntry[]` and re-prove runtime health. They work unchanged for the _runtime_ artifact. The only remote-specific addition is staleness ([§7](#7-staleness--update)).

**One integration seam — the global-exposure symlink.** For `global` exposure a local skill is _symlinked_ into `.agents/skills/` pointing at its source dir (`desiredRuntimeEntry`, `materialization: 'linked'`). A remote skill's source dir is in the user-global cache, **outside the repo**. A committed symlink into `~/Library/Application Support/...` is machine-specific and breaks for teammates. Two clean options, decided in [§10](#10-open-questions--decisions-for-the-maintainer):

- **(a) Force remote skills to proxy (recommended default).** Treat every remote skill as `scoped`/proxied so its runtime artifact is a generated `SKILL.md` (root-relative, content-hash-owned, portable) that references the cache path — same shape as a scoped local skill, no cross-machine symlink. `global` remote sources are materialized as proxies even though declared global. Simplest, fully portable.
- **(b) Copy the package into the runtime.** Materialize a remote global skill by copying files into `.agents/skills/<name>/` under a managed marker. Portable but reintroduces committed copies (the thing we are removing) and needs a content-hash ownership variant for a whole tree.

Recommendation: **(a)** — proxy remote skills. It reuses the proxy ownership model wholesale and keeps `.agents/skills/` free of machine-specific links, at the cost that a remote global skill's runtime entry is a proxy rather than a direct link (a harness-invisible difference, since the proxy `SKILL.md` carries the same frontmatter).

---

## 7. Staleness & update

Users see a newer upstream ref exists and update the pin deliberately.

- **`resolve` does not advance a pin.** It only fills a missing SHA or rehydrates a cold cache for an already-pinned SHA. So a routine `resolve`/`generate` never silently moves to a newer commit.
- **Staleness is a doctor note.** `doctor-skills.ts` (and `list-skills.ts`'s `syncProblems`, `src/skills/list-skills.ts:284`) already classify drift with a `SkillProblemCode` (`external-staleness` | `error`, `src/skills/list-skills.ts:43`). Add a network-free note first: if the config's requested `ref` is a **moving** ref (branch or `HEAD`, not a tag or SHA) and `remoteSources[].resolvedAt` is older than a threshold, doctor emits a `remote-skill-possibly-stale` note suggesting `agentplan skills update`. This is offline — it only reads the lock. An **online** freshness check (compare pinned SHA to current head via `gh api`) belongs to an explicit `agentplan skills update --check` flag, never to plain doctor, so doctor stays offline.
- **`agentplan skills update [<pattern>]`** ([§5](#5-network-discipline)) is the explicit advance: re-resolve the ref to its current head SHA, fetch+cache, rewrite `remoteSources`, then generate. A source pinned by exact SHA in the config (`...@<40-char-sha>`) is immutable — `update` reports it as pinned and does not move it.

---

## 8. Migration off vercel-skills

Today Acme vendors the "vercel-skills" set into each consuming repo; the non-clobber invariant that agentplan-managed skills and Vercel skills touch only their own dir is tracked in `tracked task` (rehome that invariant into this repo). The migration path:

1. **Publish** the vercel-skills packages to a shared GitHub repo (e.g. `example-org/vercel-skills`), one `SKILL.md` package per skill under a `skills/` tree. Tag a release (`v1`) so consumers pin a tag, not a moving branch.
2. **Per consuming repo:** replace the vendored source entry in `agentplan.jsonc` with a `github:` source:
   ```jsonc
   // before
   "sources": { "skills": { "global": ["vendor/vercel-skills"] } }
   // after
   "sources": { "skills": { "global": ["github:example-org/vercel-skills@v1"] } }
   ```
   Preference keys (`vercel-react-best-practices`, etc.) are unchanged because the public skill names are unchanged — the cascade ([§6](#6-integration)) keys on the same names, so no `skills` preference edits are needed.
3. **`agentplan skills resolve`** pins `@v1` to its SHA and warms the cache; **`agentplan skills generate`** re-materializes `.agents/skills/` from the cache. The runtime artifacts are byte-identical to the vendored ones (same `SKILL.md`), so no harness sees a change.
4. **Delete the vendored copy** and its per-repo commit. The non-clobber invariant from `turt5.62` now lives in agentplan's runtime-artifacts ownership model, which already governs remote and local skills identically.
5. **Update** across repos becomes one action: bump the tag in each `agentplan.jsonc` (or run `agentplan skills update`), instead of N manual vendor syncs.

Do this repo-by-repo; a repo mid-migration has both a local and a remote source and the duplicate-name resolution in `filterUniqueSkillNames` (`src/skills/generate-skills.ts:671`) keeps the first-seen source, so ordering the `github:` source before the vendored one lets it win during the cutover.

---

## 9. Increment plan

Maps to the epic's children (`tracked task`..`.6`). Each increment is independently shippable and leaves a runnable check.

### Increment 1 — gh-based fetcher + package validation (`zqfvx.2`)

- **New:** `src/skills/remote/source-spec.ts` — parse/validate the `github:owner/repo[/subpath][@ref]` grammar ([§1](#1-source-syntax)); pure, no I/O.
- **New:** `src/skills/remote/fetch.ts` — `resolveRefToSha` (`gh api .../commits/<ref>`) and `fetchPackageTarball` (stream `gh api .../tarball/<sha>`, reuse `assertSafeTarEntries` from `src/update/tar-safety.ts`, strip the top-level dir). Reuse the streaming shape of `src/update/gh-release.ts:21` and the `runGh` seam of `src/update/release.ts:45`.
- **Reuse:** `generationSkillIssues` (`src/skills/generate-skills.ts:504`) and `listSkillDirectories` for validation — no parallel validator.
- **Test:** `source-spec.test.ts` (grammar table incl. `..`-rejection, missing owner/repo, SHA vs tag) and `fetch.test.ts` with an injected `runGh` returning a fixture tarball + the error taxonomy from [§2](#error-taxonomy). No network.

### Increment 2 — cache + lock-tracked SHA, offline warm generate (`zqfvx.3`)

- **New:** `src/skills/remote/cache.ts` — `resolveAgentplanSkillCacheRoot()` (sibling of `src/install/app-paths.ts:44`), `cacheDirForSha({host,owner,repo,sha})`, `isCached`, `writeToCache`.
- **Edit:** `src/lock.ts` skills section consumers — extend the skills lock blob with `remoteSources` ([§4](#4-lock)); no top-level `Lock` change, no `schemaVersion` bump.
- **Edit:** `src/skills/generate-skills.ts` `discoverSourceSkills` — for a `github:` source, resolve its cache dir from `remoteSources` (offline) and feed it into the existing loop; on cache miss emit `remote-skill-cache-miss` and skip.
- **Test:** `cache.test.ts` (layout, `AGENTPLAN_DATA_HOME` honored, win32 guard) and a generate test proving a warm cache + pinned SHA produces the same skills with **zero `runGh` calls**, and a cold cache emits the miss diagnostic and skips.

### Increment 3 — cascade, proxy rendering, ownership integration (`zqfvx.4`)

- **Edit:** `src/skills/generate-skills.ts` — carry the `remote` provenance marker onto `SkillLockEntry`; apply the [§6](#6-integration) exposure decision (proxy remote skills, option (a)).
- **Reuse:** `bestPolicyMatch`, `desiredRuntimeEntry`, `planSkillRuntimeArtifacts` unchanged — this increment proves they already work for a resolved remote dir.
- **Test:** `generate-skills-materialization.test.ts` cases — a remote skill enables/disables through `*`, `namespace:*`, exact, and `source:` keys identically to a local skill; a user dir at the same runtime name is preserved (non-clobber).

### Increment 4 — staleness + explicit update (`zqfvx.5`)

- **New:** `agentplan skills resolve` and `agentplan skills update [<pattern>]` in `SKILLS_SUBCOMMANDS` (`src/cli/commands/skills.ts:177`), wired to the fetcher + cache + lock writer, with the `runGh` seam.
- **Edit:** `src/skills/doctor-skills.ts` / `src/skills/list-skills.ts` — offline `remote-skill-possibly-stale` note for moving refs past a threshold ([§7](#7-staleness--update)); optional `update --check` online freshness.
- **Test:** `resolve` is idempotent on an already-pinned+warm source (no `runGh`); `update` advances a branch pin and rewrites `remoteSources`; an exact-SHA source is reported immutable; doctor stays offline.

### Increment 5 — migrate off vendored vercel-skills (`zqfvx.6`)

- **Docs/process:** the [§8](#8-migration-off-vercel-skills) path; rehome the `turt5.62` non-clobber invariant test into `src/skills/runtime-artifacts.test.ts` (remote + local skill each own only their dir).
- **Test:** a fixture repo with both a vendored and a `github:` source resolving the same public name keeps the first-seen source (`filterUniqueSkillNames`, `src/skills/generate-skills.ts:671`) — the cutover-ordering guarantee.

---

## 10. Open questions / decisions for the maintainer

1. **Global-exposure materialization of remote skills.** A remote global skill's source is in the user-global cache, so the current `global` = _symlink into `.agents/skills/`_ would commit a machine-specific link. **(a)** Force remote skills to proxy (portable `SKILL.md`, reuses the scoped ownership model, but a remote "global" skill is technically proxied) vs **(b)** copy the tree into the runtime under a managed marker (portable but reintroduces committed copies and needs a tree-hash ownership variant). **Recommendation: (a).** Confirm.

2. **Cache location: user-global vs repo-local.** User-global (`<agentplanDataRoot>/skill-cache`, recommended) shares one fetched copy across all repos and keeps it out of every repo's tree, but the cache is not portable with the repo — a teammate must `resolve` to warm it (the SHAs are pinned in the committed lock, so it rehydrates exactly). Repo-local (`.agentplan/cache/`) travels with a checkout but re-fetches per clone and bloats the repo. **Recommendation: user-global.** Confirm.

3. **Subpath semantics: package vs container.** A `subpath` may point at one skill package or at a directory of many (the design supports both via `listSkillDirectories`). Is the ambiguity acceptable, or should a container-vs-package distinction be explicit (e.g. a trailing `/` meaning "search this tree")? **Recommendation: keep implicit** (matches how local source roots already behave). Confirm.

4. **Default exposure and namespace for a bare `github:` source.** When a remote source is declared in `global`, what namespace does a scoped-style proxy take under decision (1a) — the repo name (`vercel-skills`), the owner, or the skill's own name? And should a remote source default to `scoped` if the maintainer wants per-repo namespacing by default? **Recommendation: derive the namespace from the repo name** and honor the declared bucket. Confirm.

5. **Cache eviction.** The cache grows one tree per (repo, SHA) ever resolved and never shrinks. Acceptable as a ponytail simplification (trees are small, disk is cheap), or add an `agentplan skills cache prune` that drops SHAs no lock references? **Recommendation: ship without eviction**, add `cache prune` only if it becomes a problem. Confirm.
