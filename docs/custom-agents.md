---
description: 'Write an agentplan custom agent (subagent) once and render it for every harness: frontmatter fields, what each harness receives, readonly and surface handling, sources, and diagnostics.'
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

| Field         | Required | Type                    | Default    | Notes                                                         |
| ------------- | -------- | ----------------------- | ---------- | ------------------------------------------------------------- |
| `name`        | yes      | string                  |            | Must equal the filename stem; unique across all sources       |
| `description` | yes      | string                  |            | Tells the main agent when to delegate to this one             |
| `readonly`    | no       | `true` or `false`       | `false`    | `true` forbids edits and state-changing commands              |
| `surface`     | no       | `delegate` or `primary` | `delegate` | `primary` asks for the agent to be able to run a session      |
| body          | yes      | Markdown                |            | The system prompt, after the closing `---`; must not be empty |

The filename stem is the name without `.md` or `.agent.md`, so
`code-reviewer.md` and `code-reviewer.agent.md` both need
`name: code-reviewer`.

## What each harness gets

The [custom-agent support table](../README.md#custom-agent-support) lists the
exact file and fields for every harness. For a `readonly: true` agent:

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
- `surface: primary` becomes `mode: all` in OpenCode. Claude Code and Copilot
  have no file field for it, so agentplan prints the launch command
  (`claude --agent <name>`, `copilot --agent=<name>`). Elsewhere the agent is
  written as a delegate with a notice.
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
| `surface` other than `delegate` or `primary`     | `custom-agent-invalid-surface`     |

To ship a harness-specific agent file anyway, copy it verbatim with
[`sources.files`](usage.md#sourcesfiles), for example into `.cursor/agents/`.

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

| Code                                   | Meaning                                                           | Fix                                              |
| -------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------ |
| `custom-agent-invalid-frontmatter`     | The file has no `---` frontmatter block                           | Start the file with frontmatter                  |
| `custom-agent-missing-name`            | No `name`                                                         | Add `name`                                       |
| `custom-agent-missing-description`     | No `description`                                                  | Add `description`                                |
| `custom-agent-missing-body`            | The body is empty                                                 | Write the system prompt below the frontmatter    |
| `custom-agent-unknown-field`           | A key outside the four supported fields                           | Remove it                                        |
| `custom-agent-invalid-field-shape`     | A field holds a list                                              | Use a single value                               |
| `custom-agent-invalid-readonly`        | `readonly` is not `true` or `false`                               | Fix the value                                    |
| `custom-agent-invalid-surface`         | `surface` is not `delegate` or `primary`                          | Fix the value                                    |
| `custom-agent-name-filename-mismatch`  | `name` differs from the filename stem                             | Rename the file or the agent                     |
| `custom-agent-duplicate-name`          | Two source files use one `name`                                   | Rename one                                       |
| `custom-agent-reserved-file`           | The file is named `AGENTS.md`, `CLAUDE.md`, or `GEMINI.md`        | Rename it                                        |
| `custom-agent-reader-conflict`         | A harness that reads this folder cannot enforce `readonly`        | Disable that harness or drop `readonly`          |
| `source-output-overlap`                | A source overlaps a folder agentplan writes                       | Point the source at your own folder              |
| `custom-agent-capability-dropped`      | Warning: agent withheld from a harness (`readonly`)               | None needed; see the support table               |
| `custom-agent-surface-afford`          | Notice: launch with the printed command for `primary`             | None needed                                      |
| `custom-agent-surface-dropped`         | Notice: harness has no `primary`; written as a delegate           | None needed                                      |
| `custom-agent-target-skipped`          | `doctor` error: a file is not generated yet, or the lock is stale | Run `agentplan generate`                         |
| `custom-agent-owned-entry-stale-claim` | Warning: the lock holds an old whole-file claim on a shared file  | None needed; agentplan leaves the file untouched |

## How it works

agentplan parses each source file once. Each harness adapter declares how it
receives each field: as a native field, as the file name, as a launch command,
or not at all. What happens when a harness cannot receive a field depends on
the field, not the harness:

- A field that restricts capability, `readonly`, withholds the agent from that
  harness. Writing it without the restriction would grant more than you
  declared.
- A field that only changes presentation, `surface`, is dropped with a notice,
  or shown as a launch command where the harness supports it outside the file.
- A field whose value is a harness-specific token, such as `model` or `tools`,
  is rejected at parse. A wrong translation would be a valid but different
  value, and nothing would catch it.

Adding a field means one row in `src/custom-agents/renderers/traits.ts` and one
binding in every adapter.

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
