---
description: ADR for extracting agentplan into a standalone repository. Covers repo layout, the portability/config contract that decouples it from the Acme workspace, the data-driven surfaces[] architecture refactor, the zero-npm-install distribution model, CI, and the Acme re-integration approach. Naming and the private-repo identity are flagged as a human decision.
---

# Design 01: Standalone agentplan extraction

> FROZEN ADR. The living references are the docs one level up ([../harnesses.md](../../harnesses.md), [../output-families.md](../../output-families.md), [../lifecycle.md](../../lifecycle.md), [../custom-agents.md](../../custom-agents.md)); where this ADR disagrees with them or the code, the code wins.

Status: shipped (superseded by living docs + code). Builds on [harness-capability-matrix.md](harness-capability-matrix.md) and [acme-coupling-inventory.md](acme-coupling-inventory.md).

## Goal

Move agentplan out of `.acme-workspace/features/agentplan/` into its own private repository and officialize it as a standalone, near-open-source tool that manifests agent config (instructions, skills, MCP, and a new custom-agents surface) for every supported harness. The Acme workspace then consumes it as a dependency rather than owning it.

## Constraints carried over (non-negotiable)

- Zero npm install at runtime: the CLI runs as `node cli.ts` on a fresh clone. devDependencies exist only for tests/build/format.
- Type aliases only, no `interface`. No blind casts (parse at boundaries). No em dashes, no decorative separators.
- Tests colocated as `<file>.test.ts`; every behavior change ships tests.
- Single-source registry: projections derive from data, no scattered switch statements.

## 1. Repository layout

The current nested tree becomes the repo root. Proposed layout:

```
<repo-root>/
  cli.ts                      # unchanged entry (node cli.ts)
  package.json                # devDeps, scripts (vendor, build:ui, test, tsc), bin field
  tsconfig.json               # moved from .acme-workspace/tsconfig.json (agentplan scope only)
  .node-version               # pin Node 24 (type-stripping requirement)
  README.md                   # promoted from docs/agentplan/README.md
  agentplan.default.json      # NEW: neutral default base config (replaces Acme base content)
  bin/
    agentplan                 # wrapper resolving cli.ts locally (no .acme-workspace path)
  src/                        # unchanged module tree (agents/, mcp/, skills/, artifacts/, ...)
  ui/                         # Svelte dashboard source
  src/ui-dist/                # committed built bundle (drift-checked in CI)
  docs/                       # promoted reference docs (lifecycle, harnesses, output-families, usage, vendoring, mcp-*)
  .github/workflows/ci.yml    # NEW: the full gate
  scripts/vendor.mjs          # moved from workspace root scripts/
```

Decision: flatten so the repo root IS the tool. Every "agentplan assumes it lives at `<root>/.acme-workspace/features/agentplan/`" blocker from the audit dissolves because that nesting no longer exists.

## 2. Portability / config contract (the decoupling)

The audit confirmed the engine is clean; the couplings are packaging plus the default base config content. Decoupling levers:

### 2.1 Root discovery

Root is already derived from the resolved config path everywhere except the `cli.ts:1064` `../../..` last-resort fallback that hard-codes Acme nesting depth. Replace the fallback with: (a) explicit `--root` / config path, then (b) walk up from cwd to the nearest `agentplan.jsonc`, then (c) cwd. No assumption about repo siblings or `.acme-workspace`.

### 2.2 Base config externalization

`agentplan.base.json` is the only file with genuinely Acme-specific content (instruction sources naming `.acme-workspace/AGENTS.base.md`, skill globs `*/.agents/skills`, `shared:*`/`pr` skill prefs). The `extends` mechanism is already config-relative and fully configurable. Therefore:

- Ship a neutral `agentplan.default.json` in the standalone repo: generic sources (`AGENTS.base.md`, `AGENTS.*.md` for instructions; `.agents/skills` for skills), empty mcp, no Acme skill prefs. NOTE: do NOT list `AGENTS.md` as an instruction source. `AGENTS.md` is agentplan's generated OUTPUT file and the generator does not self-exclude sources, so listing it concatenates the output into itself every run (non-idempotent). Use `AGENTS.base.md` as the source name; `AGENTS.*.md` then dedupes it.
- Acme keeps its own base config in the Acme workspace (the current `.acme-workspace/agentplan.base.json`), and its `agentplan.jsonc` `extends` points at it. Nothing Acme-specific moves into the tool.
- The default glob `*/.agents/skills` (scoped multi-repo) is a Acme-workspace shape, not generic; the tool's default is the single-repo `.agents/skills`. Acme's base config overrides with the multi-repo glob.

