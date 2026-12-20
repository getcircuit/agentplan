---
description: 'How agentplan compares to Ruler, Rulesync, AI-Rulez, Microsoft APM and Vercel skills.'
---

# How agentplan compares to similar tools

Ruler, Rulesync, and AI-Rulez also turn one source into many harnesses'
files. agentplan differs in three ways: it shares in layers through `extends`,
it reads only local files, and its lock keeps your edits down to a single MCP
entry or settings key. Package managers such as APM and Vercel's skills solve a
different problem, getting files onto disk, so they pair with agentplan.

| Tool                                                   | Similar                                                                                 | Different                                                                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [Ruler](https://github.com/intellectronica/ruler)      | One `.ruler/` folder becomes each harness's rules, MCP servers, skills, and subagents   | Reads `.ruler/` folders; agentplan also layers base configs, such as a team one and a personal one                             |
| [Rulesync](https://github.com/dyoshikawa/rulesync)     | Generates rules, skills, MCP, and custom agents for many harnesses from ordered sources | Also fetches remote rules and skills and pins them; agentplan reads local files and records what it wrote, not what it fetched |
| [AI-Rulez](https://github.com/Goldziher/ai-rulez)      | One config with layers and local overrides, generating for many harnesses               | Also fetches, locks, and validates remote includes; agentplan leaves an edited generated file alone instead of rewriting it    |
| [Microsoft APM](https://github.com/microsoft/apm)      | Installs instructions, skills, agents, and MCP servers for several harnesses            | A package manager with versions and dependencies; agentplan installs nothing and can render what APM installs                  |
| [Vercel skills](https://github.com/vercel-labs/skills) | Puts skills where agents read them                                                      | Installs skills from Git or URLs; point it at a folder agentplan lists in `sources.skills`                                     |

Compared in December 2026; these tools change quickly.
