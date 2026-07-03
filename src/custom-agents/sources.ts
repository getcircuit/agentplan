// Resolves canonical custom-agent files from the configured sources. A source
// follows one rule: a DIRECTORY contributes every agent file it holds ("a folder
// means everything in it"), and a FILE or file GLOB contributes the files it
// matches ("a glob means the files it matches"). A directory glob still fans out
// across repos (`*/.agentplan/agents`), and a file glob (`.agents/*.md`) now
// resolves too. Unlike skills, custom-agent sources are global-only: there is no
// scoped/namespaced exposure, because agents are rendered as flat per-harness
// files with no namespace wrapper. The leaf files are agent definitions (`*.md`)
// rather than `SKILL.md` package dirs. Resolution returns ordered, deduplicated
// CanonicalAgent records plus any parse and uniqueness diagnostics, so the
// generator stays free of file reading.

import fs from 'node:fs'
import path from 'node:path'

import { reservedInstructionBasenames } from '../agents/index.ts'
import { error as diagError } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { normalizedRelativePath, resolveUserPath } from '../paths.ts'
import { isGlobPattern } from '../source-glob.ts'
import { resolveSourcePath } from '../skills/skill-helpers.ts'
import { escapeRegExp } from '../validation.ts'
import { parseCanonicalAgent } from './parse.ts'
import type { CanonicalAgent } from './parse.ts'

/**
 * The implicit, always-on built-in custom-agent source. Tool-owned and read
 * regardless of config. It is never a materialization target, so the overlap
 * guard treats it like any other source dir. Resolved relative to rootDir.
 */
const IMPLICIT_CUSTOM_AGENT_SOURCE = '.agentplan/agents'

/**
 * The user-declared custom-agent sources: a flat list of source dirs/globs,
 * global-only (there is no scoped/namespaced concept for agents). The same flat
 * `string[]` shape as `sources.instructions`.
 */
type CustomAgentSources = string[]

type ResolveCustomAgentsResult = {
  agents: CanonicalAgent[]
  diagnostics: Diagnostic[]
}

/** Agent files end in `.md`; Copilot canonical files may use `.agent.md`. */
function isAgentFile(name: string): boolean {
  return name.endsWith('.md')
}

/** Lists the agent definition files directly inside one resolved source dir. */
function listAgentFiles(dir: string): string[] {
  let entries: fs.Dirent[]

  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }

  return entries
    .filter((entry) => entry.isFile() && isAgentFile(entry.name))
    .map((entry) => path.join(dir, entry.name))
    .sort((left, right) => left.localeCompare(right))
}

/** True when the absolute path is an agent file on disk. */
function isAgentFileOnDisk(absolutePath: string): boolean {
  try {
    return (
      isAgentFile(path.basename(absolutePath)) &&
      fs.statSync(absolutePath).isFile()
    )
  } catch {
    return false
  }
}

/** Anchored regex for a single glob segment, `*` matching within the segment. */
function leafRegExp(leaf: string): RegExp {
  return new RegExp(`^${leaf.split('*').map(escapeRegExp).join('[^/]*')}$`)
}

/**
 * Splits a glob pattern whose LAST segment is the wildcard into its directory
 * prefix and that leaf, or null when the pattern is not a glob or the wildcard
 * is confined to the prefix (a directory source, no file half). The prefix is
 * resolved by the caller through resolveSourcePath, so a file glob inherits the
 * SAME single-segment, dotdir-skipping, worktree-shadow-aware fan-out a directory
 * source gets — which is what keeps a wildcard directory segment from descending
 * into a managed output under a dot-dir.
 */
function fileGlobParts(
  pattern: string,
): { prefix: string; leaf: string } | null {
  if (!isGlobPattern(pattern)) return null

  const segments = pattern.split('/')
  const leaf = segments.at(-1) ?? ''

  if (!isGlobPattern(leaf)) return null

  return { prefix: segments.slice(0, -1).join('/') || '.', leaf }
}

