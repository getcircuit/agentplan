---
agentplan: minor
---

Add two config-distribution surfaces and per-element ownership of settings arrays.

- `sources.files` distributes whole harness-native files that have no portable equivalent (output styles, statuslines, sandbox configs), owned per file so a source change flows on the next `generate`.
- `sources.settings` owns individual top-level keys inside a harness's own co-authored config. Point `from` at a fragment to own the keys it holds, or narrow with `keys`. Array-valued keys (Claude `permissions.allow`/`deny`) merge per element with the user's own: agentplan owns its elements by content hash, keeps yours, and reports any element it declines to touch rather than clobbering it.
- Adapter-owned surfaces: `mcp`, `settings`, and `nativeFiles` are registry surface kinds alongside `instruction`, `skills`, and `customAgents`, so adding a harness touches only its adapter.
