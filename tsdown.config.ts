import { defineConfig } from 'tsdown'

/**
 * Builds the distributable CLI. agentplan runs as raw TypeScript in dev
 * (`node cli.ts`, via Node 24 type-stripping), but Node disables type-stripping
 * for files under `node_modules`, so the moment agentplan is consumed as a
 * dependency it cannot run its `.ts`. The shipped artifact is therefore compiled
 * ESM.
 *
 * The build bundles the whole `cli.ts` import graph into a single self-contained
 * `dist/cli.mjs` so the CLI runs with no `node_modules` present. The only runtime
 * dependency is the vendored jsonc-parser, which `validation.ts` imports as the
 * LOCAL `./vendor/jsonc-parser.mjs` (never the `jsonc-parser` npm specifier), so
 * it is inlined by the bundler like any other local source. Node built-ins
 * (`node:fs` and friends) stay external by design: they are runtime builtins, not
 * installed packages.
 *
 * Only `cli.ts` is an entry, so tsdown pulls in exactly its transitive graph.
 * Tests (`*.test.ts`), the Svelte dashboard sources under `ui/`, and the
 * vendor-script-only `src/vendor/_entries/` shim (which imports the npm package)
 * are never reached by that graph and so are never emitted.
 *
 * The dashboard bundle is built separately by vite into `dist/ui`. The `build`
 * script runs `tsdown` then `vite` (`yarn build:ui`), so both tools fill `dist/`
 * with no copy step; the CLI resolves the bundle at `<packageRoot>/dist/ui` (see
 * `src/ui.ts`).
 */
export default defineConfig({
  entry: { cli: 'cli.ts' },
  format: 'esm',
  outDir: 'dist',
  platform: 'node',
  target: 'node24',
  // tsdown's shebang plugin preserves the `#!/usr/bin/env node` shebang on the
  // entry output and marks it executable. `bin: false` keeps that behavior while
  // refusing to rewrite the `bin` field in package.json (the dev entry stays
  // `./bin/agentplan`).
  bin: false,
  // A runnable CLI ships no public types.
  dts: false,
  // The distributable is read top to bottom; minification only obscures stack
  // traces for a tool run from a terminal.
  minify: false,
  // Start each build from an empty dist so stale chunks never linger.
  clean: true,
})
