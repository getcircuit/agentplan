---
description: Author and reference guide for Agentplan custom agents. One canonical Markdown agent file, rendered into every harness's native subagent format. Covers the frontmatter fields, what each does, how each translates per harness (express / afford / drop / skip), what is deliberately not supported and why, and the engine internals (sources, capability safety, cross-read guard, lock ownership).
---

# Agentplan custom agents

Write an agent once, run it everywhere. A custom agent (subagent) is a single Markdown file with a YAML frontmatter header and a body. Agentplan parses it once and renders it into each eligible enabled harness's native format. Every harness in the registry declares its output facts on a custom-agents surface. A target also needs any declared extension gate, and an active read-only restriction must be enforceable, before it materializes. Eligible outputs use the same lock-backed ownership, drift detection, and `doctor` coverage as MCP and skills surfaces.

The engine lives in `src/custom-agents/`. This doc is the living reference; where it disagrees with the code, the code wins.

## Quick start

The body is the system prompt. The frontmatter is portable metadata. The smallest useful agent is three lines plus a body:

```markdown
---
name: code-reviewer
description: Reviews a diff for correctness and style. Use after implementing a change.
---

You are a code reviewer. Read the diff and report concrete, actionable issues
on correctness, security, and maintainability. Cite the file and line.
```

Save it at `.agentplan/agents/code-reviewer.md` and run `agentplan generate`. It materializes into every eligible enabled harness in that harness's declared native shape. See the generated [custom-agent support table](../README.md#custom-agent-support) for the exact paths and formats.

A read-only reviewer, restricted from editing or running state-changing commands where the harness can enforce it:

```markdown
---
name: security-auditor
description: Security specialist. Use proactively on auth, payments, or session changes. Reports findings, never edits.
readonly: true
---

You audit changes for security problems and report them. You do not fix code,
run state-changing commands, or push. Read, reason, report.
```

A primary persona you can drive directly, not just delegate to, on the harnesses that support it:

```markdown
---
name: pairing-buddy
description: An interactive pairing partner for exploratory work. Drive this directly when you want to think out loud, not hand off a single task.
surface: primary
---

You are a pairing partner, not a task-runner. Work interactively: ask before
you assume, and keep the human in the loop on decisions.
```

## Frontmatter reference

