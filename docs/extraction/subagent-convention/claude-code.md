# Claude Code subagent convention

Extraction notes for the Agentplan subagent-convention work. Scope: how Claude Code
discovers, parses, and restricts subagents. Everything below is sourced from official
Anthropic docs unless flagged. No fabrication; uncertainty is labeled inline.

Primary source: Create custom subagents, https://code.claude.com/docs/en/sub-agents (fetched 2026-06-26).
Cross-harness source: Subagents, https://cursor.com/docs/subagents (fetched 2026-06-26).
AGENTS.md standard: https://agents.md/ (referenced 2026-06-26).

## 1. Directories and recursion

Subagent definitions are Markdown files with YAML frontmatter. Scopes, by precedence
(highest first), exactly as documented:

| Location                           | Scope                   | Priority    |
| :--------------------------------- | :---------------------- | :---------- |
| Managed settings `.claude/agents/` | Organization-wide       | 1 (highest) |
| `--agents` CLI flag (JSON)         | Current session         | 2           |
| `.claude/agents/`                  | Current project         | 3           |
| `~/.claude/agents/`                | All your projects       | 4           |
| Plugin `agents/` directory         | Where plugin is enabled | 5 (lowest)  |

Source: https://code.claude.com/docs/en/sub-agents (2026-06-26).

### Recursion: CONFIRMED YES

Claude Code scans both `.claude/agents/` and `~/.claude/agents/` recursively. Verbatim:

> "Claude Code scans `.claude/agents/` and `~/.claude/agents/` recursively, so you can
> organize definitions into subfolders such as `agents/review/` or `agents/research/`.
> The subdirectory path does not affect how a subagent is identified or invoked, because
> identity comes only from the `name` frontmatter field."

Source: https://code.claude.com/docs/en/sub-agents (2026-06-26).

Additional discovery behaviors that widen the scanned surface:

- Project subagents are discovered by walking UP from the current working directory, so
  every `.claude/agents/` between cwd and the repo root is scanned. As of v2.1.178, when
  nested directories declare the same `name`, the definition closest to the working
  directory wins.
- Directories added with `--add-dir` are also scanned: a `.claude/agents/` folder inside
  an added directory loads alongside project subagents.
- Plugin `agents/` directories are also scanned recursively, but there a subfolder
  becomes part of the scoped identifier (`agents/review/security.md` in plugin
  `my-plugin` registers as `my-plugin:review:security`). This nesting-into-identifier
  rule applies ONLY to plugins, not to `.claude/agents/` or `~/.claude/agents/`.

Source: https://code.claude.com/docs/en/sub-agents (2026-06-26).

### Implication for a canonical source under any Claude-scanned path

CONFIRMED UNSAFE. Because Claude recurses into every subdirectory of `.claude/agents/`
and `~/.claude/agents/` (and walks up parent `.claude/agents/` dirs, and reads
`--add-dir` ones), any Markdown file with `name` + `description` frontmatter placed
ANYWHERE under those trees is registered as a live subagent. There is no ignore file,
no opt-out marker, and no depth limit documented. A "canonical source" or staging copy
parked inside any Claude-scanned agents tree will be picked up.

Worse, the dedupe is silent within a single scope:

> "Keep `name` values unique across the whole tree: if two files within one scope declare
> the same name, Claude Code keeps one and discards the other without warning."

Source: https://code.claude.com/docs/en/sub-agents (2026-06-26).

So a canonical source that shares a `name` with the materialized agent in the same scope
can silently shadow or be shadowed by it. Keep any canonical/source-of-truth copies
OUTSIDE every `.claude/agents/` and `~/.claude/agents/` tree (and outside `--add-dir`
roots), and materialize generated copies into the agents dir as a build step.

## 2. Frontmatter schema (full field list)

Only `name` and `description` are required. Fields that RESTRICT capability are flagged
[RESTRICTS]. Verbatim from the supported-frontmatter-fields table.

