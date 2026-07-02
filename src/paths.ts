import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

/**
 * The agentplan package root: the directory of the nearest `package.json` named
 * `agentplan`, walking up from this module.
 *
 * Resolves correctly in both layouts the CLI runs from, without hardcoding a
 * relative depth:
 * - dev: `src/` modules under the repo root, where `package.json` is the repo root.
 * - installed: the bundled `dist/cli.mjs` inlines this module, so its sibling
 *   `package.json` (one dir up from `dist/`) is the package root.
 *
 * From the root, build outputs are addressed as `dist/...` (e.g. the dashboard
 * bundle at `dist/ui`), identically in both layouts. Throws when no agentplan
 * `package.json` is found.
 */
function packageRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url))

  while (true) {
    const candidate = path.join(dir, 'package.json')

    if (fs.existsSync(candidate)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          name?: unknown
        }

        if (parsed.name === 'agentplan') return dir
      } catch {
        // Not agentplan's package.json, or unreadable; keep walking up.
      }
    }

    const parent = path.dirname(dir)

    if (parent === dir) {
      throw new Error('could not resolve agentplan package root')
    }

    dir = parent
  }
}

/** Expands a leading `~` to the user's home directory; other paths pass through unchanged. */
function expandHome(filePath: string): string {
  if (filePath === '~') return os.homedir()
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2))
  }

  return filePath
}

/**
 * The single resolver for every user-supplied config path (instruction
 * sources, `extends`, skill sources, file-preference patterns, custom-agent
 * sources, and any other path a user writes into their config): expands a
 * leading `~` to the home directory, then resolves the result against
 * `rootDir` unless it is already absolute. Every user-config path must go
 * through this function so `~/...` behaves identically everywhere, instead of
 * only where a call site remembered to expand it.
 */
function resolveUserPath(rootDir: string, inputPath: string): string {
  const expanded = expandHome(inputPath)

  return path.isAbsolute(expanded) ? expanded : path.resolve(rootDir, expanded)
}

/**
 * Returns the path to a generated sibling file by replacing the source
 * file's extension with the given suffix. For example,
 * `siblingGeneratedPath('/root/agentplan.jsonc', 'lock.json')` returns
 * `/root/agentplan.lock.json`.
 */
function siblingGeneratedPath(sourcePath: string, suffix: string): string {
  const extension = path.extname(sourcePath)
  const basename = extension
    ? path.basename(sourcePath, extension)
    : path.basename(sourcePath)

  return path.join(path.dirname(sourcePath), `${basename}.${suffix}`)
}

/**
 * Normalizes a relative path to always use forward slashes,
 * regardless of the platform's path separator.
 */
function normalizedRelativePath(value: string): string {
  return value.split(path.sep).join('/')
}

export {
  expandHome,
  normalizedRelativePath,
  packageRoot,
  resolveUserPath,
  siblingGeneratedPath,
}
