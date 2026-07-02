# Changelog




## 0.5.1
<sub>2026-07-02</sub>

- *(patch)*
  Harden skills materialization and source resolution: gate proxy writes on declined foreign symlinks, surface unresolvable file: pins in doctor, support wildcard directory segments in source patterns, and add registry surface invariants

## 0.5.0
<sub>2026-07-02</sub>

- *(minor)* Reject materializable paths (harness surfaces) as sources; exempt the universal .agents/skills root
- *(patch)* Accept the agentplan@<version> tag as an update target
- *(patch)* release --upload derives the asset version from the target tag
- *(patch)* Do not record skill ledger ownership for a declined runtime op

## 0.4.1
<sub>2026-07-02</sub>

- *(patch)* Fix ~ and relative path resolution across all config sources (single path resolver)

## 0.4.0
<sub>2026-07-02</sub>

- *(minor)* Automate releases with bumpy (auto-publish on merge to main)