### 2.3 Invocation surface

The standalone `bin/agentplan` resolves `cli.ts` relative to itself (`import.meta.url` / `dirname`), not via `.acme-workspace/features/agentplan/cli.ts`. Tests reference `cli.ts` via `import.meta.url`, not a hard-coded nested literal. Build tooling (`package.json` scripts, `scripts/vendor.mjs`, `vite build`) runs from the repo root against local paths.

### 2.4 session-start

The audit flagged that `bin/session-start` delegates to a lifecycle script that does NOT call agentplan; session-start is not actually an agentplan runtime dependency. ACTION: verify this directly during decoupling (grep the lifecycle script). If confirmed, the extraction does not touch session-start except for the re-integration wiring in 6.

## 3. Architecture: data-driven `surfaces[]` (prerequisite refactor)

Per the GPT-5.5 review, refactor the MCP-centric `Agent` type before adding surfaces. Today an `Agent` has at most one `mcp`, one `skills`, one instruction bridge. Replace with:

```ts
type Surface =
  | {
      kind: 'instruction'
      path: string
      ambient: boolean
      lazyDescendants?: boolean
    }
  | { kind: 'skills'; bridge: { path: string; target: string } }
  | {
      kind: 'mcp'
      targetId: string
      artifactPath: string
      outputFamily: OutputFamily
      supportsDisabledEntries: boolean
      buildArtifact
      collectDiagnostics?
    }
  | {
      kind: 'customAgents'
      targetId: string
      dir: string
      renderer: CustomAgentRenderer
      fileSuffix: string
    }

type Agent = {
  id: AgentId
  label: string
  detection: AgentDetection | null
  surfaces: Surface[]
}
```

Projections (`HARNESSES`, `MCP_TARGETS`, schema enum, lock/list/verify, reserved-file basenames, and the new custom-agents target set) all derive by filtering `surfaces` by `kind`. The invariant test generalizes to "every surface of kind K projects into the K consumer view." This keeps the single-source property while letting one harness own multiple surfaces of the same kind (Copilot: three MCP surfaces; a harness with both `.claude/agents` and `.agents/agents`).

Acceptance gate for the refactor: the existing six harnesses produce byte-identical `generate` output (golden snapshot) before and after. It is a pure restructuring.

### Corrections from GPT-5.5 design review (override above where conflicting)

1. **Split `agentId` from `surfaceId`.** Today MCP is keyed by `AgentId` end to end: `AgentMcpSurface.targetId: AgentId` (agents/index.ts:69), `MCP_TARGETS: Partial<Record<AgentId, ...>>` (mcp/targets.ts), `desiredMcpArtifacts` collapses by `targetId` (generate.ts), and the invariant test asserts `agent.mcp.targetId === agent.id` (agent-registry-invariants.test.ts:61). One agent cannot own N MCP surfaces under this. The refactor MUST introduce a unique `surfaceId` (e.g. `copilot.cliMcp`, `copilot.vscodeMcp`) that materialization, locks, diagnostics, and list/verify key by. `targets.<agentId>` stays the coarse gate.
2. **Array-based harness bridge planning.** `HARNESSES` currently holds singular `instructions: string | null` and `skillsBridge: string | null` (harnesses.ts:42), `agentBridgeInstructionPath` takes the first non-canonical instruction (agents/index.ts:243), and a test pins "no more than one bridge instruction" (agent-registry-invariants.test.ts:100). Harness planning must consume surface rows directly, not a `Record<agentId, HarnessSurface>`, and ledger ids must include the surface id (not just `instructions:${agentId}`).
3. **Ordering is a contract.** Output order flows `AGENTS -> AGENT_IDS -> HARNESSES -> MCP_TARGETS -> schema props -> lock entries -> reports`. A naive `flatMap/filter/Object.fromEntries` rewrite can reorder or collapse. Preserve legacy order explicitly. Capture a golden snapshot of current `generate` output FIRST, and add a synthetic two-surfaces-of-the-same-kind fixture before Copilot lands, so the multi-surface path is tested before a real harness needs it.
4. **Per-agent gate is too coarse for multi-surface agents.** `targets.<agentId>` gating every surface is fine today but wrong for Copilot (a user may want `.github/agents/*.agent.md` without a CLI MCP config). Keep `targets.<agentId>` as the default gate but add internal surface-level materialization policy; expose per-surface user config only if a concrete need appears.
5. **Host detection is local convenience, not the source of truth for committed artifacts.** Detection-driven defaults make generated repo files machine-dependent (already true for MCP, amplified by many small custom-agent files). CI and shared base configs should explicitly enable the targets whose output is committed; detection stays a local convenience.

