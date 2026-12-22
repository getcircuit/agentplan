---
'agentplan': patch
---

An exact skill name in `skills` now beats a `skillset:<name>` key, so `"team-ask": "enabled"` turns on one skill of a disabled skillset. A name with `*`, such as `team-*`, still ranks below a skillset.
