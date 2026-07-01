---
description: The trait-translation layer behind the custom-agents surface. Generalizes the readonly machinery into a trait table where translate(trait, surface) resolves to express / afford / drop / skip, with namespaced value tokens rejected at parse. The trait-table refactor and the first new trait, surface (delegate / primary), shipped; the remaining lanes (permissions, maxTurns, reasoning, the bounded overrides model pin) are future.
---

# Design 03: Agent trait translation layer

> The trait-table architecture and the `surface` (delegate / primary) trait have SHIPPED. The living reference for the surface as a whole is [custom-agents.md](../custom-agents.md) + code; this doc records the trait-translation design and the lanes still ahead. Where it disagrees with shipped code, the code wins. Deferred lanes are marked "defer" / "future" inline.

Status: surface slice shipped; remaining lanes future. Extends [design-02](extraction/design-02-custom-agents-surface.md) (custom-agents surface) and depends on the `surfaces[]` model from [design-01](extraction/design-01-standalone-extraction.md). Grounded in [harness-capability-matrix.md](extraction/harness-capability-matrix.md) (surfaces and file format) and [harness-invocation-matrix.md](extraction/harness-invocation-matrix.md) (how agents are invoked).

## Context

design-02 shipped the custom-agents surface with a deliberately minimal portable core (`name`, `description`, `readonly`, plus the body) and a reject-everything-else stance, because harness-specific frontmatter values (`model`, `tools`, `mcpServers`) materialize invalid config when copied across harnesses. It left one question open: is the portable core a permanent ceiling, or can the API carry more portable intent without losing the "refuse rather than guess" safety that the reject stance protects?

This design answers it. The core is not the ceiling; the ceiling is a per-trait gate. The `readonly` handling was already a one-trait instance of that gate (native field on Cursor, a `permission` fragment on opencode, skip elsewhere). Generalized into a trait table, the question "can we add trait X" becomes "what is X's failure mode when a harness cannot express it."

## The gate: classify every trait by its failure mode

When a harness cannot express a canonical trait, exactly one outcome is safe, and which one is a property of the TRAIT, not the harness:

| Outcome     | When it applies                                                                                                             | What is emitted                                                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Express** | the harness has a native field or an alternative in-file fragment                                                           | the field / fragment (e.g. `readonly: true` on Cursor; a `permission` map on opencode)                                                              |
| **Afford**  | the harness supports the intent, but NOT as a property of the agent file (a launch flag, a setting, or a separate artifact) | an invocation affordance (a documented command) or an opt-in companion artifact, never a frontmatter key, and never a "dropped, unsupported" notice |
| **Drop**    | the trait is non-capability and the harness has no concept of it                                                            | omit the field, with an advisory notice                                                                                                             |
| **Skip**    | the trait RESTRICTS capability and the harness cannot express it                                                            | withhold the agent for that harness with a loud reason, because emitting it would grant more capability than declared                               |

And one outcome at the parse boundary, before translation:

| Outcome    | When it applies                                                                             | What is emitted                                            |
| ---------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **Reject** | the trait's VALUE is a harness-namespaced token (a model id, a tool name, an MCP server id) | a parse error; the trait never enters the canonical schema |

The decisive rules, each a testable invariant:

1. A trait whose mistranslation BROADENS capability must be Skip-class, never Drop. (Silently dropping `readonly` would run a write-capable agent the author declared read-only.)
2. A cosmetic or surfacing trait, where dropping changes presentation but not capability, may Drop.
3. A trait whose value is a harness-namespaced token must Reject. Its mistranslation is silently wrong (a different-but-valid value the harness accepts), and Skip never fires because nothing is more-capable, so the translation layer has no safety net for it. The honest options are exact-and-total translation or exclusion, and for the value-token family (model ids on five different vendor calendars, tool-name namespaces, server ids) exact-and-total is not achievable. See the model rationale below.

