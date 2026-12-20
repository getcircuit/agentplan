---
'agentplan': minor
---

When discovery finds no config below your home directory, `generate` creates a starter config in the current directory instead of updating your home config. Commands run inside a Git repository no longer find a config above its root. Pass `--config` to use that file. Both `clean` and `ui` show which config they use.
