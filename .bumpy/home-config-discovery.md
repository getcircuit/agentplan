---
'agentplan': minor
---

Every command stops config discovery before stepping up into your home directory or past a Git repository root. Run from `~` to use the home config, or pass `--config` to select it or a config above the repository. `generate` creates a config in the current folder when discovery finds none, and `clean` and `ui` print the config path they use.
