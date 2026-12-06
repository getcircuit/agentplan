---
agentplan: patch
---

`generate`, `doctor` and the skills commands read the `extends` bases once per run, so a base warning such as a truncated `extends` chain is reported once instead of once per surface, and `doctor` counts it once.