The canonical frontmatter is the portable core: four fields plus the body. It stays small on purpose (see [What is not supported](#what-is-not-supported-and-why)). `CANONICAL_FRONTMATTER_KEYS` in `parse.ts` is exactly `{ name, description, readonly, surface }`.

**Required**

| Field         | Type     | Notes                                                                                                                                                                    |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`        | string   | Identity. Must equal the filename stem (`code-reviewer.md` -> `name: code-reviewer`, or Copilot-style `code-reviewer.agent.md`). Must be unique across all source files. |
| `description` | string   | When the main agent should delegate to this one. This is the matching and routing text on every harness; write it clearly.                                               |
| body          | markdown | The system prompt: everything after the closing `---`. Must be non-empty. On Codex it maps to the `developer_instructions` TOML key.                                     |

**Optional**

| Field      | Type                    | Default    | What it does                                                                                                                                                                             |
| ---------- | ----------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `readonly` | boolean                 | `false`    | The one portable capability restriction: the agent may not edit files or run state-changing commands. Restricts only at `true`; `false` is the permissive default and restricts nothing. |
| `surface`  | `delegate` \| `primary` | `delegate` | Surfacing intent: whether the agent is only a delegate, or can drive the whole session. Never restricts capability.                                                                      |

An agent that sets neither optional field is a plain read/write delegate eligible for all eight harnesses. Each adapter still renders its native file shape. Say only what is non-default: write `readonly: true` when you mean it, omit it otherwise.

### How each field translates per harness

A canonical field does not always map to a same-named field. The generated
[custom-agent support table](../README.md#custom-agent-support) is the source
of truth for each adapter's artifact, trait bindings, sibling reads, and
extension gate. Each harness adapter declares those facts; the registry only
projects them for generation, locks, `list`, and `doctor`.

The four translate outcomes are the model behind this table:

- Express: the harness has a native field or an alternative fragment, so the trait is emitted in the file.
- Afford: the harness supports the intent, but not as a file property (it is a launch flag). Nothing is written to the file; an advisory notice names the command instead.
- Drop: the harness has no concept of the trait. It is omitted; the agent still renders (as a delegate). A surface drop emits an advisory notice; an absent or `delegate` surface drops silently.
- Skip: the harness cannot express an active capability restriction. The agent is withheld for that harness, loudly, rather than emitted more capable than declared.

`readonly` is Skip-class (dropping a restriction would broaden capability); `surface` is Drop-class (surfacing is not capability). See [Capability-restriction safety](#capability-restriction-safety) and [Surface trait](#surface-trait-delegate--primary).

## What is not supported, and why

The canonical core stays minimal on purpose. Agentplan rejects the following at parse time, loudly, never silently drops them:

| You wrote                                                     | Result                                                           | Why                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`, `tools`, `mcpServers`                                | `custom-agent-unknown-field`                                     | These carry harness-specific tokens. A Claude `model: sonnet` means nothing to opencode (which wants a provider id); Gemini, Copilot, and Codex name models differently; tool and MCP-server names differ per harness. Copying them across harnesses materializes invalid config. |
| any other unknown key                                         | `custom-agent-unknown-field`                                     | A silently dropped key could be a capability restriction (Junie `disallowedTools`, opencode `permission`, Pi `inheritProjectContext`). Dropping such a field would render the agent more capable than declared, so unknown keys fail loudly.                                      |
| a list where a scalar is expected (`readonly:` then `- true`) | `custom-agent-invalid-field-shape`                               | A list-shaped scalar lands outside the scalar reader and would be read as unset, silently dropping the field, the same broadening hazard.                                                                                                                                         |
| an invalid value (`readonly: maybe`, `surface: both`)         | `custom-agent-invalid-readonly` / `custom-agent-invalid-surface` | A malformed restriction or surfacing intent must fail, not degrade to a silent default.                                                                                                                                                                                           |

This is the opposite of a passthrough generator. Tools like [Ruler](https://github.com/intellectronica/ruler) accept `tools`, `model`, and `is_background` and copy them per target. Agentplan refuses raw harness tokens in the canonical file: the point of the portable core is that one file means the same thing everywhere. Capability and tuning return as portable abstractions instead of raw passthrough. These are on the roadmap:

| Planned trait           | Shape                                                              | Replaces                           | Status                                               |
| ----------------------- | ------------------------------------------------------------------ | ---------------------------------- | ---------------------------------------------------- |
| `permissions`           | action-class allow / ask / deny over `edit`, `shell`, `web`, `mcp` | the `readonly` bit and raw `tools` | deferred (design-03 lane 1, bead `tracked task`) |
| `maxTurns`              | portable integer                                                   | n/a (new bound)                    | deferred (bead `tracked task`)                   |
| `reasoning`             | `standard` \| `extended` \| `deep`                                 | raw effort / reasoning tokens      | deferred (bead `tracked task`)                   |
| per-harness `model` pin | explicit, per-harness, shape-validated, no portability claim       | raw `model`                        | deferred (bead `tracked task`)                   |

The reasoning behind the gate, the four outcomes, and the lanes ahead are in [design-03-agent-trait-translation.md](design/design-03-agent-trait-translation.md). The per-harness invocation facts behind `surface` are in [design/harness-invocation-matrix.md](design/extraction/harness-invocation-matrix.md); the surface capabilities behind the table are in [design/harness-capability-matrix.md](design/extraction/harness-capability-matrix.md).

## The model: one canonical file, per-harness renderers

The author writes one Markdown file per agent. It is parsed once into a typed `CanonicalAgent` (`parse.ts`), then each enabled harness's trait bindings resolve it into that harness's native fields before the renderer serializes the file (`renderers/`). There is no shared subagent directory every tool reads (unlike skills, which symlink from `.agents/skills/`): the Codex TOML target and the per-harness field differences make a single shared location impossible, so agentplan generates one file per harness.

Internally the renderers are serializers. A single trait-resolution pass (`renderers/traits.ts`) receives the adapter and its custom-agent surface, then interprets one binding for each canonical trait. Bindings are a small closed set: direct field, filename identity, active literal fields, mapped field, invocation, or unsupported. The adapter's renderer descriptor pairs the output format with the serialization function; Markdown and TOML serializers emit only the resolved result. Adding a harness means declaring one binding for every trait; adding a trait means adding one canonical row and one binding per harness. This is the trait-translation layer from [design-03](design/design-03-agent-trait-translation.md).

### Identity must match the filename

The source filename stem must equal the frontmatter `name` (`my-agent` -> `my-agent.md`, or Copilot-style `my-agent.agent.md`). A mismatch is a hard error (`custom-agent-name-filename-mismatch`). This is what lets filename-identity harnesses (opencode, Pi, which derive identity from the basename and omit `name` from frontmatter) and name-identity harnesses (Claude, Cursor, Junie, Gemini, Codex, Copilot) resolve the same agent.

## Sources

Custom-agent sources are global-only (there is no scoped or namespaced exposure: agents render as flat per-harness files with no namespace wrapper). Each source follows one rule: a **directory** contributes every agent file it holds ("a folder means everything in it"), and a **file** or **file glob** contributes the files it matches ("a glob means the files it matches"). A directory glob still fans out across repos (one glob segment, e.g. `*/.agentplan/agents`), and a file glob works too (e.g. `.agents/*.md`, or a fanning `*/.agentplan/agents/*.md`). File-glob fan-out resolves its directory prefix through the same resolver a directory source uses, so it inherits the single-segment, dotdir-skipping, worktree-shadow-aware semantics (a wildcard segment never descends into a hidden managed output dir, and worktree-shadow copies are dropped). Two source kinds combine, base-first then user, deduplicated by path:

- Configured sources: the `sources.customAgents` roots in `agentplan.jsonc` (a flat `string[]` of directories, files, or globs, like `sources.instructions`), inherited through the `extends` chain.
- The implicit global source: `.agentplan/agents` (`IMPLICIT_CUSTOM_AGENT_SOURCE` in `sources.ts`) is always prepended, tool-owned and read regardless of config. A single flat dir (never recursive), deduped so configuring it explicitly does not double it.

Only ONE wildcard directory segment is supported (the fan-out segment, as with scoped skill sources); a pattern with two wildcard directory segments (e.g. `*/*/*.md`) resolves to nothing rather than recursing. The source↔output guard also flags a source that WOULD read a managed output under its normal resolution rules even before that output exists (e.g. `*.md` matches the `AGENTS.md` agentplan generates), so such a config is rejected on the first run, not silently accepted until generation materializes the file. Because the check uses resolution rules, a wildcard that skips dot-dirs (like `**/*.md`) is not flagged against a bridge output beneath one, since resolution would never read it.

A source file whose basename collides with an ambient instruction filename (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) is a `custom-agent-reserved-file` error: those names are force-loaded as always-on instructions by AGENTS-convention harnesses, so they cannot also be agent definitions.

## Capability-restriction safety

A field is capability-restricting when it can narrow what a subagent may do. The portable core has exactly one: `readonly`. Its trait row uses the Skip policy and is active only at `readonly: true`; `false` is the permissive default. The same row drives rendering and cross-reader checks.

When a canonical agent actively sets a restriction and the target's trait binding is `unsupported`, emitting it anyway would grant more capability than declared. The renderer refuses: `resolveFrontmatter` returns a skip with a loud reason before either serializer runs. The planner records the pair as `skipped-capability` and emits a `custom-agent-capability-dropped` notice. It is a notice, not a silent drop and not a hard failure. That one (agent, harness) pair is dropped, the rest of the generate proceeds, and the notice surfaces to the user.

A hard error is different. A `custom-agent-reader-conflict` (below), an unknown or malformed field, a duplicate name, or a single-definition conformance failure aborts the whole generate before any write: `generateWorkspace` gathers every diagnostic, then finishes nonzero with nothing applied, because writing an agent the safety model rejected would put a more-capable-than-declared file on disk.

## Surface trait (delegate / primary)

`surface` is the portable surfacing intent: where a harness exposes the agent. Two values, `delegate` and `primary`, default `delegate`. An unrecognized value is a hard error (`custom-agent-invalid-surface`), never a silent fallback, so a typo cannot surface the agent in a way the author did not declare.

- `delegate` (the default) keeps the agent a delegation-only subagent: the main session routes to it, it never drives the session.
- `primary` requests that the agent can drive the whole session.

Unlike `readonly`, `surface` is not capability-restricting: a harness that
cannot express it omits the native field and emits a delegate. Dropping never
broadens capability, so this trait never skips an agent. A binding may express
the intent in-file, afford it through a launch command, or drop it with an
advisory notice. The generated
[custom-agent support table](../README.md#custom-agent-support) names the current
outcome and command for every adapter.

## Cross-read overlap guard

Some harnesses auto-load sibling harness directories. Cursor declares `reads: ['claudeCode', 'codex']` alongside its own custom-agent directory. These values are exact custom-agent surface ids; the default id is the adapter id, while an adapter with multiple surfaces names each explicit id. `defineAgent` normalizes those references for the scan graph, so the cross-read fact lives on the harness that does the reading. Two invariants ride on this:

- Single effective definition. Writing each enabled harness's own native dir, combined with own-dir precedence (`ownDirWins`, true for every supported harness), guarantees each harness resolves exactly one effective definition per agent: its own correctly-rendered file shadows any same-name copy in a cross-read sibling. `checkSingleDefinition` asserts this against what was written; a foreign-only definition or a duplicate without precedence is a hard error.
- Reader-aware capability safety. Writing a restriction-bearing agent into a dir exposes it to every enabled harness that reads that dir. If a cross-reader cannot express the restriction, it would run a more-capable agent than declared, and own-dir precedence does not save it (the cross-reader's own copy was skipped precisely because it cannot express the restriction). `readerCapabilityConflicts` detects this and raises `custom-agent-reader-conflict`, a hard error that aborts the generate.

Separately, the source/output overlap guard (`overlap-guard.ts`) is a hard error before any scan: a configured source must never overlap a materialized output (same path, or one nested under the other), comparing both lexical and symlink-resolved paths. It builds its candidates from the SAME resolver agent resolution uses (`customAgentSourceGuardTargets`) — every resolved source dir, every resolved agent file, and each pattern's literal path — so a file glob that resolves INTO an output dir is caught (a literal-string comparison of the pattern would miss it) and the guard can never drift from what generation actually reads. An overlap would let agentplan read and write the same location and clobber the user's source files, so `custom-agent-source-output-overlap` aborts with an empty plan.

## Lock ownership

Each rendered file is locked independently. The lock id is `custom-agent:<surfaceId>:<agentName>` (`ownedArtifactId` in `runtime-artifacts.ts`). One `OwnedArtifact` per rendered file means a user-edited file is preserved (the executor re-proves the content hash at write time) and a stale generated file is removed independently when its agent or harness no longer resolves. The native dirs are shared homes the user may keep their own agents in, so they are never claimed or pruned wholesale.

## References and further reading

- [design-03-agent-trait-translation.md](design/design-03-agent-trait-translation.md): the trait-translation layer behind `readonly` and `surface`, the express / afford / drop / skip gate, and the deferred lanes (`permissions`, `maxTurns`, `reasoning`, per-harness model pins).
- [design/harness-invocation-matrix.md](design/extraction/harness-invocation-matrix.md): how a custom agent is invoked on each harness, and which three can run one as the session primary. The evidence behind `surface`. Verified against primary docs, 2026-06-30.
- [design/harness-capability-matrix.md](design/extraction/harness-capability-matrix.md): which config surfaces each harness supports and the frontmatter field union. The evidence behind the per-harness table.
- [design/harness-research/](design/extraction/harness-research/) and [design/subagent-convention/](design/extraction/subagent-convention/): per-harness provenance with source URLs and access dates (frozen).
- [harnesses.md](harnesses.md): the agent registry, surface kinds, and detection.
- [lifecycle.md](lifecycle.md): the full generate / materialize pipeline.
- [Ruler](https://github.com/intellectronica/ruler): a related multi-harness generator that takes the passthrough approach (raw `tools` / `model` / `is_background` per target), the contrast that motivates agentplan's portable core.
