import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

/** The agentplan config file names a workspace may use, in discovery priority order. */
const defaultConfigFileNames = ['agentplan.jsonc', 'agentplan.json']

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

/**
 * Whether `candidate` is `dir` itself or a path nested under it, tested on
 * SEGMENT boundaries (not a naive substring prefix). Both inputs are
 * root-relative POSIX paths, so `.claude/x` is under `.claude` while `.clauderc`
 * is not. Shared by harness-file target attribution and path validation.
 */
function isUnderDir(candidate: string, dir: string): boolean {
  return candidate === dir || candidate.startsWith(`${dir}/`)
}

/**
 * True when the path is relative and stays inside the directory it is joined
 * with: not absolute, and not escaping upward after normalization. Use it on
 * a path read from disk or config before joining it to a root and writing.
 */
function isContainedRelativePath(value: string): boolean {
  if (path.isAbsolute(value)) return false
  const normalized = path.normalize(value)

  return normalized !== '..' && !normalized.startsWith(`..${path.sep}`)
}

/**
 * True when `candidate` is `base` itself or a path nested under it, compared
 * by path segments after resolving both, so `/a/..b` counts as inside `/a`
 * and `/a-b` does not.
 */
function isPathInside(base: string, candidate: string): boolean {
  return isContainedRelativePath(path.relative(base, candidate))
}

/**
 * Canonicalizes a root-relative path into the single form a membership or
 * containment check compares against: forward slashes, collapsed `.` and `//`
 * segments, and a trimmed leading `./` and trailing `/`. Separator-normalizing
 * alone is NOT enough — `.cursor/./mcp.json`, `.codex//config.toml`, and
 * `.claude/./agents/x.md` all alias a protected path, so a bare exact-membership
 * or prefix test would miss them. `path.posix.normalize` collapses `.` segments
 * and `//`; the leading-`./` and trailing-`/` trims fold the remaining spellings
 * of one location. Matching stays CASE-SENSITIVE by design (a case-insensitive
 * volume could still alias `.MCP.json`; case folding is deferred to the caller's
 * containment layer). Shared by harness-file target attribution and settings-target
 * attribution so both fold path aliases identically.
 */
function canonicalizeRootRelativePath(to: string): string {
  const normalized = path.posix.normalize(normalizedRelativePath(to))
  const withoutLeadingDot = normalized.startsWith('./')
    ? normalized.slice(2)
    : normalized
  return withoutLeadingDot.endsWith('/') && withoutLeadingDot !== '/'
    ? withoutLeadingDot.slice(0, -1)
    : withoutLeadingDot
}

/**
 * Probes whether `rootDir` sits on a case-insensitive filesystem, once per call.
 *
 * Probes WITHOUT writing anything, so nothing can be left behind in the user's
 * workspace if the process dies mid-run. It case-flips `rootDir`'s own last path
 * segment and asks whether that variant is the SAME directory — by inode+device,
 * NOT by path string: `realpathSync` on macOS preserves the input casing rather
 * than canonicalizing it, so a string compare wrongly reports case-sensitive. On a
 * case-insensitive volume (macOS/Windows default) both spellings `stat` to one
 * inode; on a case-sensitive volume the variant either does not exist (throws) or
 * is a genuinely distinct directory (different inode). `rootDir` itself must exist
 * (it always does — it is the workspace root).
 *
 * Conservative default: when the last segment has no letter to flip (nothing to
 * probe with) or the resolve throws, it returns case-SENSITIVE — the assumption
 * that never invents a false collision between two genuinely distinct paths.
 *
 * Shared by the harnessFiles expansion-collision check and apply's cross-surface
 * disjointness preflight so both fold path case identically to the real
 * filesystem: two targets differing only in case are the SAME file on a
 * case-insensitive volume and must collide.
 */
function isCaseInsensitiveFilesystem(rootDir: string): boolean {
  const base = path.basename(rootDir)
  const flipped =
    base === base.toLowerCase() ? base.toUpperCase() : base.toLowerCase()
  // No letter to flip (e.g. a purely numeric basename): cannot probe, so assume
  // case-sensitive rather than guess.
  if (flipped === base) return false

  const flippedPath = path.join(path.dirname(rootDir), flipped)
  try {
    const variant = fs.statSync(flippedPath)
    const actual = fs.statSync(rootDir)
    // Same inode on the same device = one physical directory answering both
    // spellings = case-insensitive. A distinct dir (case-sensitive volume that
    // happens to hold both spellings) has a different inode.
    return variant.ino === actual.ino && variant.dev === actual.dev
  } catch {
    // The case-variant does not exist → case-sensitive volume.
    return false
  }
}

/**
 * Whether a folder is the user's home folder. A config there writes each
 * agent's user-level files. Folders are compared by device and inode, so a
 * symlinked home or another letter case of it on a case-insensitive volume,
 * such as /Users/ME for /Users/me, still matches. A path that does not exist
 * is compared as written.
 */
function isHomeFolder(dir: string): boolean {
  try {
    const folder = fs.statSync(dir)
    const home = fs.statSync(os.homedir())

    return folder.ino === home.ino && folder.dev === home.dev
  } catch {
    return path.resolve(dir) === path.resolve(os.homedir())
  }
}

export {
  isHomeFolder,
  canonicalizeRootRelativePath,
  defaultConfigFileNames,
  expandHome,
  isCaseInsensitiveFilesystem,
  isContainedRelativePath,
  isPathInside,
  isUnderDir,
  normalizedRelativePath,
  packageRoot,
  resolveUserPath,
  siblingGeneratedPath,
}
