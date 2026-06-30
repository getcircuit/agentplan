---
description: Cross-harness capability matrix for the standalone agentplan tool. Synthesizes the per-harness research under harness-research/ into one reference for which surfaces (instructions, skills, MCP, custom agents) each harness supports and how agentplan should target them.
---

# Harness Capability Matrix

Synthesis of the per-harness research in [`harness-research/`](harness-research/). Each per-harness file carries the cited source URLs (access date 2026-06-26). This file is the decision-grade summary the extraction design builds on.

Legend: **Y** supported / file-definable, **N** not supported, **~** supported with a caveat (see notes).

## Summary matrix

| Harness        | Detection (home)              | Instructions                                     | Skills                                          | MCP (file, key)                                                                              | Custom agents (path, format)                        |
| -------------- | ----------------------------- | ------------------------------------------------ | ----------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Claude Code    | `~/.claude`, `~/.claude.json` | Y `CLAUDE.md` (ambient)                          | Y `.claude/skills`                              | Y `.mcp.json`, `mcpServers`                                                                  | Y `.claude/agents/*.md` (md+yaml)                   |
| opencode       | `~/.config/opencode`          | Y `AGENTS.md` native (ambient)                   | Y `.opencode/skills`, `.agents/skills`          | Y `opencode.json`, `mcp`                                                                     | Y `.opencode/agent[s]/*.md` (md+yaml)               |
| Codex          | `~/.codex`                    | Y `AGENTS.md` (ambient)                          | Y `~/.codex/skills`                             | Y `.codex/config.toml`, `[mcp_servers.*]`                                                    | ~ `.codex/agents/*.toml` (TOML, not md)             |
| Cursor         | `~/.cursor`                   | Y `AGENTS.md` + `.cursor/rules/*.mdc`            | Y `.cursor/skills`, `.agents/skills`            | Y `.cursor/mcp.json`, `mcpServers`                                                           | Y `.cursor/agents/*.md` (md+yaml)                   |
| Junie          | `~/.junie`, `~/.agents`       | Y `.junie/guidelines.md` / `AGENTS.md`           | Y `.junie/skills`                               | Y `.junie/mcp/mcp.json`, `mcpServers`                                                        | Y `.junie/agents/*.md`, `.agents/*.md` (md+yaml)    |
| Gemini         | `~/.gemini`                   | Y `GEMINI.md` (ambient)                          | N                                               | Y `.gemini/settings.json`, `mcpServers`                                                      | Y `.gemini/agents/*.md` (md+yaml)                   |
| GitHub Copilot | `~/.copilot` (CLI)            | Y `.github/copilot-instructions.md`, `AGENTS.md` | Y (Apr 2026) `.github/skills`, `.claude/skills` | ~ split: CLI `~/.copilot/mcp-config.json` `mcpServers`; VS Code `.vscode/mcp.json` `servers` | Y `.github/agents/*.agent.md` (md+yaml)             |
| Pi             | `~/.pi/agent`, project `.pi`  | Y `AGENTS.md` (ambient, concatenated)            | Y `.pi/skills`, `.agents/skills`                | ~ extension-only (`pi-subagents` `mcp:` prefix)                                              | ~ `.pi/agents/**/*.md` via `pi-subagents` extension |

Currently implemented in agentplan: opencode, Claude Code, Codex, Cursor, Junie, Gemini, GitHub Copilot, Pi (eight agents total).

## Custom agents deep-dive

This is the new surface to design. Findings: custom/subagent definitions are **near-universal and overwhelmingly markdown + YAML frontmatter**, with one TOML outlier (Codex) and two caveated-but-real cases (Copilot's `.agent.md` suffix, Pi's extension dependency).

### Format convergence

| Harness        | Dir (project)                | Dir (global)                     | File         | Body                           | Reads others' dirs?                                         |
| -------------- | ---------------------------- | -------------------------------- | ------------ | ------------------------------ | ----------------------------------------------------------- |
| Claude Code    | `.claude/agents/`            | `~/.claude/agents/`              | `*.md`       | system prompt                  | no                                                          |
| opencode       | `.opencode/agent[s]/`        | `~/.config/opencode/agent[s]/`   | `*.md`       | system prompt                  | reads `.claude` skill layout                                |
| Cursor         | `.cursor/agents/`            | `~/.cursor/agents/`              | `*.md`       | system prompt                  | reads `.claude/agents`, `.codex/agents`                     |
| Junie          | `.junie/agents/`, `.agents/` | `~/.junie/agents/`, `~/.agents/` | `*.md`       | system prompt                  | imports `.cursor`/`.claude`/`.codex` agents                 |
| Gemini         | `.gemini/agents/`            | `~/.gemini/agents/`              | `*.md`       | system prompt                  | no                                                          |
| GitHub Copilot | `.github/agents/`            | `~/.copilot/agents/` (CLI)       | `*.agent.md` | system prompt (max 30k chars)  | no                                                          |
| Pi             | `.pi/agents/**/`             | `~/.pi/agent/agents/`            | `*.md`       | system prompt                  | no (extension)                                              |
| Codex          | `.codex/agents/`             | `~/.codex/agents/`               | `*.toml`     | `developer_instructions` field | reads `.claude`/`.cursor` (Junie-style import, unconfirmed) |

