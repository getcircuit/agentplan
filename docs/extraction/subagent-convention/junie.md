# Junie (JetBrains) subagent convention

Research date: 2026-06-26. All findings labeled with source URL and date.
Primary source is the official Junie CLI docs, which were last updated 26 June 2026
(the page footer reads "26 June 2026").

Junie is closed source: `github.com/JetBrains/junie` is a distribution and update
registry, not the agent's source code, so the scanning implementation cannot be
read directly. Findings below come from official docs, not code inspection.

## THE CRITICAL QUESTION: does Junie load `.agents/agents/foo.md`?

Verdict: almost certainly NO (top-level only), but UNCERTAIN from docs alone.

Evidence:

- The docs say: "Junie CLI looks for custom subagent `*.md` files in the following
  locations" and then lists directory paths. The glob is `*.md`, not `**/*.md`.
  A single-star `*.md` glob matches only direct children of each listed directory,
  not nested subdirectories. There is zero language in the docs about recursion,
  nesting, subdirectories, or descending into child folders.
  (https://junie.jetbrains.com/docs/junie-cli-subagents.html, 2026-06-26)
- Every example places the `.md` file directly in the agents directory
  (e.g. `.junie/agents/changelog.md`), never in a nested subfolder.
  (same source)
- No doc page (subagents, extensions, IDE plugin, AGENTS.md/guidelines) mentions
  recursive agent discovery. The extensions doc does not document an extension
  `agents/` scan depth either.
  (https://junie.jetbrains.com/docs/junie-cli-extensions.html, 2026-06-26)

Why still UNCERTAIN: the docs describe behavior, not the literal glob the loader
runs. JetBrains did not publish the scanning code, so "the docs print `*.md`" is
strong but not conclusive proof that the implementation does not recurse. There is
a small residual risk the loader uses a recursive walk internally.

Practical takeaway for using `.agents/agents/` as a private source: the placement
is most likely safe (Junie would read `.agents/route-reviewer.md` but not
`.agents/agents/route-reviewer.md`), but treat it as "very likely safe, not
docs-guaranteed." If a hard guarantee is required, prefer a directory Junie does
not scan at all (anything other than `.agents/` and `.junie/agents/`), since
`.agents/agents/` relies on the loader being non-recursive. A cheap empirical
confirmation: drop a sentinel agent at `.agents/agents/sentinel.md` with a unique
name and check whether Junie's subagent discovery lists it.

## 1. Subagent directories and precedence

Junie CLI looks for custom subagent `*.md` files in these locations
(https://junie.jetbrains.com/docs/junie-cli-subagents.html, 2026-06-26):

- Project scope: `<projectRoot>/.junie/agents/`
- Project scope: `<projectRoot>/.agents/`
- User scope: `~/.junie/agents/` (macOS/Linux) or `%USERPROFILE%\.junie\agents\` (Windows)
- User scope: `~/.agents/` (macOS/Linux) or `%USERPROFILE%\.agents\` (Windows)

So Junie DOES read bare `.agents/*.md` directly as agents. `.agents/` is treated
identically to `.junie/agents/`; no subdirectory is required or expected. The
`.junie/` variant is listed first within each scope and is the canonical/preferred
location (it is where the import feature writes, and where all examples live).

Precedence: the docs list the directories in the order above (project before user,
`.junie/agents/` before `.agents/` within each scope) but do NOT explicitly state
a conflict-resolution / override rule when two directories define the same agent
name. Treat project scope as overriding user scope and `.junie/agents/` as the
canonical surface, but the exact tie-break on duplicate names is UNCERTAIN from
docs.

## 2. File format and frontmatter fields

Subagent files are Markdown with YAML frontmatter (metadata) followed by the prompt
body, which becomes the subagent's system prompt
(https://junie.jetbrains.com/docs/junie-cli-subagents.html, 2026-06-26).

Full frontmatter field list:

| Field                 | Type         | Required | Restricts capability?              | Notes                                                                                                               |
| --------------------- | ------------ | -------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `name`                | String       | no       | no                                 | Subagent name; defaults to filename without extension. Must match `[a-z][a-z0-9-]*`.                                |
| `description`         | String       | YES      | no                                 | Used by the main agent to decide when to delegate.                                                                  |
| `tools`               | List<String> | no       | YES (allowlist)                    | If present and non-empty, an allowlist of tool groups; everything else is banned by default.                        |
| `disallowedTools`     | List<String> | no       | YES (denylist)                     | Denylist of tool groups; applied after `tools` filtering.                                                           |
| `mcpServers`          | List<String> | no       | YES (allowlist)                    | If present and non-empty, only those MCP servers are exposed; empty/omitted keeps all configured servers.           |
| `model`               | String       | no       | no (changes model, not capability) | Default model for this subagent. Aliases like `sonnet`, `opus`, `grok`, and `custom:<profile-id>` may be supported. |
| `reasoningLevel`      | String       | no       | no                                 | Reasoning override (low/medium/high). `effort` is an accepted alias and takes precedence if both present.           |
| `maxTurns`            | Int          | no       | YES (caps steps)                   | Positive integer cap on turns before the subagent must finish; overrides default step limit.                        |
| `skills`              | List<String> | no       | no (adds skills)                   | Agent skill IDs/names to load for the subagent worker.                                                              |
| `allowPromptArgument` | Boolean      | no       | no                                 | If true, exposes a `$prompt` argument; unreferenced user request is appended as `User Input: ...`.                  |

Capability-RESTRICTING fields: `tools` (allowlist), `disallowedTools` (denylist),
`mcpServers` (allowlist), `maxTurns` (step cap). The others (`model`,
`reasoningLevel`, `skills`, `allowPromptArgument`, `name`, `description`) tune
behavior or routing but do not restrict what the subagent is permitted to do.

Built-in tool group labels usable in `tools` / `disallowedTools`:
`Read`, `Bash`, `Glob`, `Grep`, `Write`, `Edit`, `WebSearch`, `AskUserQuestion`,
plus tools provided by MCP servers. (Note: "Glob" here is a tool-group label, not
evidence about directory scanning.)

Example (read-only reviewer):

```yaml
---
description: 'Review a change and propose a safe patch'
name: 'code-review-helper'
tools: ['Read', 'Grep', 'Edit']
disallowedTools: ['Bash', 'WebSearch']
mcpServers: ['github']
model: 'sonnet'
reasoningLevel: 'high'
maxTurns: 20
skills: ['kotlin', 'writerside']
allowPromptArgument: true
---
```

## 3. "Import sibling agents" behavior

One-time suggestion, NOT continuous auto-load
(https://junie.jetbrains.com/docs/junie-cli-subagents.html, 2026-06-26):

> "If your project already has agent files from other tools (`.cursor/agents/`,
> `.claude/agents/`, or `.codex/agents/`), Junie CLI detects such files when
> opening the project and suggests importing them into Junie's `.junie/agents/`
> directory automatically."

So Junie detects `.cursor/agents/`, `.claude/agents/`, and `.codex/agents/` on
project open and offers to copy/import them into `.junie/agents/`. It is a
suggestion-based import (a migration prompt), not a live mirror. Junie does not
continuously read those sibling directories as active subagent sources; only its
own `.junie/agents/` and `.agents/` directories are scanned at runtime.

## 4. Does Junie read bare `.agents/*.md` as agents, or expect a subdir?

Bare `.agents/*.md` files are read directly as subagents. No subdirectory is
required. `.agents/` and `.junie/agents/` are documented as equivalent locations:
"Subagents are Markdown files with YAML metadata stored in the `.junie/agents/` or
`.agents/` directory."
(https://junie.jetbrains.com/docs/junie-cli-subagents.html, 2026-06-26)

This is the reason `.agents/agents/foo.md` is the concern: a file there is one
level deeper than what Junie scans, so it is loaded only if the scan recurses
(see the critical question above).

## Sources

- Custom subagents | Junie Documentation — JetBrains, footer dated 26 June 2026
  https://junie.jetbrains.com/docs/junie-cli-subagents.html (accessed 2026-06-26)
- Add and configure extensions | Junie Documentation — JetBrains
  https://junie.jetbrains.com/docs/junie-cli-extensions.html (accessed 2026-06-26)
- Junie by JetBrains | AI Assistant Documentation
  https://www.jetbrains.com/help/ai-assistant/junie-agent.html (accessed 2026-06-26)
- JetBrains/junie (distribution registry, confirms Junie is closed source)
  https://github.com/JetBrains/junie (accessed 2026-06-26)
