// Resolves canonical custom-agent files from the configured sources. A source
// is a directory (optionally one glob segment to fan out across repos). Unlike
// skills, custom-agent sources are global-only: there is no scoped/namespaced
// exposure, because agents are rendered as flat per-harness files with no
// namespace wrapper. The leaf files are agent definitions (`*.md`) rather than
// `SKILL.md` package dirs. Resolution returns ordered, deduplicated
// CanonicalAgent records plus any parse and uniqueness diagnostics, so the
// generator stays free of file reading.

import fs from 'node:fs'
import path from 'node:path'

import { reservedInstructionBasenames } from '../agents/index.ts'
import { type SourceBucket } from '../declared-config.ts'
import { type Diagnostic, error as diagError } from '../diagnostics.ts'
import { normalizedRelativePath } from '../paths.ts'
import { resolveSourcePath } from '../skills/skill-helpers.ts'
import { parseCanonicalAgent, type CanonicalAgent } from './parse.ts'

/**
 * The implicit, always-on built-in custom-agent source. Tool-owned and read
 * regardless of config. It is never a materialization target, so the overlap
 * guard treats it like any other source dir. Resolved relative to rootDir.
 */
const IMPLICIT_CUSTOM_AGENT_SOURCE = '.agentplan/agents'

/**
 * The user-declared custom-agent sources: global-only, optional. Derived from
 * the shared `SourceBucket` (the skills/declared-config source shape) by
 * narrowing to its `global` bucket, so there is one source-of-truth type rather
 * than a parallel hand-rolled declaration.
 */
type CustomAgentSources = Partial<Pick<SourceBucket, 'global'>>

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

  const patterns = sources?.global ?? []
  const resolvedDirs: string[] = []
  for (const pattern of patterns) {
    for (const dir of resolveSourcePath({ rootDir }, pattern)) {
      if (!resolvedDirs.includes(dir)) resolvedDirs.push(dir)
    }
  }

  for (const dir of resolvedDirs) {
    for (const filePath of listAgentFiles(dir)) {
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
  }

  agents.sort((left, right) => left.name.localeCompare(right.name))
  return { agents, diagnostics }
}

export { IMPLICIT_CUSTOM_AGENT_SOURCE, resolveCustomAgents }
export type { CustomAgentSources, ResolveCustomAgentsResult }
