---
'agentplan': minor
---

A config in your home folder now writes each agent's own home instruction file, such as `~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md` and `~/.gemini/GEMINI.md`, instead of `~/AGENTS.md` and `~/CLAUDE.md`, and removes those two if agentplan wrote them. Config discovery walks up through Git repos again and stops before your home folder, so a repo inside a workspace folder finds the workspace's config. A first `generate` with no config writes only the starter config and stops; the dashboard's regenerate refuses a missing config. `generate` and `doctor` warn when a skills bridge path holds something agentplan did not create, the secrets warning stays on when git fails inside a repository, and `skills list` no longer calls a home config's skills unmanaged.
