// Source-reading plumbing for the harnessFiles surface. These are the
// reusable engine pieces only: resolving which files a native source matches and
// reading one as text. No config key, planner, or surface is wired here yet.

import fs from 'node:fs'

import { resolveGlobFiles } from './source-glob.ts'

/**
 * Resolves a harness-file source to the concrete files it matches, on disk.
 *
 * A `source` is either a glob (any `*`) or a plain folder written with a trailing
 * `/`, which recurses over the whole subtree. Matching reuses the shared
 * source-glob machinery (`resolveGlobFiles`), so the dot-skip, base, and segment
 * rules stay in lockstep with instructions, skills, and customAgents — one walker
 * serves both forms.
 *
 * The folder form normalizes to `<dir>/**\/*`, not the design's shorthand
 * `<dir>/**`: that matcher only records a match at a terminal FILENAME segment, so
 * a bare trailing `**` (which has none) matches nothing. `**\/*` is the concrete
 * spelling of "every file under the directory, any depth."
 *
 * Unlike the other surfaces, this walk REFUSES to follow a symlinked directory:
 * it throws, naming the offending path, the moment it would descend into one.
 * That closes the `loop -> .` infinite recursion (a DoS) and the tree escape an
 * external directory symlink would open, for the folder form AND explicit globs
 * alike, including a symlinked folder the source names directly (`linked/`). Symlinked files (not directories) are still matched as sources.
 */
function resolveNativeSourceFiles(rootDir: string, source: string): string[] {
  const pattern = source.endsWith('/') ? `${source}**/*` : source
  return resolveGlobFiles(rootDir, pattern, { rejectSymlinkedDirs: true })
}

/**
 * Reads a matched native source file as text, rejecting non-UTF-8 (binary)
 * content with a fatal, path-naming error.
 *
 * The artifact write path is text-only: content is a `string` and ownership is
 * proven by hashing the target read as UTF-8. A binary source (PNG, font,
 * compiled blob) would be corrupted on read and drift-hashed wrong, so v1 defines
 * a valid source as UTF-8-decodable and fails loud at read time (per matched
 * file, since which files a glob matches is unknown until expansion). Validity is
 * decided by a STRICT decode (`fatal: true`) of the raw bytes; a plain `'utf8'`
 * read would silently replace invalid bytes with U+FFFD and hide the problem.
 */
function readNativeSource(absolutePath: string): string {
  const bytes = fs.readFileSync(absolutePath)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error(
      `Native source is not valid UTF-8 (binary sources are unsupported): ${absolutePath}`,
    )
  }
}

export { readNativeSource, resolveNativeSourceFiles }
