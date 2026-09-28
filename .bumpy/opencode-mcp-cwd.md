---
agentplan: patch
---

Carry a local MCP server's cwd into opencode.json instead of dropping it. A relative value passes through unchanged; opencode resolves it against the directory opencode was started in.
