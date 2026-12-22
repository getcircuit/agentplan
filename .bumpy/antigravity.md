---
'agentplan': major
---

Add the `antigravity` harness for project instructions and skills, plus home instructions, skills and MCP servers. **Breaking change** — home instruction sources can no longer specify `"harnesses": ["gemini"]` because Antigravity also reads `~/.gemini/GEMINI.md`. Remove that filter to share the source with all active harnesses or move the filtered source to a project config. Automatic Gemini CLI detection now requires a CLI-specific file under `~/.gemini` such as `settings.json`. Set `"harnesses": { "gemini": "enabled" }` to enable it explicitly.

Disabling any harness now removes a skills symlink such as `.claude/skills` or `.junie/skills` only if the lock recorded it.