/**
 * The agent files the FILE half of a source pattern matches. A literal (no-glob)
 * pattern that names a file resolves to itself; a file glob matches its leaf
 * against the plain (non-dot) files in each resolved prefix dir. Keeps the guard,
 * which shares this resolver, matched to what generation actually reads.
 */
function matchLeafFiles(rootDir: string, pattern: string): string[] {
  if (!isGlobPattern(pattern)) {
    const absolute = resolveUserPath(rootDir, pattern)

    return isAgentFileOnDisk(absolute) ? [absolute] : []
  }

  const parts = fileGlobParts(pattern)

  if (!parts) return []

  const leafRegex = leafRegExp(parts.leaf)
  const files: string[] = []

  for (const dir of resolveSourcePath({ rootDir }, parts.prefix)) {
    let entries: fs.Dirent[]

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      // Skip dot entries, matching resolveSourcePath's fan-out policy, so a
      // wildcard leaf never picks up a hidden managed file that the shared guard
      // would then have to special-case.
      if (entry.name.startsWith('.')) continue
      if (!entry.isFile() || !isAgentFile(entry.name)) continue
      if (!leafRegex.test(entry.name)) continue
      files.push(path.join(dir, entry.name))
    }
  }

  return files
}

/**
 * Whether a source pattern WOULD read a file at `relativePath` (root-relative)
 * under its normal resolution rules, whether or not that file exists yet. The
 * guard uses this to compare a source against a materialized OUTPUT path the file
 * does not (yet) occupy: a literal-string comparison of a glob pattern misses a
 * sibling-file match like `*.md` onto a generated `AGENTS.md`, while collapsing
 * the glob lexically would over-match. Deciding it through the SAME rules
 * matchLeafFiles uses — dot-skip, isAgentFile leaf, prefix via resolveSourcePath —
 * keeps the guard flagging exactly the outputs resolution would read, no more.
 */
function customAgentSourceWouldRead(
  rootDir: string,
  pattern: string,
  relativePath: string,
): boolean {
  const base = path.basename(relativePath)

  if (base.startsWith('.') || !isAgentFile(base)) return false

  if (!isGlobPattern(pattern)) {
    return (
      resolveUserPath(rootDir, pattern) === path.resolve(rootDir, relativePath)
    )
  }

  const parts = fileGlobParts(pattern)

  if (!parts || !leafRegExp(parts.leaf).test(base)) return false

  const dirAbsolute = path.resolve(rootDir, path.dirname(relativePath))

  return resolveSourcePath({ rootDir }, parts.prefix).some(
    (dir) => path.resolve(dir) === dirAbsolute,
  )
}

/**
 * Every agent FILE the configured sources read, deduplicated with first-seen
 * order preserved. A directory (or directory glob) contributes its agent files;
 * a file or file glob contributes its matched files. This is the ONE resolver
 * behind agent resolution, the source↔output guards, and the read-only state
 * projection, so what the guard protects and what the UI reports can never drift
 * from what generation actually reads.
 */
function resolveCustomAgentSourcePaths(
  rootDir: string,
  sources: CustomAgentSources | undefined,
): string[] {
  const files: string[] = []

  for (const pattern of sources ?? []) {
    for (const dir of resolveSourcePath({ rootDir }, pattern)) {
      files.push(...listAgentFiles(dir))
    }

    files.push(...matchLeafFiles(rootDir, pattern))
  }

  return [...new Set(files)]
}

/**
 * The paths the source↔output overlap guards must compare against materialized
 * outputs for a set of custom-agent sources. For each pattern:
 *
 * - every resolved source dir and every resolved agent file — exactly what
 *   resolution reads today, so an existing overlap is caught with the concrete
 *   colliding path as its label;
 * - every managed OUTPUT path (from `outputRelativePaths`) the pattern WOULD read
 *   even though the file is not there yet — so a glob that will land on a
 *   freshly generated output (e.g. `*.md` onto `AGENTS.md`) is caught on the
 *   FIRST run, not only after generation creates the file. Decided by
 *   customAgentSourceWouldRead, i.e. resolution's own rules, so it never flags an
 *   output resolution would not read;
 * - the pattern's literal path ONLY when nothing concrete resolved, as the
 *   fallback that catches a source aimed at a not-yet-existing output DIRECTORY
 *   (e.g. `.claude/agents/*.md` under an empty `.claude/agents`). Skipping it
 *   when resolved files exist avoids double-reporting one config entry as both
 *   its resolved file and its literal glob.
 *
 * Deduplicated. Both guard entry points build candidates from this, so they
 * cannot diverge, and the guard flags exactly the owned paths — present or
 * future — that resolution reads.
 */
