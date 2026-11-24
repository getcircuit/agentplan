# Security policy

Report vulnerabilities privately through
[GitHub security advisories](https://github.com/getcircuit/agentplan/security/advisories/new)
for this repository. Do not open a public issue.

In scope:

- credentials that agentplan resolves into generated MCP files, and any path
  that leaks them into the lock, command output or error messages
- the dashboard's loopback server and its per-launch access token
- download verification in the installer (`install.sh`) and `agentplan update`

Please include the agentplan version, your platform, and steps to reproduce.
