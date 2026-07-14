// Shared glob resolution for source patterns. Both the instruction-source
// resolver (generate.ts) and the state resolver (resolve-state.ts) used to split
// a pattern into `dirname` + `basename` and glob only the basename inside a
// LITERAL directory, so a wildcard in the directory portion (a `*` before
// `AGENTS.md`) never matched. This module resolves the whole pattern, with one
// segment semantics shared by the on-disk resolver and the pure-string matcher.
//
// ponytail: this walks directories by hand instead of using node:fs globSync,
// which cannot do two things the old resolvers did and this code must keep: a
// single `*` matches names that begin with a dot (globSync always excludes
// dotfiles), and a leading `~` expands to the home directory. Rolling the walk
// also keeps resolveGlobFiles and patternMatchesPath in exact lockstep, since
// both derive from the same segment rules. Ceiling: a naive recursive walk with
// no ignore list; a `**` pattern rooted at a huge tree scans all of it. Sources
// are small, scoped trees today, so this is fine; swap in a bounded/ignoring
// walker if that stops being true.

import fs from 'node:fs'
import path from 'node:path'

import { expandHome } from './paths.ts'
import { escapeRegExp } from './validation.ts'

/** Whether a source pattern needs glob expansion at all. */
function isGlobPattern(pattern: string): boolean {
  return pattern.includes('*')
}

/** Regex for ONE path segment: `*` matches within the segment (dots included). */
function segmentRegExp(segment: string): RegExp {
  const source = segment.split('*').map(escapeRegExp).join('[^/]*')

  return new RegExp(`^${source}$`)
}

/**
 * Full-match regex for a whole glob pattern: a double-star crosses path
 * separators (a leading double-star segment also matches zero directories), a
 * single `*` matches within one segment and never crosses a separator (dots
 * included), and every other character is literal. Kept in lockstep with
 * resolveGlobFiles so the string matcher and the on-disk resolver agree on what
 * a pattern matches.
 */
function globToRegExp(pattern: string): RegExp {
  let source = ''

  for (let i = 0; i < pattern.length; ) {
    if (pattern.startsWith('**/', i)) {
      // Zero or more leading directory segments, so a leading double-star also
      // matches a root-level file.
      source += '(?:[^/]+/)*'
      i += 3
      continue
    }

    if (pattern.startsWith('**', i)) {
      source += '.*'
      i += 2
      continue
    }

    if (pattern[i] === '*') {
      source += '[^/]*'
      i += 1
      continue
    }

    source += escapeRegExp(pattern[i])
    i += 1
  }

  return new RegExp(`^${source}$`)
}

/**
 * Whether a glob pattern matches a concrete path, by string alone — no disk
 * access. Used to dedupe a literal source already covered by a glob source, so
 * both operands are raw config-declared strings in the same namespace.
 */
function patternMatchesPath(pattern: string, filePath: string): boolean {
  if (!isGlobPattern(pattern)) return pattern === filePath

  return globToRegExp(pattern).test(filePath)
}

/** Entry names at a directory, or none when it is missing or unreadable. */
function readNames(dirAbsolute: string): string[] {
  try {
    return fs.readdirSync(dirAbsolute)
  } catch {
    return []
  }
}

/** Whether a path is a file / directory, following symlinks; false when absent. */
function statIs(kind: 'file' | 'dir', absolutePath: string): boolean {
  try {
    const stats = fs.statSync(absolutePath)
    return kind === 'file' ? stats.isFile() : stats.isDirectory()
  } catch {
    return false
  }
}

/**
 * Every real FILE a glob pattern matches on disk, sorted and de-duplicated. A
 * relative pattern resolves against rootDir and its matches are returned
 * root-relative; a `~`/absolute pattern resolves against the filesystem and its
 * matches are returned absolute (resolveUserPath reads either form). Directories
 * that match are dropped — a source is always a file.
 *
 * The walk starts at the pattern's literal prefix (its leading no-wildcard
 * segments joined onto the base) rather than the filesystem root, so it never
 * descends through unrelated trees and a symlinked ANCESTOR in that prefix is
 * resolved transparently by readdir. Only the wildcard tail is walked segment by
 * segment; statSync (which follows symlinks) decides file-vs-directory so a
 * symlinked source directory or file is still matched.
 *
 * `opts.rejectSymlinkedDirs` (default off, so every existing caller is byte-for-
 * byte unchanged) makes the walk throw the moment it would descend into a
 * symlinked directory, naming the path. The native-file surface needs this to
 * close a `loop -> .` infinite recursion and an external-symlink tree escape;
 * see `native-source.ts`.
 */
function resolveGlobFiles(
  rootDir: string,
  pattern: string,
  opts?: { rejectSymlinkedDirs?: boolean },
): string[] {
  const expanded = expandHome(pattern)
  const absolute = path.isAbsolute(expanded)
  // For an absolute pattern the split leaves a leading '' (from the root slash);
  // drop it so the segments are just the path parts.
  const allSegments = expanded.split('/').filter((segment, index) => {
    return !(absolute && index === 0 && segment === '')
  })

  let literalCount = 0
  while (
    literalCount < allSegments.length &&
    !allSegments[literalCount].includes('*')
  ) {
    literalCount++
  }

  const base = absolute ? path.parse(expanded).root : path.resolve(rootDir)
  const startDir = path.join(base, ...allSegments.slice(0, literalCount))
  const globSegments = allSegments.slice(literalCount)

  const matches = new Set<string>()

  // Refuse to descend into a symlinked directory when the caller asked for it.
  // lstat (not stat) so the link itself is inspected, not its target. Called at
  // the single moment before any recursion into a directory, so it guards both
  // the `**` fan-out and a plain wildcard segment.
  const guardDescent = (dirAbsolute: string): void => {
    if (!opts?.rejectSymlinkedDirs) return
    let isLink = false
    try {
      isLink = fs.lstatSync(dirAbsolute).isSymbolicLink()
    } catch {
      // lstat lost a race with a concurrent unlink; the subsequent readdir just
      // yields nothing, so let the walk continue rather than treating it as a
      // symlink.
      return
    }
    if (isLink) {
      throw new Error(
        `Refusing to follow symlinked directory during native source traversal: ${dirAbsolute}`,
      )
    }
  }

  const walk = (dirAbsolute: string, remaining: string[]): void => {
    const [segment, ...rest] = remaining
    const isLast = rest.length === 0

    if (segment === '**') {
      // Consume zero directories, then one-or-more by recursing into each child
      // directory with the double-star still in play.
      walk(dirAbsolute, rest)
      for (const name of readNames(dirAbsolute)) {
        const childAbsolute = path.join(dirAbsolute, name)
        if (statIs('dir', childAbsolute)) {
          guardDescent(childAbsolute)
          walk(childAbsolute, remaining)
        }
      }
      return
    }

    const matcher = segmentRegExp(segment)
    for (const name of readNames(dirAbsolute)) {
      if (!matcher.test(name)) continue
      const childAbsolute = path.join(dirAbsolute, name)

      if (isLast) {
        if (statIs('file', childAbsolute)) matches.add(childAbsolute)
      } else if (statIs('dir', childAbsolute)) {
        guardDescent(childAbsolute)
        walk(childAbsolute, rest)
      }
    }
  }

  walk(startDir, globSegments)

  const toReturned = (absolutePath: string): string =>
    absolute ? absolutePath : path.relative(rootDir, absolutePath)

  return [...matches].map(toReturned).sort((a, b) => a.localeCompare(b))
}

export { isGlobPattern, patternMatchesPath, resolveGlobFiles }