| Field             | Required | Restricts?               | Meaning                                                                                                              |
| :---------------- | :------- | :----------------------- | :------------------------------------------------------------------------------------------------------------------- |
| `name`            | Yes      | no                       | Unique identifier, lowercase letters and hyphens. Hooks receive it as `agent_type`. Filename does NOT have to match. |
| `description`     | Yes      | no                       | When Claude should delegate to this subagent. Drives automatic delegation.                                           |
| `tools`           | No       | [RESTRICTS] allowlist    | Tools the subagent can use. Inherits ALL tools if omitted. To preload Skills use `skills`, not `Skill` here.         |
| `disallowedTools` | No       | [RESTRICTS] denylist     | Tools to deny, removed from the inherited or specified list.                                                         |
| `model`           | No       | no (selection)           | `sonnet`, `opus`, `haiku`, `fable`, a full model ID (e.g. `claude-opus-4-8`), or `inherit`. Defaults to `inherit`.   |
| `permissionMode`  | No       | [RESTRICTS] (or loosens) | `default`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`, or `plan`. Ignored for plugin subagents.           |
| `maxTurns`        | No       | [RESTRICTS]              | Max agentic turns before the subagent stops.                                                                         |
| `skills`          | No       | no                       | Skills to PRELOAD into context at startup (full content injected). Does not gate which skills are reachable.         |
| `mcpServers`      | No       | no (grants)              | MCP servers available to this subagent; inline definition or name reference. Ignored for plugin subagents.           |
| `hooks`           | No       | depends                  | Lifecycle hooks scoped to this subagent. Can enforce restrictions via PreToolUse. Ignored for plugin subagents.      |
| `memory`          | No       | no                       | Persistent memory scope: `user`, `project`, or `local`. Auto-enables Read/Write/Edit.                                |
| `background`      | No       | no                       | `true` to always run as a background task. Default `false`.                                                          |
| `effort`          | No       | no                       | Effort level when active: `low`, `medium`, `high`, `xhigh`, `max`; available levels depend on model.                 |
| `isolation`       | No       | no (isolates)            | `worktree` runs the subagent in a temporary git worktree.                                                            |
| `color`           | No       | no                       | Display color: red, blue, green, yellow, purple, orange, pink, cyan.                                                 |
| `initialPrompt`   | No       | no                       | Auto-submitted first user turn when run as main session agent via `--agent`/`agent` setting.                         |

Source: https://code.claude.com/docs/en/sub-agents (2026-06-26).

Notes on the restricting fields:

- `tools` is an allowlist; `disallowedTools` is a denylist. If both are set,
  `disallowedTools` is applied first, then `tools` resolves against the remaining pool.
  A tool listed in both is removed. Both accept MCP server-level patterns
  (`mcp__<server>`, `mcp__<server>__*`, and `mcp__*` in disallowedTools).
- `permissionMode` is bidirectional: `plan`/`dontAsk` restrict, `bypassPermissions`/
  `acceptEdits`/`auto` loosen. A parent on `bypassPermissions` or `acceptEdits` takes
  precedence and cannot be overridden by the child. Plugin subagents ignore it.
- Several tools are never available to subagents regardless of `tools`:
  `AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode` (unless `permissionMode: plan`),
  `ScheduleWakeup`, `WaitForMcpServers`.
- `--agents` CLI JSON accepts the SAME fields plus `prompt` and `initialPrompt`; `prompt`
  is the equivalent of the Markdown body. Field list per docs: `description`, `prompt`,
  `tools`, `disallowedTools`, `model`, `permissionMode`, `mcpServers`, `hooks`,
  `maxTurns`, `skills`, `initialPrompt`, `memory`, `effort`, `background`, `isolation`,
  `color`.
- Plugin subagents IGNORE `hooks`, `mcpServers`, and `permissionMode` for security
  reasons. This is a plugin-only restriction, not a file-scope one.

Source: https://code.claude.com/docs/en/sub-agents (2026-06-26).

The Markdown body (everything after the frontmatter) becomes the subagent's system
prompt. Subagents receive only that prompt plus basic environment details, not the full
Claude Code system prompt.

## 3. Identity rule: from `name`, not filename

CONFIRMED. Identity comes from the frontmatter `name` field. The docs state directly:

> "identity comes only from the `name` frontmatter field"

and, in the field table for `name`:

> "Unique identifier using lowercase letters and hyphens. ... The filename does not have
> to match"

Source: https://code.claude.com/docs/en/sub-agents (2026-06-26).

The subdirectory path does not affect identity or invocation in the `.claude`/`~/.claude`
scopes. (Plugin scope is the exception: subfolders prefix the scoped identifier.)

## 4. Does Claude read AGENTS.md or `.agents/` for subagents?

NO for subagent DEFINITIONS. Claude Code's subagent docs describe exactly five scopes
(managed `.claude/agents/`, `--agents` JSON, project `.claude/agents/`, user
`~/.claude/agents/`, plugin `agents/`). There is no mention of `AGENTS.md`, an
`.agents/agents` directory, or any AGENTS-convention path as a subagent source.

`AGENTS.md` is a separate, orthogonal concept: it is the cross-tool INSTRUCTION /
context file standard (a README for agents), with no frontmatter and no subagent schema.
Claude Code consumes instruction context through its CLAUDE.md memory hierarchy, not
through `AGENTS.md`, and neither file format defines spawnable subagents. So:

- Subagent definitions: ONLY `.claude/agents/` (and the other four scopes above).
- AGENTS.md / `.agents/`: instruction context, NOT a subagent registry.

Sources: https://code.claude.com/docs/en/sub-agents (2026-06-26); https://agents.md/
(2026-06-26).

UNCERTAINTY: The Acme workspace's own `.agents/` directory is a workspace convention,
not a Claude Code subagent source. Nothing in the official docs makes Claude read
`.agents/agents` as subagents. If Agentplan wants those discoverable by Claude, they must
be materialized into a `.claude/agents/` tree (and, per section 1, that tree is scanned
recursively).

## 5. Is `.claude/agents` Markdown+YAML the de-facto lingua franca?

LARGELY YES, with one precise distinction. Two different things are often conflated:

- INSTRUCTION/context standard: `AGENTS.md` is the cross-tool winner here (open,
  schema-less Markdown, read by 28+ tools including JetBrains Junie, Cursor, VS Code,
  Zed, Aider, and others). This is NOT a subagent format. Source: https://agents.md/
  (2026-06-26).

- SUBAGENT-DEFINITION format: there is no formally ratified cross-vendor spec, but
  Claude Code's Markdown-file-plus-YAML-frontmatter shape is the de-facto reference that
  other harnesses imitate and even cross-read.

Evidence that Claude's subagent format is the lingua franca for definitions:

- It carries the richest field set observed (15+ frontmatter fields:
  tools/disallowedTools allowlist+denylist, model, permissionMode, skills, mcpServers,
  hooks, memory, isolation, effort, background, maxTurns, color, initialPrompt).
- Cursor adopted the same shape (Markdown + YAML frontmatter, `.cursor/agents/` and
  `~/.cursor/agents/`) AND reads Claude's directory as a fallback. Verbatim from Cursor:

  > "Project subagents take precedence when names conflict. When multiple locations
  > contain subagents with the same name, `.cursor/` takes precedence over `.claude/`
  > or `.codex/`."

  So Cursor's resolution order is `.cursor/agents/`, then `.claude/agents/`, then
  `.codex/agents/` (and the same at user level under the home directory).
  Source: https://cursor.com/docs/subagents (2026-06-26).

Caveats / divergences (so a generator does not assume perfect parity):

- Cursor's frontmatter is a SUBSET with different restriction primitives:
  `name`, `description`, `model`, `readonly` (boolean), `is_background` (boolean).
  Cursor uses `readonly: true` instead of Claude's `tools`/`disallowedTools` allowlist,
  and `is_background` instead of Claude's `background`. A file that relies on Claude-only
  fields (hooks, mcpServers, permissionMode, skills, memory, isolation) degrades to "just
  a prompt" in Cursor.
- IDENTITY DIVERGENCE: Cursor's `name` is NOT required and DEFAULTS TO THE FILENAME when
  omitted; Claude REQUIRES `name` and derives identity from it (filename irrelevant). A
  cross-read file should set `name` explicitly to behave identically in both.
  Source: https://cursor.com/docs/subagents (2026-06-26).
- JetBrains Junie is a confirmed AGENTS.md adopter for instructions; the search corpus
  did not surface a documented Junie subagent-DEFINITION directory. UNCERTAIN whether
  Junie cross-reads `.claude/agents` for subagents. Do not assume it does without a
  primary source.

Bottom line: for subagent definitions, target Claude Code's Markdown + YAML frontmatter
shape as the base format, always include an explicit `name`, and treat the richer
restriction fields (tools/disallowedTools/permissionMode/hooks/etc.) as Claude-specific
extensions that other harnesses may ignore rather than honor. AGENTS.md remains the
separate, broader lingua franca for instruction context, not for spawnable subagents.

## Citations

- Create custom subagents, Claude Code Docs: https://code.claude.com/docs/en/sub-agents (fetched 2026-06-26)
- Subagents, Cursor Docs: https://cursor.com/docs/subagents (fetched 2026-06-26)
- AGENTS.md: https://agents.md/ (referenced 2026-06-26)