### Frontmatter field union

The canonical fields, with which harnesses honor each:

- `name` (all; Cursor/Junie/Claude/Gemini/Copilot use it as identity; opencode/Pi derive from filename)
- `description` (all; required for matching almost everywhere)
- `model` (Claude, opencode, Cursor, Junie, Gemini, Copilot, Pi; Codex `model`)
- `tools` (Claude, opencode, Junie, Gemini, Copilot, Codex; Cursor inherits all, no field; Pi `tools` with `mcp:` prefixes)
- `mcpServers` / `mcp_servers` (Claude, Junie, Gemini, Codex)
- harness-specific: opencode `mode`/`permission`/`temperature`; Cursor `readonly`/`is_background`; Junie `reasoningLevel`/`maxTurns`/`disallowedTools`/`skills`; Gemini `kind`/`temperature`/`max_turns`/`timeout_mins`; Copilot `target` (vscode|github-copilot)/`handoffs`/`argument-hint`; Codex `developer_instructions`/`model_reasoning_effort`/`sandbox_mode`; Pi `thinking`/`systemPromptMode`/`inheritSkills`/etc.

### Design implication

A single canonical custom-agent source (markdown + a frontmatter superset) can fan out to almost every harness as-is, exactly like the existing skills bridge. The hard cases:

1. **Codex** wants TOML with a `developer_instructions` key, not markdown. agentplan must either (a) translate markdown+frontmatter into `.codex/agents/*.toml`, or (b) declare Codex an unsupported custom-agent target initially. Recommendation: start with (b), add a TOML translator later, mirroring how the Codex MCP adapter already owns a deterministic TOML writer.
2. **Copilot** needs the `.agent.md` suffix and only a single-string `model` (the CLI rejects array syntax). A per-harness filename/field shaper handles this.
3. **Pi** custom agents are extension-provided (`pi-subagents`), not core. Materializing `.pi/agents/*.md` is only useful when the extension is installed. Treat as a best-effort target gated on detection.
4. **Frontmatter divergence**: a passthrough copy works for the body (system prompt) but harness-specific frontmatter keys differ. Simplest correct v1: copy canonical files verbatim into each harness dir (most harnesses ignore unknown keys), like the skills symlink bridge. A field-translation layer is a later enhancement.

Because opencode/Cursor/Junie already read `.claude/agents` or `.agents/`, a symlink-bridge model (canonical `.agents/agents/` plus per-harness symlinks) likely covers the markdown harnesses with near-zero translation, matching the existing skills architecture.

## Per-surface notes that affect adapters

- **Skills**: Gemini is the only harness with no skills concept. Every other harness reads `SKILL.md`, and most read `.claude/skills` or `.agents/skills` directly.
- **MCP key split**: `mcpServers` is the common key (Claude, Cursor, Junie, Gemini, Copilot-CLI, Copilot-cloud). VS Code Copilot uses `servers` in `.vscode/mcp.json`. opencode uses `mcp`. Codex uses `[mcp_servers.*]` TOML tables. agentplan already models this via output families; Copilot needs care because its three surfaces (CLI / cloud agent / VS Code) disagree.
- **Enable/disable in-file**: expressible for opencode (`enabled`), Codex (`enabled`). NOT expressible in-file for Claude (`.mcp.json` has no toggle; lives in settings), Cursor (UI-only), Junie (command-only), Gemini (separate `mcp-server-enablement.json`), Copilot (UI/command/session only). This matches the existing `supportsDisabledEntries` flag in the registry.
- **Instructions ambient flag**: ambient (auto-loaded anywhere) for Claude `CLAUDE.md`, opencode/Codex/Cursor/Pi `AGENTS.md`, Gemini `GEMINI.md`, Copilot `.github/copilot-instructions.md` + `AGENTS.md`. Fixed-location (non-ambient) for Junie `.junie/guidelines.md`. Copilot path-scoped `.github/instructions/*.instructions.md` carry an `applyTo` glob.

## Recommendations

1. **Official supported harness set**: keep the existing six, add **GitHub Copilot** (CLI surface as primary: `~/.copilot` detection, `~/.copilot/mcp-config.json` `mcpServers`; optionally a VS Code `servers` variant later) and **Pi** (detection `~/.pi/agent`, AGENTS.md instructions native, skills bridge, custom agents best-effort via pi-subagents). That is the eight the user named.
2. **Custom-agents surface**: design it as a new `Agent` surface parallel to skills. v1 = verbatim markdown bridge (symlink or copy) to each markdown harness's `agents/` dir, gated per harness. Codex deferred (TOML translator is a later bead). Copilot needs the `.agent.md` suffix shaper. Pi gated on extension detection.
3. **Lead with the `.agents/` convention**: a canonical `.agents/agents/` source mirrors the canonical `.agents/skills/` the workspace already uses, and several harnesses read it directly, minimizing per-harness bridges.
4. **Copilot MCP**: the implemented target is the VS Code surface (`.vscode/mcp.json`, key `servers`, family `vscodeServers`). The CLI surface (`~/.copilot/mcp-config.json`, key `mcpServers`) and the cloud agent surface are documented but not materialized.
5. **Don't over-translate v1**: render only an allowlisted field set (see corrections below). Add field translation and TOML output only when a concrete need appears.

