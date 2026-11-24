# Contributing to agentplan

This guide covers setup, the dev loop and the pull request
flow. Repository rules for people and agents are in [AGENTS.md](AGENTS.md); how
the engine works is in [docs/architecture.md](docs/architecture.md).

## Setup

You need Node 24 and Corepack, which ships with Node and provides the pinned
Yarn version.

```sh
corepack enable
yarn install
yarn playwright install chromium
```

`yarn install` also installs the Git hooks and builds `dist/`. The last line
downloads the browser the dashboard tests run in; on Linux, add `--with-deps`
to also install its system libraries. Use `yarn` for every task, never `npm`.

## Dev loop

Node 24 runs TypeScript directly, so you can run the CLI from source with no
build step:

```sh
node cli.ts --help
node cli.ts generate --dry-run --config /path/to/agentplan.jsonc
```

Run `yarn test` for a fast loop over the unit and integration tests. Try
changes against a scratch workspace, not a real project. For dashboard
work, run `yarn dev:ui` in one terminal to rebuild `dist/ui` on save, and
`node cli.ts ui` in another to serve it.

## Checks

Run the full suite before opening a pull request:

```sh
yarn check
```

It runs formatting, lint, Knip, type checks, unit and integration tests, and the
browser tests for the dashboard. `yarn format` fixes formatting. CI also runs
ShellCheck on `install.sh` and fails when `yarn vendor` would change
`src/vendor/`.

## Release notes

Every pull request into `main` needs a bump file:

```sh
yarn bumpy add
```

Pick the change type and write one line for the changelog. When the change needs
no release, such as a test or CI-only change, run `yarn bumpy add --empty`
instead. Commit the file in `.bumpy/` with your change. Merging to `main`
releases automatically; see [docs/releasing.md](docs/releasing.md).

## Pull requests

1. Branch from `main` and keep the change focused on one behavior.
2. Add or update tests named after the scenario they cover. To add a harness,
   follow [Adding a harness](docs/harnesses.md#adding-a-harness).
3. Update the docs in the same pull request when behavior changes.
4. Run `yarn check` and add a bump file.
5. Open the pull request against `main`. CI must pass before merge.

Report security issues privately, as described in [SECURITY.md](SECURITY.md).
