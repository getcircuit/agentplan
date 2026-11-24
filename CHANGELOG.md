# Changelog


## 1.0.5
<sub>2026-11-24</sub>

- *(patch)*
  The starter `agentplan.jsonc` now lists every harness in `targets`, enabled when detected on this machine, so a committed config gives every teammate the same files. Releases now go public only after their assets upload.

## 1.0.4
<sub>2026-11-24</sub>

- *(patch)* Correct documentation claims that disagreed with the code, and remove links to files that are not in the repository.
- *(patch)*
  Shorten the README and the user guides served by `agentplan docs`, with diagrams for the config flow, the harness gate and custom-agent output.
- *(patch)*
  Replace the design notes with one architecture guide and add contributor and security guides. The release archive now ships only the guides served by `agentplan docs`.

## 1.0.3
<sub>2026-11-20</sub>

- *(patch)*
  Make development self-contained with public tooling, MIT licensing, packaged upstream notices, and neutral examples. Include browser tests and Svelte type checking in standard validation.

## 1.0.2
<sub>2026-11-20</sub>

- *(patch)*
  Preserve user-edited instructions and configuration file permissions during generation and cleanup. Validate inherited inputs before writing outputs, and retain ownership records during skills-only generation. Include every matching source directory regardless of dotted sibling names. Queue dashboard changes in order and preserve MCP command arguments when editing.

## 1.0.1
<sub>2026-11-19</sub>

- *(patch)* Keep the instruction guide focused on the current configuration syntax.

## 1.0.0
<sub>2026-11-19</sub>

- *(major)*
  Use include and exclude for instruction paths, globs, and arrays. Replace from with include in sources.instructions when upgrading. Generation, doctor, and the dashboard share the same instruction resolution.
- *(minor)*
  Read the Agentplan guides offline with agentplan docs. Run agentplan docs instructions for instruction sources and exclusions.

## 0.13.0
<sub>2026-11-18</sub>

- *(minor)* Allow instruction files to be excluded from all generated instructions or selected harness bridges.

## 0.12.3
<sub>2026-10-07</sub>

- *(patch)* Report incomplete generation when skills need repair, retain safe updates, and shorten the repair diagnostic.

## 0.12.2
<sub>2026-09-28</sub>

- *(patch)*
  Carry a local MCP server's cwd into opencode.json instead of dropping it. A relative value passes through unchanged; opencode resolves it against the directory opencode was started in.

## 0.12.1
<sub>2026-09-24</sub>

- *(patch)*
  Explain preserved runtime skills in generation, status, and doctor, and add a repair command that keeps the original package in a backup.

## 0.12.0
<sub>2026-08-26</sub>

- *(minor)* Expand a leading ~ in settings fragment string values to the generating user's home directory

## 0.11.0
<sub>2026-08-21</sub>

- *(minor)*
  Add a settings surface for Pi: `sources.settings` entries can now target `.pi/settings.json`, which Pi merges over its global settings per project.

## 0.10.4
<sub>2026-08-13</sub>

- *(patch)* Remove workspace-specific documentation and the legacy instruction-marker migration path.

## 0.10.3
<sub>2026-08-13</sub>

- *(patch)* Use the CI token that can push Agentplan release commits.

## 0.10.2
<sub>2026-08-13</sub>

- *(patch)* Report copied runtime skills that are missing ledger ownership.
- *(patch)* Use the CI credential when Bumpy pushes release commits.

## 0.10.1
<sub>2026-08-04</sub>

- *(patch)* Preserve executable file modes when materializing managed skill packages

## 0.10.0
<sub>2026-07-17</sub>

- *(minor)* Add harness-targeted instruction sources.

## 0.9.6
<sub>2026-07-16</sub>

- *(patch)* Stop Agentplan from modifying repository `.gitignore` files.

## 0.9.5
<sub>2026-07-16</sub>

- *(patch)* Consolidate generated skill runtime packages

## 0.9.4
<sub>2026-07-16</sub>

- *(patch)* Notice missing explicit instruction sources

## 0.9.3
<sub>2026-07-15</sub>

- *(patch)* Parse extended Agentplan profiles as JSONC in skill commands

## 0.9.2
<sub>2026-07-15</sub>

- *(patch)* Support nested TOML settings tables

## 0.9.1
<sub>2026-07-15</sub>

- *(patch)*
  Materialize portable custom agents safely through each harness's native trait
  bindings. Make every adapter the sole declaration of its surfaces, and drive MCP,
  settings, custom-agent rendering, and generated support docs from that contract.

## 0.9.0
<sub>2026-07-14</sub>

- *(minor)*
  Add two config-distribution surfaces and per-element ownership of settings arrays.

  - `sources.files` distributes whole harness-native files that have no portable equivalent (output styles, statuslines, sandbox configs), owned per file so a source change flows on the next `generate`.
  - `sources.settings` owns individual top-level keys inside a harness's own co-authored config. Point `from` at a fragment to own the keys it holds, or narrow with `keys`. Array-valued keys (Claude `permissions.allow`/`deny`) merge per element with the user's own: agentplan owns its elements by content hash, keeps yours, and reports any element it declines to touch rather than clobbering it.
  - Adapter-owned surfaces: `mcp`, `settings`, and `nativeFiles` are registry surface kinds alongside `instruction`, `skills`, and `customAgents`, so adding a harness touches only its adapter.

