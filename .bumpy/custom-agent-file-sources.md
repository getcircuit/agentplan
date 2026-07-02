---
agentplan: minor
---

Custom-agent sources accept file globs and single files, not just directories: a folder contributes its agent files, a glob or file contributes the files it matches. The source↔output guard now also catches a file/file-glob source reaching into a materialized output dir.
