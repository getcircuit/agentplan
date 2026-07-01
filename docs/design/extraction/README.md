---
description: Index and freeze notice for the agentplan extraction research and design tree. These are historical artifacts; the living references are the docs one level up plus the shipped code.
---

# Extraction research and design (FROZEN)

This tree holds historical research and design artifacts from the agentplan standalone-extraction and custom-agents work (2026-06). It is FROZEN: kept for provenance and reasoning, not maintained against the current code.

The living references are:

- [../harnesses.md](../../harnesses.md): the agent registry, surface kinds, and detection
- [../output-families.md](../../output-families.md): MCP output families
- [../lifecycle.md](../../lifecycle.md): the generate/materialize pipeline
- [../custom-agents.md](../../custom-agents.md): the custom-agents (subagent) surface

Where any document in this tree disagrees with the shipped code, the CODE wins. Several research recommendations here predate the final implementation and are stale (for example, the canonical subagent frontmatter shipped as the portable core `name`, `description`, `readonly`, NOT the `name`, `description`, `tools`, `model` subset some research notes recommend).

## What each part holds

- `harness-research/`: per-harness research on how each tool reads instructions, skills, MCP, and subagents, with source URLs and access dates. The provenance behind the registry's per-harness values.
- `agent-config-research/`: research on agent config-file conventions across tools, plus a synthesis.
- `subagent-convention/`: research on whether a cross-tool subagent definition standard exists, per-harness capability notes, and `_decision.md` / `_standard.md`. `_decision.md` is the authority within this subtree where its documents disagree.
- `design-01-standalone-extraction.md`: ADR for extracting agentplan into a standalone repo. Shipped; superseded by the living docs and code.
- `design-02-custom-agents-surface.md`: ADR for the custom-agents surface. Shipped; superseded by [../custom-agents.md](../../custom-agents.md) and code.
- `design-03-agent-trait-translation.md`: GRADUATED to the living docs tree at [../design-03-agent-trait-translation.md](../design-03-agent-trait-translation.md). The trait-translation layer behind the custom-agents surface: a per-trait gate (express / afford / drop / skip) and the first new trait, `surface` (delegate / primary), both shipped; remaining lanes deferred. It is no longer in this frozen tree.
- `harness-capability-matrix.md`, `harness-invocation-matrix.md`, `acme-coupling-inventory.md`: supporting matrices and inventories. `harness-invocation-matrix.md` (verified 2026-06-30) is the one the file-format research never had: how a custom agent is actually invoked on each harness, and which harnesses let one run as the session primary. It corrects four invocation-axis conclusions the earlier research got wrong (it under-claimed Claude Code, and a shallow follow-up over-claimed Cursor, Codex, and Pi on run-as-primary).
