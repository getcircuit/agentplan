---
description: How agentplan vendors a third-party library as a committed, reviewed bundle under the zero-npm-install policy, and how to add or update one.
---

# Vendoring

agentplan's dependency policy is **zero npm install**, not zero dependencies. A fresh clone runs `node cli.ts` with no install step and no build, because `session-start` runs agentplan automatically and it writes files other tools execute. When a library is genuinely worth depending on, agentplan **vendors** it: a pinned version is bundled once into a single committed file that ships as part of the source.

This is the careful form of using a dependency, and it is safer than an installed one:

- the surface is **frozen** at a reviewed version, with no auto-update
- it runs **no install scripts** and pulls **nothing transitively** at runtime
- the committed bundle is **auditable in the diff** (built without minification)

The supply-chain risk the policy guards is _runtime_ code that `session-start` auto-executes. Vendoring moves the third-party code through a _build-time_ tool on a maintainer's machine and emits a static, reviewed artifact. Build-time tooling is a lower-stakes trust tier than runtime, and the output carries no runtime dependency.

## The bar

Vendoring is allowed only when a library clears all of:

- **load-bearing** for a genuinely hard problem (not a convenience)
- **maximally trusted source** (e.g. a platform vendor, not a random package)
- **zero transitive runtime deps**
- **permissive license** (MIT, ISC, Apache-2.0)
- **battle-tested**

Almost nothing clears it. The one current case is `jsonc-parser` (Microsoft, MIT), the comment-preserving JSONC editor used to read and edit `agentplan.jsonc` in place. For everything below the bar, hand-roll it (see `agents/codex/toml.ts`, `mcp/validator.ts`).

## How it works

- Vendored libraries are pinned **`devDependencies`**. They exist only so the bundle can be regenerated; they are never imported at runtime.
- `scripts/vendor.mjs` bundles each library listed in `LIBS` into `features/agentplan/src/vendor/<name>.mjs` (+ `.d.mts`) using [tsdown](https://tsdown.dev). It inlines the dependency (`noExternal`), tree-shakes to what the entry re-exports, skips minification, and prepends the library's license as a banner.
- `npm run vendor` runs it. **Maintainer-only, occasional, never in CI and never at runtime.** Re-vendoring is the only task that needs `npm install`.
- The committed `.mjs`/`.d.mts` are what the code imports. A guard test per library (`<name>.test.ts`) fails loudly if a re-vendor breaks loading or behavior.

```
features/agentplan/src/vendor/
  _entries/jsonc-parser.ts   authored: what agentplan re-exports (build input)
  jsonc-parser.mjs           generated bundle (committed, do not edit)
  jsonc-parser.d.mts         generated types  (committed, do not edit)
  jsonc-parser.test.ts       guard test
  README.md                  provenance table
```

The `.mjs` extension is deliberate: it is unambiguous ESM, NodeNext resolves the sibling `.d.mts` for types, and `*.ts` tsconfig globs do not match it, so generated bundles stay out of the typechecker's compile roots while still resolving for callers. `oxfmt` ignores the whole vendor dir so bundles stay byte-identical to the build.

## Add a library

Example: vendoring `valibot` for config validation.

1. Pin it: `npm install -D -E valibot@<version>`.
2. Add an entry shim `features/agentplan/src/vendor/_entries/valibot.ts` re-exporting **only what you use**, so the bundle stays tree-shaken:
   ```ts
   export { object, string, picklist, parse, safeParse } from 'valibot'
   ```
   (For a small library like jsonc-parser, `export * from '<lib>'` is fine and means new symbols need no re-vendor. For a large one, name the exports.)
3. Add `'valibot'` to `LIBS` in `scripts/vendor.mjs`.
4. `npm run vendor`, then review the committed diff and commit.
5. Add a guard test `features/agentplan/src/vendor/valibot.test.ts` exercising the API you rely on.
6. Add a row to `features/agentplan/src/vendor/README.md`.

Import it: `import { object, parse } from '../vendor/valibot.mjs'`.

## Update a library

Bump the pinned version in `devDependencies`, run `npm run vendor`, review the diff (it shows exactly what changed in the bundle), run the guard test and the suite, commit.

## Gotchas

- **Legacy `main` resolution.** Old packages set `main` to a UMD/CJS bundle and `module` to the real ESM build, with no `exports` map (jsonc-parser is one). Without `resolve.mainFields: ['module', 'main']`, the bundler picks the UMD `main` and emits a wrapper with empty ESM exports. `scripts/vendor.mjs` sets this. Modern packages with an `exports` map and an `import` condition resolve correctly on their own.
- **Browser reuse.** Bundles are built with `platform: 'node'` for resolution, but the vendored libraries use no node built-ins, so the output stays usable from the browser (relevant for the agentplan web UI).
- **License compliance.** The banner inlines the library's license text from its package. Do not strip it.
- **Build-time vulnerabilities.** `npm audit` may flag the build toolchain (tsdown and friends). Those are devDependencies and never ship; `npm audit --omit=dev` is the runtime-relevant check and must stay clean.
