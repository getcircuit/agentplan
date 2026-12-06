---
agentplan: patch
---

Install and update without the GitHub CLI. `install.sh` downloads with `curl` (`curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh`), and `agentplan update` and the update check read public GitHub releases over HTTPS. Neither needs a GitHub login; set `GH_TOKEN` or `GITHUB_TOKEN` to raise the rate limit.
