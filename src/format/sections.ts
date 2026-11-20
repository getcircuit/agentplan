import { AGENTS } from '../agents/index.ts'
import type { ListResult } from '../list.ts'
import type { ListSkillsResult } from '../skills/index.ts'
import { stdoutColor } from './colors.ts'

const audienceFormatter = new Intl.ListFormat(undefined, {
  style: 'long',
  type: 'conjunction',
})

/** Renders the Sources section, dropping the all-empty MATCHED BY column. */
export function appendSourcesSection(
  lines: string[],
  result: ListResult,
): void {
  const { sources } = result
  const pathW = Math.max(
    4,
    ...sources.map((source) => String(source.path).length),
  )

  const originW = 6
  const anyMatchedBy = sources.some((source) => Boolean(source.matchedBy))
  const anyTargeted = sources.some((source) => source.targets !== undefined)
  const audienceW = Math.max(
    8,
    ...sources.map(
      (source) =>
        (source.targets
          ? audienceFormatter.format(source.targets)
          : 'universal'
        ).length,
    ),
  )

  const header = [
    `  ${'PATH'.padEnd(pathW)}`,
    'ORIGIN'.padEnd(originW),
    ...(anyTargeted ? ['AUDIENCE'.padEnd(audienceW)] : []),
    ...(anyMatchedBy ? ['MATCHED BY'] : []),
  ].join('  ')

  const divider = [
    `  ${'-'.repeat(pathW)}`,
    '-'.repeat(originW),
    ...(anyTargeted ? ['-'.repeat(audienceW)] : []),
    ...(anyMatchedBy ? ['-'.repeat(20)] : []),
  ].join('  ')

  lines.push(
    stdoutColor('Sources:', 'bold'),
    stdoutColor(header, 'bold'),
    stdoutColor(divider, 'dim'),
  )

  for (const source of sources) {
    const sourcePath = String(source.path).padEnd(pathW)
    const origin = String(source.origin || '-').padEnd(originW)
    const originColored =
      source.origin === 'base'
        ? stdoutColor(origin, 'blue')
        : stdoutColor(origin, 'green')

    if (!anyMatchedBy && !anyTargeted) {
      lines.push(`  ${sourcePath}  ${originColored}`)
      continue
    }

    const matchedBy = source.matchedBy
      ? stdoutColor(source.matchedBy, 'cyan')
      : '-'
    const audience = (
      source.targets ? audienceFormatter.format(source.targets) : 'universal'
    ).padEnd(audienceW)

    lines.push(
      [
        `  ${sourcePath}`,
        originColored,
        ...(anyTargeted ? [audience] : []),
        ...(anyMatchedBy ? [matchedBy] : []),
      ].join('  '),
    )
  }
}

/**
 * Home-relative detection path reported alongside an undetected agent so the
 * reader sees what registry detection actually looked for. Returns the first
 * `globalConfigPaths` entry, prefixed with `~/` to make the home anchor
 * legible. Null when the agent declares no detection paths.
 *
 * `key` is an `AgentId`: both the universal-agent caller and the bridge caller
 * now key their maps by agent id.
 */
function inactiveAgentReason(key: string): string | null {
  const agent = AGENTS.find((entry) => entry.id === key)
  const firstPath = agent?.detection?.globalConfigPaths?.[0]

  return firstPath ? `no ~/${firstPath}` : null
}

/**
 * Renders the agents block: one line for bridge harnesses (those that get a
 * generated instruction/skill bridge), one line for universal agents that
 * consume AGENTS.md natively. A dim legend above the block defines the two
 * categories the first time the reader meets them; inactive or undetected
 * names are dimmed in place with the searched detection path so the reader
 * sees both the full menu of agents the workspace supports AND why each
 * absent entry is absent.
 */
export function appendHarnessesSection(
  lines: string[],
  result: ListResult,
): void {
  const bridgeEntries = Object.entries(result.harnesses).map(
    ([name, harness]) => {
      if (harness.active) return name
      const reason = inactiveAgentReason(name)
      const label = reason ? `${name} (${reason})` : name

      return stdoutColor(label, 'dim')
    },
  )

  const universalEntries = result.universalAgents.map((agent) => {
    if (agent.detected) return agent.id
    const reason = inactiveAgentReason(agent.id)
    const label = reason ? `${agent.id} (${reason})` : agent.id

    return stdoutColor(label, 'dim')
  })

  if (bridgeEntries.length === 0 && universalEntries.length === 0) {
    return
  }

  lines.push(
    stdoutColor(
      'Agents: bridges write a per-tool file; universal agents read AGENTS.md.',
      'dim',
    ),
  )

  if (bridgeEntries.length > 0) {
    lines.push(`${stdoutColor('Bridges:', 'bold')} ${bridgeEntries.join(', ')}`)
  }

  if (universalEntries.length > 0) {
    lines.push(
      `${stdoutColor('Universal:', 'bold')} ${universalEntries.join(', ')}`,
    )
  }
}

/** Renders one line per declared MCP server: `name -> targets` or `name (disabled)`. */
function appendMcpServerLines(lines: string[], result: ListResult): void {
  for (const server of result.mcp.servers) {
    if (!server.enabled) {
      lines.push(`  ${server.name} ${stdoutColor('(disabled)', 'dim')}`)
      continue
    }

    const targets = server.materializedTargets.join(', ')

    lines.push(`  ${server.name} -> ${targets}`)
  }
}

/**
 * Renders the MCP-domain warnings as dim inline hints under the server list;
 * the full diagnostics array still reaches the global emitter via
 * emitDiagnostics on stderr.
 */