Revised refactor order: (a) golden baseline of current output + ordering tests; (b) introduce `surfaces[]` with `agentId`/`surfaceId` split, no behavior change; (c) convert singular projections (`HARNESSES`, `MCP_TARGETS`) to array-based, byte-identical; then the decouple bead; then harnesses; then custom agents.

## 4. Distribution / packaging

- **Primary**: `node cli.ts` and `bin/agentplan`, zero install, on a fresh clone. This stays the contract.
- **`package.json` `bin`**: expose `agentplan` so a consumer that DOES install (Acme via the workspace) gets a resolvable binary, without making install a requirement.
- **Node pin**: `.node-version` + `engines` field pin Node 24 (type-stripping runs `.ts` directly). CI matrix tests the pinned version; document the minimum.
- **Vendored jsonc-parser**: keep the `npm run vendor` snapshot. Add a CI provenance check (pinned version, license file present, single committed file, no transitive deps) per vendoring.md.
- **Committed `ui-dist`**: keep committed (the server ships it). Add a CI drift check: rebuild the UI and assert no diff against the committed bundle, so a stale bundle fails CI.

## 5. CI (the full gate)

`.github/workflows/ci.yml` runs, on PR and main:

1. `npx vitest run`
2. `npx tsc -p tsconfig.json --pretty false`
3. `agentplan generate` twice in a fixture workspace; second run must report `No changes.` (idempotency)
4. `agentplan doctor` must exit 0
5. UI drift check: `npm run build:ui` then assert `git diff --exit-code src/ui-dist`
6. Vendored-dep provenance check
7. Per-harness conformance/golden tests (added in the test-hardening bead): assert exact artifact path + schema key for every generated surface.

## 6. Acme re-integration

Options considered:

| Option                           | Pros                                 | Cons                                                            |
| -------------------------------- | ------------------------------------ | --------------------------------------------------------------- |
| Git submodule                    | exact pin, history, simple           | submodule UX friction, session-start must init                  |
| Vendored copy (subtree/snapshot) | zero-install preserved, no submodule | manual sync, drift                                              |
| npm/package dependency           | standard                             | violates zero-npm-install bootstrap principle for the workspace |

Recommendation: **git submodule** at `.acme-workspace/features/agentplan` pointing at the standalone repo, pinned to a commit. It preserves the exact on-disk path the workspace already uses (so wrappers, make targets, and the agentplan-meta skill keep working with minimal edits), keeps zero-install, and gives a clean version pin. session-start ensures the submodule is present. The Acme base config and `agentplan.jsonc` stay in the workspace; only the tool code becomes a submodule.

Re-integration tasks (bead .10): submodule wire-up, update `bin/agentplan` + make targets to the submodule path, update `.acme-workspace/docs/agentplan/*` to point at the submodule as source of truth (or thin pointers), update the `agentplan-meta` skill, remove the in-repo copy, verify `make agentplan generate/doctor` and a clean session-start.

## 7. Officialization extras (from review)

- `agentplan init`: scaffold an `agentplan.jsonc` (extends the default base) in a fresh repo.
- `agentplan migrate`: one-shot config migrations (additive, not a permanent compat layer).
- Published JSON schema: the generated `agentplan.schema.json` is already produced; publish/reference it from the repo for editor validation.
- `doctor` coverage for every new surface (custom-agents included).

## 8. Open questions for the human

1. **Repo name + org/identity** (private repo). The verbal brief said something like "git certified / agent plan" but the org/name is not pinned. Needed before bead .9 (repo creation/push). Candidates to confirm: org, repo name (`agentplan`?), visibility (private confirmed).
2. **Re-integration mechanism**: submodule (recommended) vs vendored subtree. Affects bead .10.
3. **Copilot v1 scope**: CLI surface only, or also materialize VS Code `.vscode/mcp.json`?

These do not block the design, decouple, refactor, custom-agents, or test beads. They block only repo creation (.9) and re-integration (.10), which are the human-gated steps.
