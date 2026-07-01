# Cursor subagent convention

Harness: Cursor (the AI code editor) and its agent.
Research date: 2026-06-26. Every claim below is followed by its source URL and that access date.
Canonical docs host: `cursor.com/docs`. Primary source for this doc is the Subagents page, fetched in both rendered (`/docs/subagents`) and markdown (`/docs/subagents.md`) forms.

## Summary (answers to the focus questions)

- No `tools` field. Cursor subagent frontmatter has no `tools` field. Capability is constrained by `readonly` and `model`, not by a per-agent tool allowlist. Confirmed.
- `.claude/agents` and `.codex/agents` are recognized as valid subagent locations inside Cursor (labeled "Claude compatibility" / "Codex compatibility"). Cursor loads agents from them, not merely discovers them: the docs give them an explicit precedence rule against `.cursor/`, which only matters if they are actually loaded. Confirmed that they are loaded.
- Format caveat (important): the docs say a subagent is "a markdown file with YAML frontmatter" and present that format uniformly for all three directories. There is NO mention of parsing Codex's native TOML agent format. So `.codex/agents/` is treated as a markdown-YAML location, not as a TOML parser. Writing a Markdown+YAML agent into `.codex/agents/` is what Cursor expects; a Codex-native TOML agent file is NOT documented as parseable by Cursor. The docs are silent on TOML, so "Cursor parses Codex TOML" is unsupported and most likely false. Labeled uncertainty: the docs never explicitly say "TOML is ignored," but they also never claim TOML support, and the only documented format is markdown+YAML.
- Precedence: `.cursor/` wins on name conflict over `.claude/` or `.codex/`. Project scope wins over user scope. Confirmed.
- Recursion: the docs list flat directory locations and say nothing about scanning nested subdirectories for subagents. No evidence of recursive scanning. Labeled uncertainty (undocumented; assume flat).

## 1. File locations

Subagents are markdown files placed in agent directories at two scopes. Source: https://cursor.com/docs/subagents (accessed 2026-06-26).

Project scope (current project only):

- `.cursor/agents/`
- `.claude/agents/` ("Claude compatibility")
- `.codex/agents/` ("Codex compatibility")

User scope (all projects for current user):

- `~/.cursor/agents/`
- `~/.claude/agents/` ("Claude compatibility")
- `~/.codex/agents/` ("Codex compatibility")

The docs also state subagents can be created manually "by adding markdown files to `.cursor/agents/` (project) or `~/.cursor/agents/` (user)." Source: https://cursor.com/docs/subagents.md (accessed 2026-06-26).

## 2. Frontmatter fields

"Each subagent is a markdown file with YAML frontmatter" followed by the prompt body. Source: https://cursor.com/docs/subagents.md (accessed 2026-06-26).

Documented fields (all optional):

- `name` (string): display name and identifier. Lowercase letters/hyphens. Defaults to a value derived from the filename when omitted.
- `description` (string): short description that guides the parent Agent's delegation decision (used as the Task tool hint). The docs emphasize refining this field because it "determines when Agent delegates to your subagent."
- `model` (string): model choice. Default `inherit`. Can be `inherit` or a specific model id (docs example values include forms like `composer-2` / a specific model id).
- `readonly` (boolean): default `false`. "If `true`, the subagent runs with restricted write permissions (no file edits, no state-changing shell commands)."
- `is_background` (boolean): default `false`. "If `true`, the subagent runs in the background without blocking the parent."

Source for all of the above: https://cursor.com/docs/subagents and https://cursor.com/docs/subagents.md (accessed 2026-06-26).

There is NO `tools` field in the documented frontmatter. Source: https://cursor.com/docs/subagents.md (no `tools` key appears in the field list or examples; accessed 2026-06-26).

Example frontmatter shown in the docs (security-auditor pattern), verbatim shape:

```markdown
---
name: security-auditor
description: Security specialist. Use when implementing auth, payments, or handling sensitive data.
model: inherit
readonly: true
---
```

