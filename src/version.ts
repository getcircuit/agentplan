import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Read agentplan's own version from the nearest `package.json` named
 * `agentplan`, walking up from this module's location.
 *
 * This resolves correctly in both layouts the CLI runs from:
 * - dev: `cli.ts` at the repo root, with `package.json` a couple of dirs up
 *   from this `src/` module.
 * - installed: the bundled `dist/cli.mjs` inlines this module, so
 *   `import.meta.url` points at `<installRoot>/pkg/dist/cli.mjs` and the
 *   package.json sits one directory up at `<installRoot>/pkg/package.json`.
 *
 * Walking up to the first `package.json` whose `name` is `agentplan` survives
 * both without hardcoding a relative depth. Throws when no such file is found
 * or it carries no version, because a CLI that cannot name its own version
 * cannot verify a self-install.
 */
export function readPackageVersion(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url))

  while (true) {
    const candidate = path.join(dir, 'package.json')

    if (fs.existsSync(candidate)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          name?: unknown
          version?: unknown
        }

        if (parsed.name === 'agentplan' && typeof parsed.version === 'string') {
          return parsed.version
        }
      } catch {
        // Not agentplan's package.json, or unreadable; keep walking up.
      }
    }

    const parent = path.dirname(dir)

    if (parent === dir) {
      throw new Error('could not resolve agentplan package version')
    }

    dir = parent
  }
}