Afford is the outcome the earlier file-format-only research could not see, because it treated the agent file as the only output. It is distinct from Drop: Drop means the harness cannot do it; Afford means the harness can, just not via the file.

## Trait roster

| Trait                     | Status                | Type                                     | Default    | Class                   | Rationale                                                                                                                                                                         |
| ------------------------- | --------------------- | ---------------------------------------- | ---------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                    | shipped               | string                                   | required   | structural              | identity; must equal the filename stem                                                                                                                                            |
| `description`             | shipped               | string                                   | required   | structural              | delegation matching                                                                                                                                                               |
| body                      | shipped               | markdown                                 | required   | structural              | system prompt; `developer_instructions` on Codex                                                                                                                                  |
| `readonly`                | shipped               | bool                                     | `false`    | Skip                    | the one convergent capability axis; Express on Cursor/opencode, Skip elsewhere                                                                                                    |
| `surface`                 | **shipped**           | `delegate \| primary`                    | `delegate` | Express / Afford / Drop | the first Afford-bearing trait; see below                                                                                                                                         |
| `permissions`             | defer (lane 1)        | `{edit,shell,web,mcp: allow\|ask\|deny}` | `inherit`  | Skip                    | the honest generalization of `readonly` over action-classes (not tool names); flips today's `readonly` Skips to Express on Codex (`sandbox_mode`), Junie/Gemini (tool allowlists) |
| `maxTurns`                | defer (candidate)     | int                                      | unset      | Drop                    | honest (a plain integer transfers verbatim) but low value; the cleanest proof the Drop machinery works                                                                            |
| `reasoning`               | defer (drift-class)   | `standard \| extended \| deep`           | `standard` | Drop                    | a closed, harness-owned ordinal, but the 3-into-N enum mapping is maintainer judgment; ships only behind the drift discipline below                                               |
| `model` / `modelTier`     | **reject (portable)** | n/a                                      | n/a        | Reject                  | see model rationale; a bounded per-harness raw pin is the only honest in-file model knob, deferred until the need is real                                                         |
| raw `tools`, `mcpServers` | reject (unchanged)    | n/a                                      | n/a        | Reject                  | namespaced tokens; design-02, unchanged                                                                                                                                           |

The floor never moves: an agent with only `name`, `description`, and a body renders as a plain delegate on every harness. Every optional trait defaults to "what the agent would do anyway," so the common file stays empty of them.

## `surface` (delegate / primary) in detail

The invocation research ([harness-invocation-matrix.md](extraction/harness-invocation-matrix.md)) establishes that a custom agent can drive the session on exactly 3 of 8 harnesses, and that primary-ness is declared in three different locations. A portable `surface: delegate | primary` intent therefore translates three ways:

| Outcome | Harnesses                        | Emit for `surface: primary`                                                                                      |
| ------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Express | opencode                         | `mode: all` in the file via the surfacing descriptor (`mode: subagent` for `delegate`)                           |
| Afford  | Claude Code, Copilot             | the `--agent <name>` invocation affordance; optionally Claude's settings `agent:` entry (project-global, opt-in) |
| Drop    | Cursor, Gemini, Codex, Pi, Junie | omit, with an advisory notice                                                                                    |

`surface` is not capability-restricting, so it never Skips. The default is `delegate`, which on opencode renders as the surfacing-descriptor value `mode: subagent` (the value is the harness's, not the author's; the descriptor replaced the former fixed `defaultFrontmatter` key and stays byte-identical for a delegate agent). The original "make this agent tabbable" request reduced to: one in-file change on opencode, an affordance emitter for Claude and Copilot, and inert on the other five. It is a thin trait, justified by being the author's single point of intent plus a genuinely supported capability on three harnesses, not by portability.

## The model rationale (why `modelTier` stays rejected)

A `modelTier: fast | balanced | deep` abstraction is the most-requested addition and the most dangerous. Its codomain is partly outside any maintainer's control:

- Model ids are vendor release artifacts on five different calendars; a tier table is stale the moment any vendor ships, so a CI drift gate that re-verifies cells is necessary but not sufficient.
- The provider-agnostic harnesses (opencode, Pi) resolve ids against the USER's configured providers. A tier table cannot see the user's account, so even a perfectly maintained harness-level map can resolve to an id the user cannot run, silently.
- "fast" vs "deep" is maintainer opinion substituted for author intent, applied invisibly.

A mistranslated model is silently wrong, not more-capable, so the Skip net never fires. That is the Reject-class signature. If a per-harness model choice is ever genuinely needed, the honest mechanism is a bounded `overrides` channel: an explicit per-harness raw pin (`overrides.<harness>.model`), shape-validated for that harness (catching the Copilot array-rejection), with no portability claim, where the user owns the token and a wrong value fails loudly at the user's own generate. That is strictly weaker than the closed-door namespaced-frontmatter passthrough (it cannot copy a value to all harnesses, cannot touch restrictions), and it is deferred until the ergonomic pressure is real.

## Machinery

The renderer is a resolution pass over a trait table (`custom-agents/renderers/traits.ts`):

```
resolveFrontmatter(agent, surface) -> { fields, body, diagnostics } | { skip, reason }
```

Each trait is one row carrying its class (`whenUnexpressible: drop | skip`), a value-aware `isActive` predicate, and a per-surface `translate` returning express / afford / drop / skip. The serializers (`markdown.ts`, `codex-toml.ts`) are dumb emitters: they take resolved fields plus a body and emit YAML or TOML, with no field literals and no capability gate of their own. Adding a trait is one row; adding a harness is one column (largely the registry data it already declares). The `readonly` handling is the first capability row, expressed natively on Cursor and via the `readonlyFrontmatter` fragment on opencode, and the trait-table refactor kept output byte-identical for the prior 8 harnesses.

The Afford outcome is the one extension to the output model: beyond emitting a frontmatter file, a trait may emit a companion artifact (a settings entry) or a documented affordance. The shipped `surface` trait uses the affordance form (a transparency notice naming the `--agent` command on Claude and Copilot); the companion-artifact form (writing Claude's settings `agent:` entry) stays a deferred open question below. This makes the custom-agents surface able to touch more than the agent file, which connects to the `surfaces[]` model in design-01.

## Drift discipline (for future drift-class traits)

Any trait whose value space is owned by an external moving target (`reasoning` enums, a future `modelTier`) is drift-class and carries dated cells `(native, verifiedOn, source, confidence)`, mirroring [../mcp-harness-support.md](../../mcp-harness-support.md), with CI gates: a staleness gate (no cell older than a budget), a confidence gate (no shipped default lands on an `uncertain` cell), and a shape gate (golden per-harness render tests, e.g. asserting Copilot `model` is a string not an array). `name`, `description`, `body`, `readonly`, `surface`, and `maxTurns` carry no living data and are exempt.

## What shipped, what is deferred

Shipped:

1. The renderer refactor to the trait table + `resolveFrontmatter`, byte-identical output for the prior 8 harnesses.
2. `surface: delegate | primary` (Express on opencode, Afford on Claude and Copilot, Drop on the other five), plus the noticed-Drop and Afford machinery.

Deferred lanes (future), in priority order: `permissions` over action-classes (flips `readonly` Skips to Express, broadening coverage while staying honest); `maxTurns` / `reasoning` (cheap, gated by the drift discipline for `reasoning`); the bounded `overrides` per-harness model pin (only if the one-source ergonomic need proves real).

Walls, unchanged from design-02: raw `model`, `tools`, `mcpServers` stay Reject-class.

## Open questions

- Whether `maxTurns` is worth shipping at all, given its low value against the Adversary's minimalism.
- Whether the Afford companion artifact for Claude (writing `agent:` into settings.json) is desirable, given it is a project-global side effect, or whether Afford should be affordance-only (emit the `--agent` command, write nothing).
- The exact action-class set for `permissions` and its Codex / Junie / Gemini expression (lane 1).
