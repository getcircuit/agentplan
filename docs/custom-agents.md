---
description: 'Write an agentplan custom agent (subagent) once and render it for every harness: frontmatter fields, what each harness receives, readonly and launchable handling, sources, and diagnostics.'
---

# agentplan custom agents

A custom agent, or subagent, is one Markdown file: YAML frontmatter plus a body
that is the agent's system prompt. agentplan reads it once and writes it in
each enabled harness's own subagent format.

## Quick start

Save this as `.agentplan/agents/code-reviewer.md`:

```markdown
---
name: code-reviewer
description: Reviews a diff for correctness and style. Use after implementing a change.
readonly: true
---

You are a code reviewer. Read the diff and report concrete issues on
correctness, security, and maintainability. Cite the file and line. Do not
edit files.
```

Run `agentplan generate`. The agent appears in each enabled harness that can
enforce `readonly`; the others skip it with a warning.

## Frontmatter reference

| Field         | Required | Type              | Default | Notes                                                              |
| ------------- | -------- | ----------------- | ------- | ------------------------------------------------------------------ |
| `name`        | yes      | string            |         | Must equal the filename stem; unique across all sources            |
| `description` | yes      | string            |         | Tells the main agent when to delegate to this one                  |
| `readonly`    | no       | `true` or `false` | `false` | `true` forbids edits and state-changing commands                   |
| `launchable`  | no       | `true` or `false` | `false` | `true` also lets a session start with this agent as its main agent |
| body          | yes      | Markdown          |         | The system prompt, after the closing `---`; must not be empty      |

The filename stem is the name without `.md` or `.agent.md`, so
`code-reviewer.md` and `code-reviewer.agent.md` both need
`name: code-reviewer`.

## What each harness gets

The table lists the file and fields each harness receives. `Skip` means a
`readonly: true` agent is withheld from that harness, and `Drop` means
`launchable: true` is ignored there. Reads names the other harnesses' folders
a harness also loads agents from, and Extension gate the folder that must
exist before Pi receives agents.

<!-- BEGIN GENERATED custom-agent-support-table (yarn gen:support-table) -->

| Harness       | Artifact                           | Name         | Description         | Launchable                                           | Read-only                                                                                                                                                                                                                                                                                                 | Reads                  | Extension gate                                                      |
| ------------- | ---------------------------------- | ------------ | ------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------- |
| `opencode`    | `.opencode/agents/<name>.md`       | filename     | field `description` | `mode`: `false` → `subagent`; `mode`: `true` → `all` | `permission.*` = `deny`, `permission.read` = `allow`, `permission.glob` = `allow`, `permission.grep` = `allow`, `permission.list` = `allow`, `permission.lsp` = `allow`, `permission.webfetch` = `allow`, `permission.websearch` = `allow`, `permission.skill` = `allow`, `permission.question` = `allow` | —                      | —                                                                   |
| `claude-code` | `.claude/agents/<name>.md`         | field `name` | field `description` | `claude --agent <name>`                              | `tools` = `Read, Grep, Glob`                                                                                                                                                                                                                                                                              | —                      | —                                                                   |
| `codex`       | `.codex/agents/<name>.toml` (TOML) | field `name` | field `description` | Drop                                                 | Skip                                                                                                                                                                                                                                                                                                      | —                      | —                                                                   |
| `cursor`      | `.cursor/agents/<name>.md`         | field `name` | field `description` | Drop                                                 | field `readonly`                                                                                                                                                                                                                                                                                          | `claude-code`, `codex` | —                                                                   |
| `junie`       | `.junie/agents/<name>.md`          | field `name` | field `description` | Drop                                                 | Skip                                                                                                                                                                                                                                                                                                      | —                      | —                                                                   |
| `gemini`      | `.gemini/agents/<name>.md`         | field `name` | field `description` | Drop                                                 | Skip                                                                                                                                                                                                                                                                                                      | —                      | —                                                                   |
| `copilot`     | `.github/agents/<name>.agent.md`   | field `name` | field `description` | `copilot --agent=<name>`                             | `tools` = `read, search`                                                                                                                                                                                                                                                                                  | —                      | —                                                                   |
| `pi`          | `.pi/agents/<name>.md`             | filename     | field `description` | Drop                                                 | Skip                                                                                                                                                                                                                                                                                                      | —                      | `~/.pi/agent/extensions/subagent/agents` or `PI_CODING_AGENT_DIR/…` |

<!-- END GENERATED custom-agent-support-table -->

For a `readonly: true` agent:

```mermaid
flowchart LR
  S[".agentplan/agents/reviewer.md (readonly: true)"] --> P[parse once]
  P --> A[".claude/agents/reviewer.md"]
  P --> B[".cursor/agents/reviewer.md"]
  P --> C[".opencode/agents/reviewer.md"]
  P --> D[".github/agents/reviewer.agent.md"]
  P -. "cannot enforce readonly" .-> X["withheld with a warning"]
```

- Claude Code and Copilot express `readonly` as a read-only `tools` list,
  OpenCode as `permission` rules, and Cursor as its own `readonly` field.
- Codex, Junie, Gemini, and Pi cannot enforce it, so agentplan withholds the
  agent from them with a `custom-agent-capability-dropped` warning. Writing it
  without the restriction would give it more power than you declared.
- `launchable: true` becomes `mode: all` in OpenCode. Claude Code and Copilot
  have no file field for it, so agentplan prints the launch command
  (`claude --agent <name>`, `copilot --agent=<name>`). Elsewhere the agent is
  written for delegation only, with a notice. Every harness can still delegate
  to a launchable agent.
