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
import { isGlobPattern, resolveGlobFiles } from '../source-glob.ts'
import { resolveSourcePath } from '../skills/skill-helpers.ts'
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

/**
 * The agent files a pattern matches DIRECTLY (its file half): a file glob
 * (`.agents/*.md`) resolves to each matched file, and a literal file source to
 * itself. Directory matches are handled separately by resolveSourcePath +
 * listAgentFiles, so this returns only files. Absolute paths, so the caller can
 * relativize them the same way it does the directory-derived files.
 */
function resolveAgentFileMatches(rootDir: string, pattern: string): string[] {
  if (isGlobPattern(pattern)) {
    return resolveGlobFiles(rootDir, pattern)
      .map((match) => path.resolve(rootDir, match))
      .filter((absolute) => isAgentFile(path.basename(absolute)))
  }

  const absolute = resolveUserPath(rootDir, pattern)

  return isAgentFileOnDisk(absolute) ? [absolute] : []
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

  const patterns = sources ?? []

  // Each pattern's agent files, in a stable order: directory matches (a folder's
  // contents, with dir-glob fan-out and worktree-shadow skipping via
  // resolveSourcePath) first, then its direct file matches (a file glob or a
  // literal file). Later dedup by path keeps the first occurrence, so a file
  // reachable both ways is counted once.
  const agentFilePaths: string[] = []

  for (const pattern of patterns) {
    for (const dir of resolveSourcePath({ rootDir }, pattern)) {
      agentFilePaths.push(...listAgentFiles(dir))
    }

    agentFilePaths.push(...resolveAgentFileMatches(rootDir, pattern))
  }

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

export { IMPLICIT_CUSTOM_AGENT_SOURCE, resolveCustomAgents }
export type { CustomAgentSources, ResolveCustomAgentsResult }
