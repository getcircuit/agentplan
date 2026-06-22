// Vendor entry: the surface agentplan exposes from jsonc-parser.
//
// jsonc-parser's public API is small, so re-exporting all of it costs little and
// means new symbols need no re-vendor. For a large library (e.g. valibot),
// re-export ONLY the symbols you use so the bundle stays tree-shaken.
//
// This file is build input for `npm run vendor`, not a runtime import. The
// committed bundle is the sibling `jsonc-parser.js`. See ../README.md.
export * from 'jsonc-parser'
