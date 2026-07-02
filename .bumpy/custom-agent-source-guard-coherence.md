---
agentplan: patch
---

Custom-agent file-glob sources resolve through one shared resolver used by agent resolution, both source-output guards, and the state projection, so a wildcard can no longer reach a materialized output past the guard, worktree-shadow copies are dropped, and list/doctor report the files a source actually reads.
