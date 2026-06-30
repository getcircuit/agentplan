import path from 'node:path'
import os from 'node:os'

/** Expands a leading `~` to the user's home directory; other paths pass through unchanged. */
function expandHome(filePath: string): string {
  if (filePath === '~') return os.homedir()
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2))
  }

  return filePath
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

export { expandHome, normalizedRelativePath, siblingGeneratedPath }