Source: https://cursor.com/docs/subagents (accessed 2026-06-26).

## 3. Capability constraints (no `tools` field, so how is an agent restricted?)

Because Cursor has no per-agent `tools` allowlist, capability is shaped by two levers:

- `readonly: true` removes write capability: "no file edits, no state-changing shell commands." This is the primary mechanism for sandboxing an agent (for example a reviewer or auditor that should not mutate the repo). Source: https://cursor.com/docs/subagents (accessed 2026-06-26).
- `model` selects which model executes the subagent (or `inherit`). Source: https://cursor.com/docs/subagents (accessed 2026-06-26).

A subagent otherwise inherits the parent agent's tool surface; there is no documented way to grant or deny individual tools per subagent. Inference from the absence of a `tools` field plus the documented `readonly` semantics; labeled as inference, 2026-06-26.

## 4. Cross-read: does Cursor actually LOAD `.claude` / `.codex` agents?

Yes, Cursor loads them, not just lists them. The docs enumerate `.claude/agents/`, `.codex/agents/`, and their `~/` user-scope variants as supported subagent locations and then give an explicit conflict-resolution rule between them and `.cursor/`. A precedence rule across these directories is only meaningful if Cursor is reading agents from all of them. Source: https://cursor.com/docs/subagents (accessed 2026-06-26).

Verbatim precedence sentence: "Project subagents take precedence when names conflict. When multiple locations contain subagents with the same name, `.cursor/` takes precedence over `.claude/` or `.codex/`." Source: https://cursor.com/docs/subagents (accessed 2026-06-26).

Practical consequence for Agentplan: an agent written to `.claude/agents/` IS exposed to Cursor (Cursor will load it), as long as it is a markdown file with YAML frontmatter that fits Cursor's field set. A single markdown+YAML agent file can therefore be shared across Cursor and Claude Code via the `.claude/agents/` path.

### Codex TOML caveat (do not overclaim)

- The only file format the Cursor docs describe for any of these directories is markdown with YAML frontmatter. The docs never mention TOML. Source: https://cursor.com/docs/subagents.md (accessed 2026-06-26).
- Codex's own native subagent format is TOML in `.codex/agents/` (per third-party reporting, e.g. Simon Willison, https://simonwillison.net/2026/Mar/16/codex-subagents/, accessed 2026-06-26). Cursor pointing at `.codex/agents/` is therefore a path-compatibility gesture, not a guarantee that Cursor parses Codex's TOML schema.
- Conclusion: treat Cursor's `.codex/agents/` support as "reads markdown+YAML agents placed there," NOT "parses Codex TOML agents." A Codex-native TOML agent is not documented as loadable by Cursor. Labeled uncertainty: the docs do not explicitly state TOML is ignored, but provide zero evidence of TOML parsing.

## 5. Precedence (full)

- Name conflict across format dirs: `.cursor/` > `.claude/` > `.codex/` (the docs phrase it as `.cursor/` taking precedence over `.claude/` or `.codex/`; relative ordering of `.claude` vs `.codex` is not spelled out beyond both losing to `.cursor`). Source: https://cursor.com/docs/subagents (accessed 2026-06-26).
- Scope: project subagents take precedence over user subagents on name conflict ("Project subagents take precedence when names conflict"). Source: https://cursor.com/docs/subagents (accessed 2026-06-26).

## 6. Recursion

The docs list flat agent directories and contain no statement about scanning nested subdirectories under `*/agents/` for subagent files. No evidence of recursive discovery. Labeled uncertainty: undocumented; safest assumption is flat, single-level scanning of each `agents/` directory. Source: https://cursor.com/docs/subagents and https://cursor.com/docs/subagents.md (accessed 2026-06-26).

## Sources

- https://cursor.com/docs/subagents (accessed 2026-06-26)
- https://cursor.com/docs/subagents.md (accessed 2026-06-26)
- https://simonwillison.net/2026/Mar/16/codex-subagents/ (accessed 2026-06-26) — third-party, used only for Codex's native TOML format claim, not for Cursor behavior.
