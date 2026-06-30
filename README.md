# agentplan

A zero-runtime-dependency CLI that resolves instruction sources and MCP server
config into a generated `AGENTS.md`, harness bridge files (Claude Code, Codex,
Cursor, Junie, Gemini, GitHub Copilot, OpenCode, Pi), managed skills, and
per-harness MCP artifacts — from a single `agentplan.jsonc`.

It runs as raw TypeScript in development (`node cli.ts`, via Node 24
type-stripping) and ships as a compiled, self-contained `dist/cli.mjs` so an
installed copy needs no `node_modules`. It is distributed gh-natively, not via
`npm install -g`.

## Install

```sh
gh release download -R getcircuit/agentplan -p install.sh -O - | sh
```

The shim downloads and verifies the release tarball, then hands off to
`agentplan install-self`, which owns the install layout, bin-dir selection, and
PATH guidance. Pin a version with `sh -s -- --version <v>`.

## Usage

From a workspace that has an `agentplan.jsonc`:

```sh
agentplan generate   # write AGENTS.md, harness bridges, skills, MCP artifacts
agentplan list       # show resolved sources and harness status
agentplan doctor     # audit generated surfaces for drift
```

The binary walks upward from the current directory to find the nearest
`agentplan.jsonc`. See [docs/usage.md](docs/usage.md) for the full CLI and
config reference.

## Development

```sh
yarn install
node cli.ts --help        # run the CLI from source
yarn check                # format:check + lint + knip + typecheck + test
yarn build                # vite UI build + tsdown bundle + copy ui-dist
```

`yarn build` produces `dist/cli.mjs` plus the dashboard bundle in
`dist/ui-dist/`. See [AGENTS.md](AGENTS.md) for contributor guidance and the
[docs/](docs/) directory for architecture, the generate lifecycle, harness
support, output families, and the vendoring policy.
