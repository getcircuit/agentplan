// Copies the freshly built Svelte dashboard bundle into the compiled dist tree.
//
// The compiled CLI resolves the dashboard as `ui-dist` next to its own
// `import.meta.url` (see src/ui.ts DEFAULT_UI_DIST). After tsdown compiles
// cli.ts to dist/cli.mjs, that sibling is dist/ui-dist, so vite's
// src/ui-dist output must be mirrored there for `agentplan ui` to serve post
// compile. The `build` script chains `build:ui && tsdown && this`, so the
// vite output is always present when this runs.
//
// Cross-platform via fs.cpSync (a Node built-in), so no shell tool and no new
// dependency. Idempotent: the destination is removed first so a rebuild never
// leaves stale assets behind.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const source = path.join(repoRoot, 'src', 'ui-dist')
const destination = path.join(repoRoot, 'dist', 'ui-dist')

if (!fs.existsSync(source)) {
  console.error(
    `copy-ui-dist: missing ${source}. Run \`yarn build:ui\` to build the dashboard first, or use \`yarn build\` which runs the full pipeline.`,
  )
  process.exit(1)
}

fs.rmSync(destination, { force: true, recursive: true })
fs.cpSync(source, destination, { recursive: true })
console.log(`copied ui-dist -> ${path.relative(repoRoot, destination)}`)