- Codex receives a TOML file whose `developer_instructions` holds the body.
- Pi receives agents only when its subagent extension is installed under
  `~/.pi/agent/extensions/subagent/agents`, or under `PI_CODING_AGENT_DIR`.

## Unsupported fields

agentplan rejects any other frontmatter key instead of passing it through.
Keys like `model` and `tools` hold values that mean different things in each
harness, and silently dropping an unknown key could drop a restriction.

| You wrote                                        | Code                               |
| ------------------------------------------------ | ---------------------------------- |
| `model`, `tools`, `mcpServers`, or any other key | `custom-agent-unknown-field`       |
| A list where a single value belongs              | `custom-agent-invalid-field-shape` |
| `readonly` other than `true` or `false`          | `custom-agent-invalid-readonly`    |
| `launchable` other than `true` or `false`        | `custom-agent-invalid-launchable`  |

To ship a harness-specific agent file anyway, copy it verbatim with
[`sources.harnessFiles`](usage.md#sourcesharnessfiles), for example into `.cursor/agents/`.

## Sources

agentplan always reads `.agentplan/agents/`, one level deep. Add more with
`sources.customAgents`, a list of folders, files, or globs that `extends`
inherits:

```jsonc
{
  "sources": {
    "customAgents": ["*/.agentplan/agents", "team-agents/*.md"],
  },
}
```

A folder contributes every agent file in it; a file or glob contributes what
it matches. A pattern may have one wildcard directory segment, which skips
hidden directories. A source must not overlap a folder agentplan writes to,
such as `.claude/agents`.

## Diagnostics

Errors, the codes down to `source-output-overlap`, stop `generate` before it
writes anything.

| Code                                  | Meaning                                                                | Fix                                           |
| ------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------- |
| `custom-agent-invalid-frontmatter`    | The file has no `---` frontmatter block                                | Start the file with frontmatter               |
| `custom-agent-missing-name`           | No `name`                                                              | Add `name`                                    |
| `custom-agent-missing-description`    | No `description`                                                       | Add `description`                             |
| `custom-agent-missing-body`           | The body is empty                                                      | Write the system prompt below the frontmatter |
| `custom-agent-unknown-field`          | A key outside the four supported fields                                | Remove it                                     |
| `custom-agent-invalid-field-shape`    | A field holds a list                                                   | Use a single value                            |
| `custom-agent-invalid-readonly`       | `readonly` is not `true` or `false`                                    | Fix the value                                 |
| `custom-agent-invalid-launchable`     | `launchable` is not `true` or `false`                                  | Fix the value                                 |
| `custom-agent-name-filename-mismatch` | `name` differs from the filename stem                                  | Rename the file or the agent                  |
| `custom-agent-duplicate-name`         | Two source files use one `name`                                        | Rename one                                    |
| `custom-agent-reserved-file`          | The file is named `AGENTS.md`, `CLAUDE.md`, or `GEMINI.md`             | Rename it                                     |
| `custom-agent-reader-conflict`        | A harness that reads this folder cannot enforce `readonly`             | Disable that harness                          |
| `source-output-overlap`               | A source overlaps a folder agentplan writes                            | Point the source at your own folder           |
| `custom-agent-capability-dropped`     | Warning: agent withheld from a harness (`readonly`)                    | None needed; see the support table            |
| `custom-agent-launchable-afford`      | Notice: start a session with the printed command                       | None needed                                   |
| `custom-agent-launchable-dropped`     | Notice: the harness cannot launch it; written for delegation only      | None needed                                   |
| `custom-agent-not-generated`          | `doctor` error: an agent file has no lock record yet                   | Run `agentplan generate`                      |
| `custom-agent-file-unowned`           | `doctor` warning: an agent's path holds a file agentplan did not write | Move the file aside or rename the agent       |
| `custom-agent-orphaned-record`        | `doctor` error: a lock record points at an agent no longer wanted      | Run `agentplan generate`                      |
| `custom-agent-several-definitions`    | Error: a harness would load several definitions of one agent           | Report it; this is an adapter bug             |

## How it works

agentplan parses each source file once. Each harness adapter declares how it
receives each field: as a native field, as the file name, as a launch command,
or not at all. What happens when a harness cannot receive a field depends on
the field, not the harness:

- A field that restricts capability, `readonly`, withholds the agent from that
  harness. Writing it without the restriction would grant more than you
  declared.
- A field that only adds a way to use the agent, `launchable`, is dropped with a notice,
  or shown as a launch command where the harness supports it outside the file.
- A field whose value is a harness-specific token, such as `model` or `tools`,
  is rejected at parse. A wrong translation would be a valid but different
  value, and nothing would catch it.

Every harness gets its own file in its own folder, and every harness prefers
its own folder over folders it borrows. Cursor also reads `.claude/agents` and
`.codex/agents`, but its own `.cursor/agents` copy takes precedence, so each
harness sees one definition per agent. Because a borrowed folder exposes an
agent to the reading harness, agentplan checks that every reader can enforce
`readonly`; if one cannot, it stops with `custom-agent-reader-conflict`.

The lock records each written file separately, as
`custom-agent:<surface>:<name>`. agentplan rewrites a file only while it
matches the lock, removes a file when its agent or harness goes away, and never
removes a file it did not write. You can keep your own agents in the same
folders.
