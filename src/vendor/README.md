# Vendored libraries

Committed bundles of pinned libraries, so `dist/cli.mjs` runs without `node_modules`. Do not edit the `.mjs` or `.d.mts` files; regenerate them with `yarn vendor`. Policy and how-to: [docs/vendoring.md](../../docs/vendoring.md).

| Library                                                        | Version | License      | Used for                                   |
| -------------------------------------------------------------- | ------- | ------------ | ------------------------------------------ |
| [jsonc-parser](https://github.com/microsoft/node-jsonc-parser) | 3.3.1   | MIT          | Comment-preserving JSONC reads and edits   |
| [smol-toml](https://github.com/squirrelchat/smol-toml)         | 1.7.0   | BSD-3-Clause | TOML parsing and serialization             |
| [valibot](https://github.com/open-circle/valibot)            | 1.5.0   | MIT          | Config, lock, and frontmatter schemas      |