## 0.8.3
<sub>2026-07-07</sub>

- *(patch)* Group repeated doctor diagnostics in text output so related warnings share one affected list.

## 0.8.2
<sub>2026-07-07</sub>

- *(patch)*
  Delete the dead whole-file MCP engine (every MCP surface is owned-entry since design-04). Removes the whole-file build/plan/status-machine, output-family validators, state projections, and per-surface builders; keeps the per-server mappers, the codex builder chain, and the retired-surface orphan-cleanup channel. Removed always-empty report fields: generate `--json` `mcpArtifacts` and its "MCP artifacts:" text section; list `--json` `mcp.targets`, `skippedUserOwnedArtifacts`, `divergedManagedArtifacts`, `staleManagedArtifacts`, and the "N targets managed, in sync" list line. Retires the `mcp-artifact`, `mcp-preserve`, and `mcp-target-degraded` diagnostic-code families.

  Also fixes a pre-existing hole (present on released 0.8.1): a whole-file lock claim with a malformed or renamed id pointing at an owned-entry MCP file (e.g. `mcp:opencode-old` at `opencode.json`) crashed generate when the surface was enabled and silently deleted the user's file when it was gated off. Generate's orphan cleanup now enforces clean's by-path never-whole-file-delete guard, warns with the new `mcp-owned-entry-stale-claim` code, and drops the stale claim. The dashboard's per-server drift badge is now sourced from per-entry lock proofs (the same judgement doctor makes) instead of the deleted whole-file drift arrays.

## 0.8.1
<sub>2026-07-07</sub>

- *(patch)*
  Update notice no longer names a fixed target: it now reads "Update available: X → Y (or newer)", and a successful `agentplan update` refreshes the notice cache with the installed version.

## 0.8.0
<sub>2026-07-07</sub>

- *(minor)*
  Every MCP config file is now managed as individual server entries inside your own file, rather than agentplan generating the whole file: opencode, Gemini, Codex, Claude Code (`.mcp.json`), Cursor (`.cursor/mcp.json`), Junie (`.junie/mcp/mcp.json`), and Copilot/VS Code (`.vscode/mcp.json`). Your settings, comments, hand-added servers, and top-level content like VS Code's `inputs` array are preserved, and existing setups migrate automatically.

## 0.7.1
<sub>2026-07-03</sub>

- *(patch)*
  README: add Contributing (dev setup, `yarn check`, the required bump-file step) and Releasing (merge-to-main bumpy flow, GitHub-release distribution) sections, and link the docs index and per-topic docs.

## 0.7.0
<sub>2026-07-03</sub>

- *(minor)*
  `agentplan doctor --json` is now self-contained: the diagnostics are included in the JSON payload (each with severity, code, message, and fix), and under `--json` nothing is written to stderr — so stdout is exactly the JSON object, with no human-readable findings printed before it.

## 0.6.3
<sub>2026-07-03</sub>

- *(patch)*
  Tighten the update-available notice: "Run `agentplan update` to upgrade." → "Run `agentplan update`." (the heading and command already say it).

## 0.6.2
<sub>2026-07-03</sub>

- *(patch)*
  The custom-agent source↔output guard now flags a glob source that WOULD read a managed output before that output exists (decided by resolution's own rules, so no false positives), and reports one overlap per config entry instead of doubling a resolved file with its literal pattern.

## 0.6.1
<sub>2026-07-02</sub>

- *(patch)*
  Custom-agent file-glob sources resolve through one shared resolver used by agent resolution, both source-output guards, and the state projection, so a wildcard can no longer reach a materialized output past the guard, worktree-shadow copies are dropped, and list/doctor report the files a source actually reads.

## 0.6.0
<sub>2026-07-02</sub>

- *(minor)*
  Custom-agent sources accept file globs and single files, not just directories: a folder contributes its agent files, a glob or file contributes the files it matches. The source↔output guard now also catches a file/file-glob source reaching into a materialized output dir.

## 0.5.1
<sub>2026-07-02</sub>

- *(patch)*
  Harden skills materialization and source resolution: gate proxy writes on declined foreign symlinks, surface unresolvable file: pins in doctor, support wildcard directory segments in source patterns, and add registry surface invariants

## 0.5.0
<sub>2026-07-02</sub>

- *(minor)* Reject materializable paths (harness surfaces) as sources; exempt the universal .agents/skills root
- *(patch)* Accept the agentplan@<version> tag as an update target
- *(patch)* release --upload derives the asset version from the target tag
- *(patch)* Do not record skill ledger ownership for a declined runtime op

## 0.4.1
<sub>2026-07-02</sub>

- *(patch)* Fix ~ and relative path resolution across all config sources (single path resolver)

## 0.4.0
<sub>2026-07-02</sub>

- *(minor)* Automate releases with bumpy (auto-publish on merge to main)