function customAgentSourceGuardTargets(
  rootDir: string,
  sources: CustomAgentSources | undefined,
  outputRelativePaths: string[] = [],
): string[] {
  const targets = new Set<string>()

  for (const pattern of sources ?? []) {
    const dirs = resolveSourcePath({ rootDir }, pattern)
    const files = matchLeafFiles(rootDir, pattern)

    for (const dir of dirs) targets.add(dir)
    for (const file of files) targets.add(file)

    for (const relativePath of outputRelativePaths) {
      if (customAgentSourceWouldRead(rootDir, pattern, relativePath)) {
        targets.add(resolveUserPath(rootDir, relativePath))
      }
    }

    if (dirs.length === 0 && files.length === 0) {
      targets.add(resolveUserPath(rootDir, pattern))
    }
  }

  return [...targets]
}

/**
 * Resolves every configured global source directory into the canonical agents
 * they hold. Files are parsed and validated; a parse failure
 * yields diagnostics and the file is skipped. A duplicate canonical `name`
 * across files is a hard error (identity collision). A file named to collide
 * with an ambient instruction basename (AGENTS.md/CLAUDE.md/GEMINI.md) is a
 * reserved-file error: such a file would be force-loaded as instructions.
 */
function resolveCustomAgents({
  rootDir,
  sources,
}: {
  rootDir: string
  sources: CustomAgentSources | undefined
}): ResolveCustomAgentsResult {
  const diagnostics: Diagnostic[] = []
  const agents: CanonicalAgent[] = []
  const seenPaths = new Set<string>()
  const byName = new Map<string, CanonicalAgent>()
  const reserved = new Set(
    reservedInstructionBasenames().map((name) => name.toLowerCase()),
  )

  const agentFilePaths = resolveCustomAgentSourcePaths(rootDir, sources)

  for (const filePath of agentFilePaths) {
    const relativePath = normalizedRelativePath(
      path.relative(rootDir, filePath),
    )

    if (seenPaths.has(relativePath)) continue
    seenPaths.add(relativePath)

    const basename = path.basename(filePath)

    if (reserved.has(basename.toLowerCase())) {
      diagnostics.push(
        diagError(
          'custom-agent-reserved-file',
          `Custom agent file ${relativePath} collides with an ambient instruction filename`,
          {
            source: relativePath,
            detail:
              `${basename} is auto-loaded as always-on instructions by AGENTS-convention ` +
              'harnesses, so it cannot also be a canonical agent definition. Rename the file.',
          },
        ),
      )
      continue
    }

    const result = parseCanonicalAgent(
      fs.readFileSync(filePath, 'utf8'),
      relativePath,
    )

    if (!result.ok) {
      diagnostics.push(...result.diagnostics)
      continue
    }

    const existing = byName.get(result.agent.name)

    if (existing) {
      diagnostics.push(
        diagError(
          'custom-agent-duplicate-name',
          `Duplicate custom agent name "${result.agent.name}"`,
          {
            source: relativePath,
            detail: `Already defined by ${existing.sourcePath}. Agent names are the identity and must be unique.`,
          },
        ),
      )
      continue
    }

    byName.set(result.agent.name, result.agent)
    agents.push(result.agent)
  }

  agents.sort((left, right) => left.name.localeCompare(right.name))

  return { agents, diagnostics }
}

export {
  customAgentSourceGuardTargets,
  IMPLICIT_CUSTOM_AGENT_SOURCE,
  resolveCustomAgents,
  resolveCustomAgentSourcePaths,
}
export type { CustomAgentSources, ResolveCustomAgentsResult }
