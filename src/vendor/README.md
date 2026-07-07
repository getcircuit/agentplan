# Vendored libraries

Committed, reviewed bundles of pinned dependencies. agentplan's policy is **zero npm install**: a fresh clone runs `node cli.ts` with no install and no build. These bundles are what ship; the source libraries are `devDependencies` used only to regenerate them.

This is safer than installed dependencies (frozen surface, reviewed once, no auto-update, no install scripts, no transitive runtime fetch) and is the careful form of using a dependency. The bar is high and deliberately so: load-bearing, maximally trusted source, zero transitive deps, permissive license, battle-tested.

| Library | Version | License | Used for |
| --- | --- | --- | --- |
| [jsonc-parser](https://github.com/microsoft/node-jsonc-parser) | 3.3.1 | MIT (Microsoft) | Comment-preserving read/edit of `agentplan.jsonc` (`parseTree`, `modify`, `applyEdits`) |
| [smol-toml](https://github.com/squirrelchat/smol-toml) | 1.7.0 | BSD-3-Clause | Spec-compliant TOML 1.0 parse/stringify for the Codex owned-entry strategy (`parse`, `stringify`, `TomlError`) |

## Layout

- `<lib>.mjs`, `<lib>.d.mts` — the committed bundle and its types. Generated, do not edit. Each carries its license in a banner.
- `_entries/<lib>.ts` — the authored shim declaring what agentplan imports from the library. Build input, not a runtime import.
- `<lib>.test.ts` — a guard test that fails loudly if a re-vendor breaks loading or behavior.

Import the bundle: `import { modify } from '../vendor/jsonc-parser.mjs'`.

## Regenerate or add a library

`npm install` then `npm run vendor`. To add one: pin it in `devDependencies`, add an `_entries/<name>.ts` shim, add its name to `LIBS` in `scripts/vendor.mjs`, run, review the diff, commit. Full guide: [docs/agentplan/vendoring.md](../../../../docs/agentplan/vendoring.md).
