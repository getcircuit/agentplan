---
agentplan: patch
---

The custom-agent source↔output guard now flags a glob source that WOULD read a managed output before that output exists (decided by resolution's own rules, so no false positives), and reports one overlap per config entry instead of doubling a resolved file with its literal pattern.
