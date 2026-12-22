# Migrating to agentplan 2.0

agentplan 2.0 renames several config keys, replaces skill namespaces with skill names and paths, and starts a new lock format. Your generated files stay where they are. Most projects need about ten minutes: rename keys until `agentplan doctor` reports no errors, run `agentplan generate` twice, and commit.

No old spelling keeps working. Every old key fails with an error that names its replacement and ends with a pointer to `agentplan docs migrating-to-2.0`, which prints this page. A coding agent that hits the first error can follow that pointer here and do the whole upgrade. To hand the upgrade to an agent, ask it to run `agentplan docs migrating-to-2.0` and follow the steps.

**The first 2.0 `generate` overwrites hand edits to generated files**, such as a note you added to `CLAUDE.md`. Before step 4, `agentplan doctor` lists each such file. Move the edits you want to keep into agentplan's sources first.

## Before you start

- Commit or stash your work, so `git diff` shows exactly what the upgrade changed.
- Upgrade everyone who shares the config at the same time, and pin the version wherever your team pins it. agentplan 1.x and 2.0 cannot share one config:
  - 2.0 rejects the 1.x keys.
  - 1.x silently ignores the 2.0 root keys `harnesses` and `sources.harnessFiles`, so it generates as if every harness were on and no harness files were declared. It also rewrites the lock in the 1.x format, so the next 2.0 `generate` takes everything over again and overwrites what 1.x wrote.
- Install 2.0 with the 1.x CLI: `agentplan update --target 2.0.0`, or `agentplan update` for the latest release.

## 1. Rename the config keys

Change these keys in `agentplan.jsonc` (or `agentplan.json`), in every base config it `extends`, and in your custom-agent files:

| 1.x                                                    | 2.0                                              |
| ------------------------------------------------------ | ------------------------------------------------ |
| root `targets`                                         | `harnesses`                                      |
| `sources.files`                                        | `sources.harnessFiles`                           |
| `sources.instructions[].targets`                       | `sources.instructions[].harnesses`               |
| harness id `claudeCode`, wherever a harness id appears | `claude-code`                                    |
| root `sources.global`, `sources.scoped`                | `sources.skills.global`, `sources.skills.scoped` |
| custom-agent frontmatter `surface: primary`            | `launchable: true`; delete `surface: delegate`   |
| `agentplan update --target <version>` in scripts       | `agentplan update <version>`                     |

Before and after:

```jsonc
// 1.x
{
  "targets": { "claudeCode": "enabled", "codex": "disabled" },
  "sources": {
    "instructions": [{ "include": "docs/claude.md", "targets": ["claudeCode"] }],
    "files": [{ "from": "tools/statusline.sh", "to": ".claude/statusline.sh" }],
  },
}

// 2.0
{
  "harnesses": { "claude-code": "enabled", "codex": "disabled" },
  "sources": {
    "instructions": [{ "include": "docs/claude.md", "harnesses": ["claude-code"] }],
    "harnessFiles": [{ "from": "tools/statusline.sh", "to": ".claude/statusline.sh" }],
  },
}
```

2.0 also rejects any key it does not know at the root, in `sources` and in `sources.skills`. If you kept a key only for another branch or for another tool, remove it.

## 2. Rewrite skill keys

In 1.x every global skill belonged to a namespace that agentplan derived from its folder: the first folder under the project, `workspace` for any dot folder, or the folder name for a source outside the project. Keys such as `frontend:*` or `workspace:skills/review` were written in terms of those namespaces.

2.0 has no namespaces. A key in `skills` is one of:

| Key               | Matches                                                                                 | Example                                |
| ----------------- | --------------------------------------------------------------------------------------- | -------------------------------------- |
| `*`               | every skill                                                                             | `"*": "enabled"`                       |
| a name            | the skill with that name; `*` matches any part of a name                                | `"team-ask"`, `"team-*"`               |
| a path            | the skill folder at that path from the project root                                     | `"skills/skills/team-ask"`             |
| a path glob       | every skill folder the glob matches; `*` matches within one folder, `**` across folders | `"shared/**"`, `"*/.agents/skills/pr"` |
| `skillset:<name>` | skills that declare that skillset (unchanged)                                           | `"skillset:frontend"`                  |

A leading `./` in a path is optional: `./shared/**` and `shared/**` are the same key. A trailing `/**` also selects the skill at the folder it starts from, so `shared/**` selects a skill at `shared` too.

When several keys match one skill, the most specific kind wins: an exact path, then an exact name, then a skillset, then a name with `*`, then a path glob, then `*`. Between two keys of the same kind, the one with more characters that are not `*` wins; `agentplan docs usage` gives the full rule.

The namespace is the first folder of the skill's path, so a key with a path after the namespace, `ns:rest/of/path`, becomes the path `ns/rest/of/path`. Convert each 1.x key like this:

