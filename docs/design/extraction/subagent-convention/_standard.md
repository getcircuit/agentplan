# Subagent definition conventions across tools

> CORRECTION: This is frozen research. The shipped canonical frontmatter is the portable core `name`, `description`, `readonly` only; `tools` and `model` are REJECTED by the parser, not mapped. See [../../custom-agents.md](../../../custom-agents.md) for shipped behavior, and `_decision.md` for the authority within this subtree where these documents disagree.

Research snapshot. All access dates: 2026-06-26.

Question: is there an emerging cross-tool open standard for subagent definition
files, analogous to Agent Skills (`SKILL.md` under `.agents/skills/`, read by many
tools) for skills and `AGENTS.md` for instructions?

## Verdict (short)

- Shared subagent standard: **No documented open spec. Emerging de-facto interop only.**
- `.agents/agents/`: **Not a real convention. No tool documents or reads it.** The
  bare `.agents/` directory (no `agents/` subfolder) is claimed by JetBrains Junie
  for subagent `*.md` files, which is the closest thing to a neutral location, but
  no other tool reads it.
- Idiomatic source for a multi-harness generator: a **single tool-owned source
  directory of Markdown + YAML frontmatter files, transformed per target** (the
  Ruler model: `.ruler/agents/` -> each agent's native dir, including Markdown to
  TOML for Codex). Do not try to author into one shared directory that every tool
  reads natively, because that directory does not exist for subagents.

## 1. Is there an open spec / shared convention for subagent files?

No. The two adjacent open standards explicitly do NOT cover subagents.

### AGENTS.md covers instructions only, not subagents

The AGENTS.md format is "a simple, open format for guiding coding agents" and is
described as "a README for agents: a dedicated, predictable place to provide
context and instructions." It standardizes project instructions (dev environment,
test commands, PR conventions). It has no required schema and no front matter. There
is no mention of subagent definitions, an `.agents/` directory, or agent composition.
[github.com/agentsmd/agents.md, accessed 2026-06-26]

AGENTS.md is now stewarded under the Linux Foundation's Agentic AI Foundation and
is read natively by Codex CLI, Copilot, Cursor, Windsurf, Amp, Devin, Aider, Zed,
Jules, VS Code, and JetBrains Junie; Claude Code also reads it. This breadth is for
_instructions_, not subagents.
[vibecoding.app/blog/agents-md-guide, accessed 2026-06-26]
(Uncertainty: "Linux Foundation / Agentic AI Foundation stewardship" is reported by
a secondary guide, not verified against a primary foundation page in this pass.)

### Agent Skills (agentskills.io) covers skills only, not subagents

The Agent Skills specification standardizes a skill as a directory containing a
`SKILL.md` file (YAML frontmatter: required `name`, `description`; optional
`license`, `compatibility`, `metadata`, `allowed-tools`), plus optional `scripts/`,
`references/`, `assets/`. The spec scope is entirely skills. It says nothing about
subagents, agent delegation, or an `.agents/agents/` directory.
[agentskills.io/specification, accessed 2026-06-26]

Industry commentary frames skills and subagents as deliberately distinct: skills
for procedural/predictable workflows, subagents for full agentic logic in isolated
context. The open Agent Skills standard intentionally specifies a minimal base and
treats anything beyond it (including subagent-style features) as tool extensions,
not part of the portable spec.
[agentskills.io/specification; strapi.io/blog/what-are-agent-skills-and-how-to-use-them, accessed 2026-06-26]

Conclusion: there is an open standard for skills and an open format for
instructions, but **no equivalent open standard for subagent definitions** as of
2026-06-26.

## 2. Does any neutral directory exist that MULTIPLE tools read for subagents?

Not in the way `.agents/skills/` is shared for skills.

- For skills, Codex scans `.agents/skills` from cwd up to repo root, plus
  `$HOME/.agents/skills` and `/etc/codex/skills`. `.agents/skills` is a genuine
  shared, neutral location adopted across tools.
  [developers.openai.com/codex/skills, accessed 2026-06-26]