function appendMcpDiagnosticHints(lines: string[], result: ListResult): void {
  for (const diagnostic of result.mcp.diagnostics) {
    if (diagnostic.severity !== 'warning') continue
    lines.push(`  ${stdoutColor(diagnostic.summary, 'dim')}`)
  }
}

/** Renders the MCP section, or nothing when no servers are declared. */
export function appendMcpSectionText(
  lines: string[],
  result: ListResult,
): void {
  if (result.mcp.servers.length === 0) {
    return
  }

  lines.push('', stdoutColor('MCP:', 'bold'))
  appendMcpServerLines(lines, result)
  appendMcpDiagnosticHints(lines, result)
}

/**
 * Renders the Native files section: one line per whole-file harness artifact
 * agentplan owns (design-05), each an `(exec)`-marked path when its exec bit is
 * recorded. Nothing is printed when no native files are owned, so a workspace
 * with no `sources.files` shows no empty header. Without this section a
 * configured `sources.files` pair leaves no trace in `agentplan list` text even
 * though it reaches the JSON.
 */
export function appendNativeFilesSection(
  lines: string[],
  result: ListResult,
): void {
  if (result.nativeFiles.length === 0) {
    return
  }

  lines.push('', stdoutColor('Native files:', 'bold'))
  for (const file of result.nativeFiles) {
    const marker = file.executable ? ` ${stdoutColor('(exec)', 'dim')}` : ''
    lines.push(`  ${file.path}${marker}`)
  }
}

/** The first three names from an alphabetically sorted list, then `+n more`. */
function summarizeNames(names: string[]): string {
  const sorted = [...names].sort((left, right) => left.localeCompare(right))
  const shown = sorted.slice(0, 3)
  const remaining = sorted.length - shown.length

  if (remaining <= 0) {
    return shown.join(', ')
  }

  return `${shown.join(', ')}, +${remaining} more`
}

/**
 * Groups enabled scoped skills by their repo prefix and renders the top three
 * repos by count as `repo (count)`, then `+n more repos`. A scoped skill's
 * repo is the namespace before the first `:` in its source.
 */
function summarizeScopedRepos(
  scopedSkills: Array<{ source?: string }>,
): string {
  const countsByRepo = new Map<string, number>()

  for (const skill of scopedSkills) {
    const repo =
      typeof skill.source === 'string' ? skill.source.split(':')[0] : ''

    if (!repo) continue
    countsByRepo.set(repo, (countsByRepo.get(repo) ?? 0) + 1)
  }

  const sorted = [...countsByRepo.entries()].sort(
    ([leftRepo, leftCount], [rightRepo, rightCount]) =>
      rightCount !== leftCount
        ? rightCount - leftCount
        : leftRepo.localeCompare(rightRepo),
  )

  const shown = sorted.slice(0, 3).map(([repo, count]) => `${repo} (${count})`)
  const remaining = sorted.length - shown.length

  if (remaining <= 0) {
    return shown.join(', ')
  }

  return `${shown.join(', ')}, +${remaining} more repos`
}

/**
 * Renders the Skills section from the summary in ListResult plus, when
 * available, the full inventory used only to name a few representative skills.
 * Disabled skills are counted, never named. Degrades to a dim note when the
 * skills lock was missing or unreadable.
 */
export function appendSkillsSection(
  lines: string[],
  result: ListResult,
  detail: ListSkillsResult | null,
): void {
  lines.push('')

  if (!result.skills) {
    lines.push(
      stdoutColor(
        'Skills: not generated yet (run agentplan skills generate)',
        'dim',
      ),
    )

    return
  }

  const { disabled, enabled, problems, status } = result.skills
  const statusText =
    status === 'synced'
      ? stdoutColor('synced', 'green')
      : stdoutColor('out of sync', 'yellow')

  lines.push(
    `${stdoutColor('Skills:', 'bold')} ${enabled} enabled, ${disabled} disabled, ${statusText}`,
  )

  // The representative-name breakdown needs the per-skill inventory. When it is
  // unavailable, the count header above still stands on its own.
  if (detail) {
    const enabledSkills = detail.skills.filter((skill) => skill.enabled)
    const standaloneNames = enabledSkills
      .filter((skill) => skill.materialization !== 'proxied')
      .map((skill) => String(skill.name))

    const scopedSkills = enabledSkills.filter(
      (skill) => skill.materialization === 'proxied',
    )

    if (standaloneNames.length > 0) {
      lines.push(`  standalone: ${summarizeNames(standaloneNames)}`)
    }

    if (scopedSkills.length > 0) {
      lines.push(`  scoped: ${summarizeScopedRepos(scopedSkills)}`)
    }
  }

  if (status !== 'synced' && problems.length > 0) {
    lines.push(`  ${stdoutColor(problems[0].message, 'dim')}`)
  }
}

/**
 * Single trailing verdict line. The body sections above carry the per-surface
 * detail; the footer answers "what should I run?" in one sentence. Skills drift
 * that a regenerate would settle routes to `agentplan generate`; MCP artifact
 * health is a doctor concern (`agentplan doctor`), not surfaced here.
 */
export function appendStatusFooter(lines: string[], result: ListResult): void {
  const skillsOutOfSync = result.skills?.status === 'out-of-sync'

  lines.push('')
  if (result.configDiagnostics.length > 0) {
    for (const diagnostic of result.configDiagnostics) {
      lines.push(stdoutColor(diagnostic.summary, 'yellow'))
    }
    lines.push(
      stdoutColor('Next: restore the extends base, then agentplan generate', [
        'bold',
        'yellow',
      ]),
    )
  } else if (skillsOutOfSync) {
    lines.push(stdoutColor('Next: agentplan generate', ['bold', 'yellow']))
  } else {
    lines.push(stdoutColor('Healthy.', 'green'))
  }
}