| 1.x key                          | 2.0 key                                                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `frontend:*`                     | `frontend/**`                                                                                             |
| `frontend:.agents/skills/pr`     | `frontend/.agents/skills/pr`                                                                              |
| `skills:frontend/review`         | `skills/frontend/review`                                                                                  |
| `frontend:review` (a skill name) | `review`, or the skill's path such as `frontend/.agents/skills/review` when other folders have a `review` |
| `*:review`                       | `review`                                                                                                  |
| `*:.agents/skills/pr`            | `*/.agents/skills/pr`                                                                                     |
| `source:skills/shared`           | `skills/shared/**`                                                                                        |
| `workspace:...`, `root:...`      | the skill's name, or its path from the project root, such as `.agents/skills/review`                      |
| bare names, `*`, `skillset:`     | unchanged                                                                                                 |

`agentplan doctor` and `agentplan generate` reject a key that still uses a namespace and print the 2.0 key when they can work it out:

```text
Skill key "frontend:*" has the unknown prefix "frontend:"; a skill key is a name, a path from the project root, or skillset:<name>. agentplan 2.0 removed skill namespaces; use "frontend/**"
```

### Keys that only silenced duplicate-name warnings

When two sources provide a skill with the same name, agentplan uses the first enabled copy in source order. 1.x warned about the other copy, so configs often carried a `disabled` key per duplicate just to quiet the warning. 2.0 no longer warns: `agentplan skills list` shows the other copy as `shadowed`, with the path of the copy in use. Delete those keys.

To use the later copy instead, disable the earlier one by its path, for example `"skills/shared/review": "disabled"`.

## 3. Check the config

Run `agentplan doctor` and fix each error it reports; every error names the key or field to change. Doctor checks in stages: the config shape first, then the `harnesses` keys, then skill keys and custom-agent frontmatter, so run it again after each round of fixes. Repeat until it reports no errors.

Until the first 2.0 `generate`, doctor checks the config only: it shows config errors and one `lock-schema-version` warning, and hides findings about generated files, which step 4 rewrites. That warning lists each generated file you edited after 1.x wrote it. Move each edit you want to keep into the sources agentplan generates from, such as an instruction file under `sources.instructions`, before step 4. A coding agent should show this list to the user and wait for an answer before step 4.

## 4. Generate twice

Commit first: this step overwrites files you may have edited.

Run `agentplan generate`. It warns once with `lock-schema-version` and writes a 2.0 lock.

On this first run, 2.0 takes over everything the 1.x lock records and overwrites it with 2.0 output, including edits you made after 1.x wrote it:

- `AGENTS.md` and instruction bridges such as `CLAUDE.md`
- skills bridge links such as `.claude/skills`
- custom-agent files
- harness files from `sources.files`
- MCP entries, such as the `docs` entry in `.mcp.json`. OpenCode entries also move from `mcp.<name>` to `mcp.servers.<name>`, OpenCode's V2 format, with `disabled: false` in place of `enabled: true`.
- settings keys, and nested values such as `permissions.defaultMode`

A recorded file 2.0 no longer generates, such as a custom agent you removed, is deleted even if you edited it. Your own MCP entries, settings keys and array elements stay as they are. Two things stay yours after an edit:

- An array element 1.x added and you edited, such as an entry in `permissions.allow`: agentplan cannot tell it from one you added, so it keeps it and adds its own element after it.
- A skill package in `.agents/skills` you edited: agentplan reports it as preserved until `agentplan skills repair <name>` restores it.

Use `git diff` to review what changed, and move any edit you want to keep into the sources agentplan generates from.

Run `agentplan generate` again. It should print `No changes`. From now on the 2.0 lock applies: agentplan keeps an edit you make to a generated file and reports it as preserved.

## 5. Commit

Run `agentplan doctor` once more; it should pass. `git diff` should show changes in your config, its bases, `agentplan.lock.json` and `agentplan.schema.json`, and in each generated file you had edited, which is back to agentplan's output. Commit them together.

## Error reference

2.0 rejects a 1.x spelling the same way it rejects any unknown key, field, harness id or flag, then adds a sentence that starts with `agentplan 2.0` and the pointer to this page:

| The error ends with                               | What to do                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `agentplan 2.0 renamed it to "..."`               | Use the name in quotes: a config key, harness id or custom-agent field (step 1).      |
| `agentplan 2.0 replaced it with "launchable"`     | Write `launchable: true` for `surface: primary`; delete `surface: delegate` (step 1). |
| `agentplan 2.0 removed skill namespaces; use ...` | Use the key the message names, or the skill's name or path (step 2).                  |
| `agentplan 2.0 removed --target; ...`             | Run `agentplan update <version>`.                                                     |

| Other messages                                                      | What to do                                                               |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `agentplan config has unknown key` with no `agentplan 2.0` sentence | Remove the key, or move it to where 2.0 expects it (step 1).             |
| `lock-schema-version` warning                                       | Expected until the first 2.0 run; it lists edited files (steps 3 and 4). |