- For subagents, each tool primarily reads its OWN tool-specific directory:
  - Claude Code: `.claude/agents/` (project), `~/.claude/agents/` (user). Markdown
    - YAML frontmatter (`name`, `description`, `tools`, `model`, `permissionMode`).
      [code.claude.com/docs/en/sub-agents, accessed 2026-06-26]
  - OpenAI Codex CLI: `.codex/agents/` (project), `~/.codex/agents/` (user).
    **TOML files, one per agent.** Codex does not read other tools' subagent dirs.
    [developers.openai.com/codex/subagents, accessed 2026-06-26]
  - Cursor: `.cursor/agents/` plus `~/.cursor/agents/`. Markdown + YAML frontmatter
    (`name`, `description`, `model`=inherit default, `readonly`, `is_background`).
    [cursor.com/docs/context/subagents, accessed 2026-06-26]
  - JetBrains Junie: `.junie/agents/` and bare `.agents/` (project), `~/.junie/agents/`
    and `~/.agents/` (user). Markdown + YAML frontmatter (`name`, `description`,
    `tools`, `disallowedTools`, `mcpServers`, `model`, `reasoningLevel`, `maxTurns`,
    `skills`, `allowPromptArgument`).
    [junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26]
  - Builder.io: `.builder/agents/`. Markdown.
    [builder.io/blog/subagents, accessed 2026-06-26]

The only directory that more than one tool touches is read asymmetrically: Cursor
_reads_ `.claude/agents/` and `.codex/agents/`, and Junie _imports_ from them. No
tool other than Junie reads bare `.agents/` for subagents.

## 3. The `.agents/` namespace: what lives under it, and is `.agents/agents/` real?

Documented uses of `.agents/`:

- `.agents/skills/` — shared skills, read by Codex (and the broader Agent Skills
  ecosystem). This is the established neutral use of the namespace.
  [developers.openai.com/codex/skills, accessed 2026-06-26]
- bare `.agents/` (`*.md` directly inside, project root) — subagent files, read by
  **JetBrains Junie**. Junie also reads user-scope `~/.agents/`. The Junie docs
  state files are searched directly within these directories, **not** nested
  further (explicitly not `.agents/agents/`).
  [junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26]

So within `.agents/`, the de-facto split is:

- `.agents/skills/` = skills (multi-tool)
- `.agents/` (flat) = Junie subagents (Junie-only)

`.agents/agents/`: **No tool documents or reads a `.agents/agents/` subdirectory.**
It is not a convention. The Junie doc explicitly rules out that nesting for its own
reading. Community "agent-agnostic repo" gists describe `.agents/skills/` and
`.agents/skills-local/` but do not establish `.agents/agents/`.
[gist agent-agnostic-repository-guide via search, accessed 2026-06-26 — uncertainty:
community gist, not an authoritative spec]

JUNIE-2381 ("Support .agents directory") is the concrete data point that Junie added
bare `.agents/` support (for skills and subagents) rather than inventing
`.agents/agents/`. Status: implemented, per the issue and the shipped Junie docs.
[youtrack.jetbrains.com/projects/JUNIE/issues/JUNIE-2381, accessed 2026-06-26 —
note: the YouTrack page is JS-rendered and did not return body text on direct fetch;
the status/details here come from the search-result snippet plus the live Junie docs,
which agree. Treat the issue-level detail as medium confidence.]

## 4. Cross-reading: converging standard or ad-hoc interop?

Ad-hoc interop, converging slowly and informally. No shared spec governs it.

Evidence of interop:

- Cursor reads subagents from `.cursor/`, `.claude/`, and `.codex/` directories, with
  `.cursor/` winning name conflicts (project scope beats user scope).
  [cursor.com/docs/context/subagents, accessed 2026-06-26]
