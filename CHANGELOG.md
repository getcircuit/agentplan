# Changelog













## 2.2.0
<sub>2026-12-23</sub>

- *(minor)*
  Add the `antigravity` harness for project instructions and skills, plus home instructions, skills and MCP servers. Home instruction sources can no longer specify `"harnesses": ["gemini"]` because Antigravity also reads `~/.gemini/GEMINI.md` — remove that filter to share the source with all active harnesses or move the filtered source to a project config. Automatic Gemini CLI detection now requires a CLI-specific file under `~/.gemini` such as `settings.json`; set `"harnesses": { "gemini": "enabled" }` to enable it explicitly.

  Disabling any harness now removes a skills symlink such as `.claude/skills` or `.junie/skills` only if the lock recorded it.

## 2.1.3
<sub>2026-12-22</sub>

- *(patch)*
  An exact skill name in `skills` now beats a `skillset:<name>` key, so `"team-ask": "enabled"` turns on one skill of a disabled skillset. A name with `*`, such as `team-*`, still ranks below a skillset.

## 2.1.2
<sub>2026-12-21</sub>

- *(patch)*
  `doctor` no longer warns that Codex ignores `~/.codex/config.toml` for a home config, and a settings or MCP write declined because the file is a symbolic link now names the link and its target.

## 2.1.1
<sub>2026-12-21</sub>

- *(patch)*
  TOML files that hold an array spanning several lines, such as the plugin settings the Codex app writes to `~/.codex/config.toml`, no longer block MCP and settings updates.

## 2.1.0
<sub>2026-12-21</sub>

- *(minor)*
  A config in your home folder now writes each agent's user-level instruction file, such as `~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md` and `~/.gemini/GEMINI.md`, instead of `~/AGENTS.md` and `~/CLAUDE.md`, and removes those two if agentplan wrote them. An instruction source there can target `copilot`, whose file is `~/.copilot/copilot-instructions.md`, but not `junie`, whose user-level file is an `AGENTS.md`. `list --json` and `doctor --json` report those files under `homeInstructions`, and the first `generate --json` with no config prints `starter: true`. Config discovery walks up through Git repos again and stops before your home folder, so a repo inside a workspace folder finds the workspace's config. A first `generate` with no config writes only the starter config and stops; the dashboard's regenerate refuses a missing config. `generate` and `doctor` warn when a skills bridge path holds something agentplan did not create, the secrets warning stays on when git fails inside a repository, and `skills list` no longer calls a home config's skills unmanaged.

## 2.0.5
<sub>2026-12-07</sub>

- *(patch)*
  `generate --dry-run` reports MCP entries and settings keys the way the real run does: one already on disk is unchanged, and an edited one is preserved, instead of every entry showing as written.

## 2.0.4
<sub>2026-12-07</sub>

- *(patch)*
  `agentplan <command> --help` prints that command's usage and flags, and works alongside its flags. A command given an argument it does not take now exits 1 instead of ignoring it. `generate` and `doctor` warn (`bridge-unowned`) when a hand-written bridge such as `CLAUDE.md` keeps the generated instructions from its harness. Recovery advice in errors and docs keeps your edits, MCP secret guidance names each harness's reference syntax, and `skills list` labels project skills `global` to match the config.

## 2.0.3
<sub>2026-12-07</sub>

- *(patch)*
  `generate --dry-run` now lists the skill packages a real run would copy or remove. Subcommands such as `skills doctor` now show the update notice and upgrade hints like top-level commands.

## 2.0.2
<sub>2026-12-06</sub>

- *(patch)*
  `generate`, `doctor` and the skills commands read the `extends` bases once per run, so a base warning such as a truncated `extends` chain is reported once instead of once per surface, and `doctor` counts it once.

## 2.0.1
<sub>2026-12-06</sub>

- *(patch)*
  Install and update without the GitHub CLI. `install.sh` downloads with `curl` (`curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh`), and `agentplan update` and the update check read public GitHub releases over HTTPS. Neither needs a GitHub login; set `GH_TOKEN` or `GITHUB_TOKEN` to raise the rate limit.

## 2.0.0
<sub>2026-12-06</sub>

