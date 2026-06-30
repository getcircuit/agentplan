# Custom Agent Config: GitHub Copilot and Pi

Question under study: for each harness, is the standalone agent definition **file** enough to make an agent usable, or is additional **config / registration / enablement** also required?

Research date / access date for every source below: 2026-06-27.
Method: official GitHub docs (docs.github.com), VS Code docs (code.visualstudio.com), the github/copilot-cli issue tracker, and the pi-subagents GitHub README. Each claim carries a source URL. Items not pinned to a primary source are labeled UNCERTAIN.

Headline finding: for **both** harnesses, the definition file is the source of truth and no UI/registration step _defines_ the agent. The two real gates are:

1. Copilot **cloud agent**: file is sufficient, but it must be committed and merged to the **default branch** before it appears (this is a branch-state gate, not a Settings-UI gate). Do not confuse this with cloud-agent **MCP** config, which _is_ UI-only.
2. **Pi**: the file is sufficient only once the **pi-subagents extension is installed** (`pi install npm:pi-subagents`). Core Pi has no subagents. No `package.json` registration is needed for project-local `.pi/agents/` files.

---

## GitHub Copilot

"GitHub Copilot" is three surfaces that share the same `.agent.md` file convention but differ on detection mechanics. Critically, custom **agents** are file-defined on every surface. The UI-only "paste JSON into a box" path is **MCP server** configuration for the cloud agent, which is a separate concern from agent definitions.

### File convention (shared)

- Workspace: `.github/agents/<name>.agent.md` (VS Code detects any `.md` in `.github/agents`; the file ends in `.agent.md`). Org/enterprise-level: `agents/` at repo root (drop the `.github/` prefix).
- Copilot CLI personal/global: `~/.copilot/agents/`.
- VS Code also auto-reads `.claude/agents` and the user profile `~/.copilot/agents`.

Sources: https://code.visualstudio.com/docs/agent-customization/custom-agents (accessed 2026-06-27); https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/create-custom-agents (accessed 2026-06-27); https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli (accessed 2026-06-27)

### Per-surface: file vs config, and is-file-sufficient

**VS Code — file alone is sufficient. No enablement.**
"VS Code detects any `.md` files in the `.github/agents` folder of your workspace as custom agents." Detected agents appear automatically in the agents dropdown; no setting, registration, or UI action is required. An optional `chat.agentFilesLocations` setting can _add_ search paths but is not required for the default locations. Source: https://code.visualstudio.com/docs/agent-customization/custom-agents (accessed 2026-06-27)

**Copilot CLI — file alone is sufficient, but restart the CLI to load it.**
The CLI reads `.github/agents/` (project) and `~/.copilot/agents/` (user; home wins on name collision). No Settings UI or registration. The one operational step: "Restart the CLI to load your new custom agent." Selection: `/agent` slash command, the `--agent <file>` flag, explicit naming, or model inference. So: file is sufficient; the only "enablement" is a process restart, not config. Source: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli (accessed 2026-06-27)

**Cloud / coding agent (github.com) — file is sufficient; NO Settings-UI config for the agent itself. Gate = committed to default branch.**
Custom agents are created as committed `.github/agents/<name>.agent.md` (org/enterprise: root `agents/`). The docs are explicit that committing is the activation step, not a Settings page: "Commit the file to the repository and merge it into the default branch. Go back to the agents tab and refresh the page if needed. Your custom agent will now appear in the dropdown." Invocation is via the agents-panel dropdown on github.com (or `/agent` in the CLI). There is **no** JSON-into-a-box step for defining the agent. Source: https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/create-custom-agents (accessed 2026-06-27)

### The UI-only path is MCP, not agents (correction)

The cloud agent's MCP **servers** are configured by pasting JSON into the repo Settings UI ("Settings > Copilot > coding agent" / "MCP servers"; "You enter the JSON configuration directly into the settings for the repository on GitHub.com"), with no committed file. This is a **separate pathway** from custom agents. Org/enterprise admins can alternatively embed `mcp-servers` in an agent's YAML frontmatter, but repository-level MCP is UI-only. So: do not infer "cloud agent custom agents need UI config" from the MCP behavior; they do not. Source: https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/extend-coding-agent-with-mcp (accessed 2026-06-27)

### Field gotchas that can break "file alone"