- Junie detects existing `.cursor/agents/`, `.claude/agents/`, `.codex/agents/`
  files and _suggests importing_ them into `.junie/agents/` (migration, not live
  read-through).
  [junie.jetbrains.com/docs/junie-cli-subagents.html, accessed 2026-06-26]

Why this is interop and not a standard:

- The file format diverges at the boundary: Claude/Cursor/Junie/Copilot use Markdown
  - YAML frontmatter, but **Codex uses TOML**. A single canonical file cannot be
    dropped into every tool's directory unchanged.
    [developers.openai.com/codex/subagents; ruler GitHub, accessed 2026-06-26]
- Frontmatter field sets differ per tool (`permissionMode` in Claude;
  `readonly`/`is_background` in Cursor; `disallowedTools`/`reasoningLevel`/`maxTurns`/
  `allowPromptArgument` in Junie). There is no agreed field schema.
- No neutral organization publishes a subagent spec the way agentskills.io publishes
  the skills spec.

The market response is generator tools, which is the strongest signal that no native
shared location exists. Ruler ("apply the same rules to all coding agents") added an
experimental subagents feature: author one Markdown + YAML file per agent in
`.ruler/agents/` (`name` must match filename stem, `description` required; optional
`tools`, `model`, `readonly`, `is_background`), and Ruler writes one self-contained
file per agent into each target's native location, transforming as needed:
`.claude/agents/<name>.md`, `.cursor/agents/<name>.md`, `.github/agents/<name>.md`
(Markdown + YAML), and `.codex/agents/<name>.toml` (Markdown converted to TOML).
Atomic replace per file, not merge.
[github.com/intellectronica/ruler, accessed 2026-06-26]

## Implication for a multi-harness subagent generator (e.g. agentplan)

1. There is no shared directory to author into that all harnesses read. Treat
   subagent generation like instruction-file bridging, not like skills symlinking.
   (Skills can be symlinked from `.agents/skills/`; subagents cannot, because of the
   TOML target and per-tool field differences.)
2. Idiomatic source: one canonical Markdown file per subagent with YAML frontmatter,
   in a single tool-owned source directory. This matches Claude/Cursor/Junie/Copilot
   natively and is the format Ruler chose as its canonical input.
3. Generate, do not symlink, into each target: `*.md` into `.claude/agents/`,
   `.cursor/agents/`, `.github/agents/`; **convert to `*.toml` for `.codex/agents/`**.
   The shipped Codex renderer emits a flat TOML document of `name`, `description`,
   and the canonical body mapped to `developer_instructions` only; it does NOT map
   `tools` or `model` (those fields are not canonical). Optionally also emit into
   bare `.agents/` for Junie, or rely on Junie's import.
4. Keep the canonical frontmatter to the shipped portable core (`name`,
   `description`, `readonly`) and map nothing else. `tools` and `model` are NOT
   canonical: the parser rejects unknown fields rather than dropping them, because a
   silently dropped capability-restricting field would render a more-capable agent
   than declared. Parse and validate the source frontmatter; do not blind-cast when
   converting to TOML.
5. `.agents/agents/` is not a target. Do not emit there. If you want a neutral
   emission for Junie, it is bare `.agents/*.md`.

## Source list (all accessed 2026-06-26)

- https://github.com/agentsmd/agents.md
- https://vibecoding.app/blog/agents-md-guide
- https://agentskills.io/specification
- https://developers.openai.com/codex/skills
- https://developers.openai.com/codex/subagents
- https://code.claude.com/docs/en/sub-agents
- https://cursor.com/docs/context/subagents
- https://junie.jetbrains.com/docs/junie-cli-subagents.html
- https://youtrack.jetbrains.com/projects/JUNIE/issues/JUNIE-2381/Support-.agents-directory
- https://github.com/intellectronica/ruler
- https://strapi.io/blog/what-are-agent-skills-and-how-to-use-them
- https://www.builder.io/blog/subagents
