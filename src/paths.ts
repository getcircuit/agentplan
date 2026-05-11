import path from 'node:path'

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

export { normalizedRelativePath, siblingGeneratedPath }
