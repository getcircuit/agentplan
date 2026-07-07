---
agentplan: patch
---

Delete the dead whole-file MCP engine (every MCP surface is owned-entry since design-04). Removes the whole-file build/plan/status-machine, output-family validators, state projections, and per-surface builders; keeps the per-server mappers, the codex builder chain, and the retired-surface orphan-cleanup channel. Removed always-empty report fields: generate `--json` `mcpArtifacts` and its "MCP artifacts:" text section; list `--json` `mcp.targets`, `skippedUserOwnedArtifacts`, `divergedManagedArtifacts`, `staleManagedArtifacts`, and the "N targets managed, in sync" list line. Retires the `mcp-artifact`, `mcp-preserve`, and `mcp-target-degraded` diagnostic-code families.

Also fixes a pre-existing hole (present on released 0.8.1): a whole-file lock claim with a malformed or renamed id pointing at an owned-entry MCP file (e.g. `mcp:opencode-old` at `opencode.json`) crashed generate when the surface was enabled and silently deleted the user's file when it was gated off. Generate's orphan cleanup now enforces clean's by-path never-whole-file-delete guard, warns with the new `mcp-owned-entry-stale-claim` code, and drops the stale claim. The dashboard's per-server drift badge is now sourced from per-entry lock proofs (the same judgement doctor makes) instead of the deleted whole-file drift arrays.