- `target` (`vscode` | `github-copilot`): unset defaults to **both** environments. In VS Code it is informational and does not prevent the agent from working. UNCERTAIN whether a non-matching `target` causes a surface to hide the agent; the reference says unset = both but does not state hard filtering. Source: https://docs.github.com/en/copilot/reference/custom-agents-configuration (accessed 2026-06-27)
- `model` as an **array**: VS Code/JetBrains/Eclipse/Xcode accept a prioritized list; the **Copilot CLI rejects arrays** and the agent fails to load entirely with `model: Expected string, received array` (CLI v1.0.64-0). A file meant to run in the CLI must use a single-string `model` (or omit it). This is a genuine "file alone is not enough for the CLI" failure mode when the file uses array syntax. Sources: https://github.com/github/copilot-cli/issues/2133 (accessed 2026-06-27); https://github.com/github/copilot-cli/issues/3070 (accessed 2026-06-27); https://github.com/microsoft/hve-core/issues/2066 (accessed 2026-06-27)

### Verdict — Copilot

Materializing only `.github/agents/<name>.agent.md` works for **all three surfaces**, with these qualifications:

- VS Code: works immediately, file is enough.
- CLI: works after a CLI restart; the `model` field must be a single string, not an array.
- Cloud agent: works once the file is committed and merged to the **default branch**; selected from the agents dropdown. No Settings-UI registration for the agent. (Cloud-agent MCP, a different thing, is UI-only.)

So the earlier "cloud agent is UI-only, file not enough" framing applies to **MCP**, not to custom agents. For agents, the file is sufficient on every surface; the only non-file gates are CLI restart, default-branch merge, and avoiding array `model` on the CLI.

---

## Pi (pi-subagents)

### Definition and the real gate: the extension

Core Pi ships **no native subagents** ("Spawn pi instances via tmux, or build your own with extensions, or install a package that does it your way"). Subagents come from the **`pi-subagents` extension** (nicobailon), defined as `.pi/agents/<name>.md`. So the gating signal is **extension installed**, not just file present.

Install (the gate): `pi install npm:pi-subagents` — "This single command enables all subagent functionality." The package auto-registers as a Pi extension.

Sources: https://pi.dev/ (accessed 2026-06-27); https://github.com/nicobailon/pi-subagents (accessed 2026-06-27)

### Is the file alone sufficient (given the extension)?

Yes. With `pi-subagents` installed, placing `.pi/agents/<name>.md` makes the agent immediately available; "no `package.json` registration is needed for project-local agents." The extension discovers `.pi/agents/**/*.md` without any manifest configuration. Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-27)

### Discovery order (lowest -> highest priority)

1. Builtin: `~/.pi/agent/extensions/subagent/agents/`
2. Installed packages: `package.json` key `pi-subagents.agents` or `pi.subagents.agents`
3. User: `~/.pi/agent/agents/**/*.md`
4. Project: `.pi/agents/**/*.md`

Project definitions override user/builtin agents of the same name; nested subdirs are recursive. Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-27)

### Where registration _is_ needed (and where it is not)

The `package.json` `pi-subagents.agents` (or `pi.subagents.agents`) key is **only** for packages that **distribute** agents as installed dependencies (discovery tier 2). It is **not** required for project-local `.pi/agents/` files (tier 4), which are auto-discovered. So a workspace materializing files into `.pi/agents/` needs no `package.json` entry. Source: https://github.com/nicobailon/pi-subagents (accessed 2026-06-27)

### Verdict — Pi

Materializing only `.pi/agents/<name>.md` works **if and only if** the `pi-subagents` extension is installed. No `package.json` registration is needed for project-local agents. The harness bridge should therefore gate Pi subagent materialization on the **extension being installed** (the documented install command / the `~/.pi/agent/extensions/subagent/` presence), then drop files into `.pi/agents/`. No enablement, no UI, no manifest registration beyond that.

---

## Cross-harness summary

| Harness / surface   | Agent defined by                                                          | File alone sufficient?           | Non-file gate                                                                                                        |
| ------------------- | ------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Copilot VS Code     | `.github/agents/*.agent.md`                                               | Yes                              | none (auto-detected; optional `chat.agentFilesLocations` to add paths)                                               |
| Copilot CLI         | `.github/agents/*.agent.md` + `~/.copilot/agents/`                        | Yes                              | CLI restart; `model` must be single string (arrays rejected)                                                         |
| Copilot cloud agent | committed `.github/agents/*.agent.md` (root `agents/` for org/enterprise) | Yes                              | must be merged to **default branch**; selected via dropdown. (Cloud-agent **MCP** is UI-only, separate from agents.) |
| Pi (pi-subagents)   | `.pi/agents/*.md`                                                         | Yes, **iff** extension installed | `pi install npm:pi-subagents`. No `package.json` registration for project-local files                                |

Bottom line: for custom **agents**, files are sufficient everywhere. The only true blockers are Pi's extension install and Copilot's per-surface mechanics (CLI restart + string `model`, cloud-agent default-branch merge). The UI-only registration story belongs to Copilot cloud-agent **MCP**, not to agent definitions.
