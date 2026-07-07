---
agentplan: minor
---

Every MCP config file is now managed as individual server entries inside your own file, rather than agentplan generating the whole file: opencode, Gemini, Codex, Claude Code (`.mcp.json`), Cursor (`.cursor/mcp.json`), Junie (`.junie/mcp/mcp.json`), and Copilot/VS Code (`.vscode/mcp.json`). Your settings, comments, hand-added servers, and top-level content like VS Code's `inputs` array are preserved, and existing setups migrate automatically.
