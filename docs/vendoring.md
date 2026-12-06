---
description: 'When agentplan may vendor a third-party library as a committed bundle, how the bundles are built, and how to add or update one.'
---

# Vendoring

agentplan ships no runtime dependencies. A fresh clone runs `node cli.ts` on Node 24 with no install, and releases ship a self-contained CLI. When the CLI needs a library, agentplan vendors it: a pinned version is bundled into a committed file under `src/vendor/`.

agentplan writes config that other tools use to launch MCP servers, so its runtime code must stay reviewable. A vendored bundle is frozen at a reviewed version, runs no install scripts, pulls nothing at runtime, and shows every change in the diff.

## The bar

Vendor a library only when every answer is yes:

- No Node built-in and no code already in this repository does the job.
- The library's `package.json` lists no `dependencies`.
- Its license is permissive: MIT, ISC, BSD-2-Clause, BSD-3-Clause or Apache-2.0.
- A named person or organization maintains it, with a public release history.

The current libraries are `jsonc-parser` (Microsoft, MIT) for comment-preserving JSONC edits, `smol-toml` (BSD-3-Clause) for TOML parsing and serialization, and `valibot` (Fabian Hiller, MIT) for the config, lock, and frontmatter schemas. Their versions are in [src/vendor/README.md](../src/vendor/README.md).

## How bundles are built

- Each vendored library is a pinned `devDependency`, used only to regenerate the bundle.
- `scripts/vendor.mjs` bundles every library in `LIBS` into `src/vendor/<name>.mjs` and `<name>.d.mts` with tsdown. It inlines the library, keeps only what the entry re-exports, skips minification, and prepends the license as a banner.
- `src/vendor/_entries/<name>.ts` declares what agentplan imports. It is build input, never a runtime import.
- `src/vendor/<name>.test.ts` fails if a re-vendor breaks loading or behavior.
- `yarn vendor` regenerates every bundle. CI runs it and fails on a diff.

The `.mjs` extension keeps bundles out of the `*.ts` typecheck roots while NodeNext still resolves the sibling `.d.mts`. `oxfmt` ignores `src/vendor/` so bundles stay identical to the build output.

## Add a library

1. Pin it: `yarn add --dev --exact <name>@<version>`.
2. Add `src/vendor/_entries/<name>.ts` that re-exports only what you use, for example `export { parse } from '<name>'`. A small library can use `export * from '<name>'`.
3. Add the name to `LIBS` in `scripts/vendor.mjs`.
4. Run `yarn vendor` and review the generated diff.
5. Add a guard test `src/vendor/<name>.test.ts` for the API you rely on.
6. Add a row to `src/vendor/README.md` and an entry to `THIRD_PARTY_NOTICES.md`.

Import the bundle, not the package: `import { parse } from '../vendor/<name>.mjs'`.

## Update a library

Bump the pinned version, run `yarn vendor`, review the bundle diff, run `yarn check`, and update the version in `src/vendor/README.md` and `THIRD_PARTY_NOTICES.md`.

## Gotchas

- Older packages point `main` at a UMD or CommonJS build and `module` at ESM, with no `exports` map; jsonc-parser is one. `scripts/vendor.mjs` sets `resolve.mainFields: ['module', 'main']` so the bundler picks the ESM build.
- Bundles use `platform: 'node'` for resolution, but the vendored code uses no Node built-ins, so the dashboard can import it too.
- Do not strip the license banner.
- `yarn npm audit --all --recursive` audits development dependencies as well, which matters because some of them are bundled into the CLI and dashboard.
