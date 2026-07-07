// Vendor entry: the surface agentplan exposes from smol-toml.
//
// Only the three symbols the Codex owned-entry strategy needs are re-exported so
// the bundle stays tree-shaken (README policy for a larger library):
//   - `parse`     — spec-compliant TOML 1.0 parse for fail-closed input validation
//                   and canonical entry values.
//   - `stringify` — not used by the splicer (spans are hand-rolled), kept for the
//                   guard test's round-trip.
//   - `TomlError` — the parse error class; the strategy fails closed on it.
//
// This file is build input for `npm run vendor`, not a runtime import. The
// committed bundle is the sibling `smol-toml.mjs`. See ../README.md.
export { parse, stringify, TomlError } from 'smol-toml'