## Corrections from GPT-5.5 adversarial review

A second-opinion review (GPT-5.5, 2026-06-26) flagged the following. These override the looser recommendations above where they conflict.

1. **Copilot is three surfaces, not one MCP target.** VS Code `.vscode/mcp.json` uses top key `servers`; Copilot CLI `~/.copilot/mcp-config.json` uses `mcpServers`; the cloud agent uses `mcpServers` in repo settings (no repo file). A single `mcpServers` renderer writes the wrong key for VS Code and the wrong scope for cloud. Model them as separate surfaces (`copilotCli`, `copilotVscode`, `copilotCloud`); materialize only the file-backed ones (CLI primary in v1, VS Code optional).
2. **No verbatim frontmatter passthrough for custom agents.** "Most harnesses ignore unknown keys" is unproven and is exactly where silent breakage hides (Cursor documents 5 fields and no `tools`; Copilot CLI rejects array `model`; opencode derives identity from filename while Claude/Codex use `name`). v1 = a typed canonical manifest, rendered per harness over a small allowlist (`name`, `description`, body, plus a per-harness validated subset). Not copy-unknown-keys.
3. **Do not bridge into directories another enabled harness already scans.** Cursor reads `.claude/agents` and `.codex/agents`; Junie imports `.cursor`/`.claude`/`.codex` agents. Symlinking the canonical source into every harness dir risks duplicate identities, precedence surprises, and import prompts. Write only each enabled harness's native preferred dir; do not bridge into a dir another enabled harness scans unless conformance tests prove no duplication. This weakens the "lead with `.agents/` symlink" idea: prefer per-harness native dirs with a typed renderer.
4. **Codex custom agents are a translator job.** `.codex/agents/*.toml`, one agent per file, required `name`/`description`/`developer_instructions`. Either defer Codex as a custom-agent target or build a real TOML renderer with tests (multiline `developer_instructions`, `mcp_servers`, `skills.config`). The "Codex reads `.claude`/`.cursor`" note is unconfirmed and must not influence design.
5. **Junie instruction path is stale in the current registry.** It writes legacy `.junie/guidelines.md`; preferred is `.junie/AGENTS.md` (or root `AGENTS.md`). The standalone tool should not default to the legacy path. Fold this fix into the harness-adapter work.
6. **"Ambient anywhere" is over-broad.** Claude `CLAUDE.md`: ancestor files load at launch, descendants load lazily when files there are accessed. This nuance matters for the reserved-file guard (false positives). Keep the `ambient` flag but document the lazy-descendant behavior.
7. **Make the registry data-driven before adding surfaces.** The current `Agent` is MCP-centric: one `mcp`, one `skills`, one instruction bridge. Custom agents, Copilot variants, and any future surface (commands, hooks, rules, prompt files) will turn projections into nested conditionals. Refactor to an explicit `surfaces[]` model: each surface carries `type`, `scope`, `renderer`, `parser/validator`, `detection`, `ownership`, and conformance fixtures. This is a prerequisite, designed in the repo-layout/portability bead.
8. **Broader surface roadmap (not all in scope now).** Custom agents is the user-requested next surface, but a "manifest all agent config" tool will eventually want: instructions/rules (`.github/instructions/*.instructions.md`, `.cursor/rules/*.mdc`), prompt/command files (Gemini TOML commands, Copilot prompt files, Claude commands), hooks, and settings/permissions. Out of scope for this extraction, but the data-driven `surfaces[]` model should make each a later additive entry, and the design should name them as roadmap so the architecture leaves room.
9. **Extraction release mechanics (feed the repo/CI beads).** Zero-npm-install depends on Node 24 type-stripping (pin and document). Committed `ui-dist` needs a reproducibility/drift check in CI. Vendored `jsonc-parser` needs license/provenance/update verification. The standalone repo needs `bin`, versioning, published JSON schema, generated-asset drift checks, fixture-based CI, plus `agentplan init`/`migrate` and `doctor` coverage for every new surface.

### Net design direction after review

- v1 custom-agents: typed canonical manifest -> per-harness native-dir renderer (markdown harnesses: Claude, opencode, Cursor, Junie, Gemini, Copilot-CLI/`.github/agents`, Pi best-effort), allowlisted fields, no verbatim passthrough, no cross-harness dir bridging. Codex deferred (TOML translator later).
- Refactor `Agent` to `surfaces[]` first (prerequisite for both custom-agents and Copilot variants).
- Copilot enters as CLI surface for MCP + `.github/agents` for custom agents + instructions; VS Code/cloud documented, not materialized in v1.
- Conformance/golden tests assert exact path + schema key for every generated artifact, per harness.
