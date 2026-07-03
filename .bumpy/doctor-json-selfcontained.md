---
agentplan: minor
---

`agentplan doctor --json` is now self-contained: the diagnostics are included in the JSON payload (each with severity, code, message, and fix), and under `--json` nothing is written to stderr — so stdout is exactly the JSON object, with no human-readable findings printed before it.
