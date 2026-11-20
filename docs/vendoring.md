---
description: How agentplan vendors a third-party library as a committed, reviewed bundle without runtime package dependencies, and how to add or update one.
---

# Vendoring

Agentplan requires no package installation at runtime. A fresh clone runs `node cli.ts` on Node 24 with no install or build step, and releases ship a self-contained CLI. When a library is needed, agentplan vendors it: a pinned version is bundled into a committed file that ships as part of the source.

Vendoring is safer than an installed dependency:

- The surface is frozen at a reviewed version. Nothing auto-updates.
- It runs no install scripts and pulls nothing transitively at runtime.
- The committed bundle is auditable in the diff, built without minification.

The policy keeps third-party runtime code explicit and reviewable. Maintainers regenerate the vendored bundles with development tools, and CI checks that the committed files match those inputs. Users do not need those tools to run the CLI.

## The bar

Vendoring is allowed only when a library clears all of:

- Load-bearing for a genuinely hard problem, not a convenience.
- Maximally trusted source, e.g. a platform vendor, not a random package.
- Zero transitive runtime deps.
- Permissive license (MIT, ISC, Apache-2.0).
- Battle-tested.

The current libraries are `jsonc-parser` (Microsoft, MIT), the comment-preserving JSONC editor, and `smol-toml` (BSD-3-Clause), used for TOML parsing and serialization. Use existing platform APIs and repository code before adding another library.

## How it works

- Vendored libraries are pinned `devDependencies`. They exist only so the bundle can be regenerated; they are never imported at runtime.
- `scripts/vendor.mjs` bundles each library listed in `LIBS` into `src/vendor/<name>.mjs` (+ `.d.mts`) using [tsdown](https://tsdown.dev). It inlines the dependency (`noExternal`), tree-shakes to what the entry re-exports, skips minification, and prepends the library's license as a banner.
- Run `yarn install` to prepare development dependencies, then `yarn vendor` to regenerate bundles. CI runs the same command and checks for a diff. The CLI never runs it at runtime.
- The committed `.mjs`/`.d.mts` are what the code imports. A guard test per library (`<name>.test.ts`) fails loudly if a re-vendor breaks loading or behavior.

```
src/vendor/
  _entries/jsonc-parser.ts   authored: what agentplan re-exports (build input)
  jsonc-parser.mjs           generated bundle (committed, do not edit)
  jsonc-parser.d.mts         generated types  (committed, do not edit)
  jsonc-parser.test.ts       guard test
  README.md                  provenance table
```

The `.mjs` extension is deliberate: it is unambiguous ESM, NodeNext resolves the sibling `.d.mts` for types, and `*.ts` tsconfig globs do not match it, so generated bundles stay out of the typechecker's compile roots while still resolving for callers. `oxfmt` ignores the whole vendor dir so bundles stay byte-identical to the build.

## Add a library

Example: vendoring `valibot` for config validation.

1. Pin it: `yarn add --dev --exact valibot@<version>`.
2. Add an entry shim `src/vendor/_entries/valibot.ts` re-exporting only what you use, so the bundle stays tree-shaken:
   ```ts
   export { object, string, picklist, parse, safeParse } from 'valibot'
   ```
   (For a small library like jsonc-parser, `export * from '<lib>'` is fine and means new symbols need no re-vendor. For a large one, name the exports.)
3. Add `'valibot'` to `LIBS` in `scripts/vendor.mjs`.
4. `yarn vendor`, then review the committed diff and commit.
5. Add a guard test `src/vendor/valibot.test.ts` exercising the API you rely on.
6. Add a row to `src/vendor/README.md`.

Import it: `import { object, parse } from '../vendor/valibot.mjs'`.

## Update a library

Bump the pinned version in `devDependencies`, run `yarn vendor`, review the diff (it shows exactly what changed in the bundle), run the guard test and the suite, commit.

## Gotchas

- Old packages set `main` to a UMD/CJS bundle and `module` to the real ESM build, with no `exports` map (jsonc-parser is one). Without `resolve.mainFields: ['module', 'main']`, the bundler picks the UMD `main` and emits a wrapper with empty ESM exports. `scripts/vendor.mjs` sets this. Modern packages with an `exports` map and an `import` condition resolve correctly on their own.
- Bundles are built with `platform: 'node'` for resolution, but the vendored libraries use no node built-ins, so the output stays usable from the browser. This matters for the agentplan web UI.
- The banner inlines the library's license text from its package. Do not strip it.
- Audit with `yarn npm audit --all --recursive`. Review findings against the code included in the CLI and dashboard: some development dependencies contribute bundled runtime code, so omitting development dependencies does not audit the shipped artifacts.
