# agentplan

agentplan turns one `agentplan.jsonc` into AGENTS.md, harness bridges, skills and MCP config, and rewrites only what its lock proves it owns. Setup and the dev loop: [CONTRIBUTING.md](CONTRIBUTING.md).

## Find the right doc

- Config shape, CLI, `sources.harnessFiles`, `sources.settings` -> [docs/usage.md](docs/usage.md)
- Instruction sources, exclusions, globs -> [docs/instructions.md](docs/instructions.md)
- Custom agents and trait translation -> [docs/custom-agents.md](docs/custom-agents.md)
- How generate plans and writes, ownership, clean, failure model -> [docs/architecture.md](docs/architecture.md)
- Harness adapters and MCP entry shapes -> [docs/harnesses.md](docs/harnesses.md)
- Dashboard styling -> [ui/DESIGN.md](ui/DESIGN.md)
- `src/vendor/` -> [docs/vendoring.md](docs/vendoring.md)
- Releases -> [docs/releasing.md](docs/releasing.md)
- Upgrading a 1.x project -> [docs/migrating-to-2.0.md](docs/migrating-to-2.0.md)

## Build and check

- Use `yarn`, never `npm`.
- Run `yarn check` before handing work back. CI also fails if `yarn vendor` changes `src/vendor/` or `install.sh` fails ShellCheck.
- Commit a bump file from `yarn bumpy add` in every PR into `main`; use `--empty` when the change needs no release.
- After changing the harness registry, run `yarn gen:support-table` and `yarn gen:config-schema`.
- After changing a valibot config schema, run `yarn gen:config-schema`; `src/user-config.schema.json` is its generated editor schema.

## Runtime constraints

- Ship no runtime dependencies: `dist/cli.mjs` must run without `node_modules`. Import only Node built-ins or bundles in `src/vendor/`; add a library only per [docs/vendoring.md](docs/vendoring.md).
- Keep TypeScript erasable so `node cli.ts` runs the source: no enums, parameter properties or namespaces.
- Never edit `src/vendor/*.mjs` or `*.d.mts`; edit `src/vendor/_entries/` and run `yarn vendor`.
- `ui/` is the dashboard source; `yarn build:ui` writes `dist/ui/`. For dashboard work run `yarn dev:ui` and serve it with `agentplan ui`.
- When a dependency bundled into the CLI or dashboard changes version, update `THIRD_PARTY_NOTICES.md`.

## Code and tests

- Add JSDoc to exports and non-obvious invariants.
- Unit tests sit beside the source as `*.test.ts`; integration tests live in `test/`. Name each after the scenario it covers.
- In subprocess, readline and stream handlers, let each promise settle once behind a flag (eg. `runTar` in `src/update/self-update.ts`), and test the real handler through a `spawn` or stream stub injected at the OS boundary.
