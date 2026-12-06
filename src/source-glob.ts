import fs from 'node:fs'
import path from 'node:path'

import { expandHome, resolveUserPath } from './paths.ts'
import { escapeRegExp } from './validation.ts'

/** Whether a source pattern needs glob expansion at all. */
function isGlobPattern(pattern: string): boolean {
  return pattern.includes('*')
}

type Segment = RegExp | '**'

function compileSegments(segments: string[]): Segment[] {
  return segments.map((segment) =>
    segment === '**'
      ? segment
      : new RegExp(`^${segment.split('*').map(escapeRegExp).join('[^/]*')}$`),
  )
}

/** Advances every viable position by one path component. A globstar can
 * consume that component or leave it for the following segment. */
function advance(
  segments: Segment[],
  positions: number[],
  name: string,
): number[] {
  const next = new Set<number>()

  for (let index of positions) {
    while (segments[index] === '**') {
      next.add(index)
      if (index === segments.length - 1) next.add(index + 1)
      index++
    }

    const segment = segments[index]

    if (segment && segment !== '**' && segment.test(name)) next.add(index + 1)
  }

  return [...next]
}

/** Compiles a path pattern once for matching concrete or prospective paths. */
function compilePathMatcher(pattern: string): (filePath: string) => boolean {
  if (!isGlobPattern(pattern)) return (filePath) => pattern === filePath

  const absolute = path.isAbsolute(pattern)
  const segments = compileSegments(pattern.split('/').filter(Boolean))

  return (filePath) => {
    if (path.isAbsolute(filePath) !== absolute) return false

    let positions = [0]

    for (const name of filePath.split('/').filter(Boolean)) {
      positions = advance(segments, positions, name)
      if (positions.length === 0) return false
    }

    return positions.includes(segments.length)
  }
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
 * descends through unrelated trees and, by default, a symlinked ancestor in that
 * prefix is resolved transparently by readdir. Only the wildcard tail is walked segment by
 * segment; statSync (which follows symlinks) decides file-vs-directory so a
 * symlinked source directory or file is still matched.
 *
 * `opts.rejectSymlinkedDirs` (default off) makes the walk throw the moment it
 * would descend into a symlinked directory, naming the path. For a relative
 * pattern this covers the folders of the literal prefix too. The harness-file surface needs this to
 * close a `loop -> .` infinite recursion and an external-symlink tree escape;
 * see `native-source.ts`.
 */
function resolveGlobFiles(
  rootDir: string,
  pattern: string,
  opts?: { rejectSymlinkedDirs?: boolean },
): string[] {
  const expanded = path.normalize(expandHome(pattern))
  const absolute = path.isAbsolute(expanded)
  const allSegments = expanded.split('/').filter(Boolean)

  let literalCount = 0

  while (
    literalCount < allSegments.length &&
    !allSegments[literalCount].includes('*')
  ) {
    literalCount++
  }

  const base = absolute ? path.parse(expanded).root : path.resolve(rootDir)
  const startDir = path.join(base, ...allSegments.slice(0, literalCount))
  const globSegments = compileSegments(allSegments.slice(literalCount))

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

  const walk = (dirAbsolute: string, positions: number[]): void => {
    for (const name of readNames(dirAbsolute)) {
      const next = advance(globSegments, positions, name)

      if (next.length === 0) continue

      const childAbsolute = path.join(dirAbsolute, name)

      if (next.includes(globSegments.length) && statIs('file', childAbsolute)) {
        matches.add(childAbsolute)
      } else if (
        next.some((index) => index < globSegments.length) &&
        statIs('dir', childAbsolute)
      ) {
        guardDescent(childAbsolute)
        walk(childAbsolute, next)
      }
    }
  }

  if (globSegments.length > 0) {
    // A relative pattern's literal folders sit inside the project, so a
    // symlinked one would reach outside it just like a symlink met during the
    // walk. An absolute or `~` pattern names its location as written, and
    // system paths such as macOS `/tmp` are symlinks, so its prefix is trusted.
    if (!absolute) {
      let prefixDir = base
      for (const segment of allSegments.slice(0, literalCount)) {
        prefixDir = path.join(prefixDir, segment)
        guardDescent(prefixDir)
      }
    }
    walk(startDir, [0])
  } else if (statIs('file', startDir)) {
    matches.add(startDir)
  }

  const toReturned = (absolutePath: string): string =>
    absolute ? absolutePath : path.relative(rootDir, absolutePath)

  return [...matches].map(toReturned).sort((a, b) => a.localeCompare(b))
}

/**
 * Resolves one source path, including a single glob segment, into existing
 * directories. Missing sources are ignored so optional folders do not break sync.
 */
function resolveSourcePath(rootDir: string, sourcePath: string): string[] {
  // A leading `~` is the home directory, so a personal skills folder can be
  // declared as `~/Projects/skills` rather than a brittle `../../` chain.
  const absolutePath = resolveUserPath(rootDir, sourcePath)

  if (!sourcePath.includes('*')) {
    if (
      fs.existsSync(absolutePath) &&
      fs.statSync(absolutePath).isDirectory() &&
      !fs.lstatSync(absolutePath).isSymbolicLink()
    ) {
      return [absolutePath]
    }

    return []
  }

  const segments = sourcePath.split('/')
  const globIndex = segments.findIndex((segment) => segment.includes('*'))

  if (globIndex === -1) {
    return []
  }

  const parentPath = resolveUserPath(
    rootDir,
    segments.slice(0, globIndex).join('/') || '.',
  )

  const globPattern = segments[globIndex]
  const remainingSegments = segments.slice(globIndex + 1)

  if (!fs.existsSync(parentPath) || !fs.statSync(parentPath).isDirectory()) {
    return []
  }

  const globRegex = new RegExp(
    `^${globPattern.split('*').map(escapeRegExp).join('.*')}$`,
  )

  const matches: string[] = []

  const entries = fs.readdirSync(parentPath, { withFileTypes: true })

  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue
    }

    if (!entry.isDirectory() || !globRegex.test(entry.name)) {
      continue
    }

    const candidatePath = path.join(
      parentPath,
      entry.name,
      ...remainingSegments,
    )

    if (
      fs.existsSync(candidatePath) &&
      fs.statSync(candidatePath).isDirectory() &&
      !fs.lstatSync(candidatePath).isSymbolicLink()
    ) {
      matches.push(candidatePath)
    }
  }

  return matches.sort()
}

export {
  compilePathMatcher,
  isGlobPattern,
  resolveGlobFiles,
  resolveSourcePath,
}