- *(major)*
  agentplan 2.0 renames its config around one word for each tool, a harness, replaces skill namespaces with names and paths, and takes over a 1.x project on its first `generate`. See docs/migrating-to-2.0.md.

  - **Upgrading.** The first `agentplan generate` on a project with a 1.x lock takes over everything that lock records and overwrites it with 2.0 output, including edits made after 1.x wrote it: instruction files and bridges, skills bridge links, custom-agent files, harness files, MCP entries and settings keys. A recorded file 2.0 no longer generates is deleted. Commit or back up before upgrading. An edited skill package and an edited settings array element stay yours. `clean`, `doctor`, `list` and `skills generate` grant a 1.x lock no ownership and ask for `generate` first.
  - **Renamed keys.** Root `targets` is now `harnesses`, `sources.files` is now `sources.harnessFiles`, an instruction entry's `targets` is now `harnesses`, the harness id `claudeCode` is now `claude-code`, custom-agent frontmatter `surface: primary` is now `launchable: true` (delete `surface: delegate`), and `agentplan update --target <version>` is now `agentplan update <version>`. An old spelling fails like any unknown key, field, harness id or flag, and the error ends with a sentence naming the 2.0 form plus a pointer to the upgrade guide, eg. `agentplan config has unknown key: targets. agentplan 2.0 renamed it to "harnesses". To upgrade the whole project, run agentplan docs migrating-to-2.0 and follow its steps`. The codes `config-renamed-key`, `custom-agent-renamed-field` and `skill-preference-namespace-key` are gone: those inputs report `config-unknown-key`, `custom-agent-unknown-field` and `skill-preference-unknown-prefix`.
  - **Skill keys.** A key selects a skill by name or by its path from the project root. Rewrite each key with a `:` other than `skillset:`: `ns:*` is `ns/**`, `ns:a/b` is `ns/a/b`, `ns:name` and `*:name` are `name` (or the skill's path when other folders have a skill of that name), `*:a/b` is `*/a/b`, `source:path` is `path/**`, and `local:`, `workspace:` and `root:` keys are the skill's name or path. From least to most specific: `*`, a path glob (`**` is the broadest), a name, `skillset:<name>`, then an exact path; within one kind, an exact name beats a glob and `web/*` beats `web/**`. A leading `./` is optional, so your `shared/**` replaces a base's `./shared/**`, and a trailing `/**` also selects the skill at the folder it starts from. The `skill-duplicate-name` warning is gone: `skills list` shows a skipped duplicate as `shadowed`. `skills list --json` entries drop `namespace` and `source`; `sourcePath` identifies a skill.
  - **Stricter config.** `generate` and `doctor` reject every unknown key at the root, in `sources`, in `sources.skills` and in each `sources.harnessFiles` and `sources.settings` entry. A `skills` value that is not an object, `null` included, is an error in `agentplan.jsonc` and in every `extends` base. `list`, `skills generate`, `skills doctor`, `skills list` and `skills sources` fail like `generate` when an `extends` base is missing or rejected, or when `harnesses` or `mcp` does not resolve. `doctor` fails when `agentplan.jsonc`, the lock or the schema holds a JSON value other than an object. Each base's skill keys and values and its `mcp` servers are checked before the merge, so a later layer cannot hide a base's mistake. `doctor --json` always prints its report, even for a config it cannot read.
  - **Removed.** The flat `sources.global` and `sources.scoped` keys are rejected: move them under `sources.skills`. A `.claude/skills` or `.junie/skills` link that points at an absolute path is replaced only when the 1.x lock records it; otherwise delete it and run `generate`.
  - **Lock.** The lock moves to `schemaVersion` 2 without harness state. `generate`, `skills generate` and `clean` stop without writing on an unreadable lock (restore it, or delete it to rebuild ownership) and on a lock a newer agentplan wrote (upgrade agentplan); `doctor` reports both as errors, with `lock-unreadable` in place of the `lock-shape-*` codes, and `skills doctor` reports them and an older lock as errors. `skills generate` exits 1 when it preserves a skill package, as `generate` does. Once a lock exists, only its records prove ownership: an unrecorded instruction file that starts with the generated header stays yours, with a `bridge-preserve-drifted` warning.
  - **OpenCode MCP.** Servers are written under `mcp.servers` in OpenCode's V2 format, as full entries with `disabled: true` when turned off, and `timeoutMs` sets OpenCode's startup, catalog and execution timeouts. Setting only `enabled`, with or without `timeoutMs`, turns an inherited server off or on and keeps its connection settings, across several `extends` bases too. The first `generate` moves the servers a 1.x lock records from `mcp.<name>` to `mcp.servers.<name>`.
  - **Listing.** `agentplan list` and the dashboard show all eight harnesses with live detection, the gate verdict and its reason (`config`, `detected` or `undetected`). The dashboard shows them even before the first `generate`. Under a 1.x lock, dashboard edits and `skills enable`/`disable` stop without writing until `agentplan generate` has run once.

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
  Delete the dead whole-file MCP engine (every MCP surface now owns only its entries). Removes the whole-file build/plan/status-machine, output-family validators, state projections, and per-surface builders; keeps the per-server mappers, the codex builder chain, and the retired-surface orphan-cleanup channel. Removed always-empty report fields: generate `--json` `mcpArtifacts` and its "MCP artifacts:" text section; list `--json` `mcp.targets`, `skippedUserOwnedArtifacts`, `divergedManagedArtifacts`, `staleManagedArtifacts`, and the "N targets managed, in sync" list line. Retires the `mcp-artifact`, `mcp-preserve`, and `mcp-target-degraded` diagnostic-code families.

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
