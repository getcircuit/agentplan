import { AGENTS } from '../agents/index.ts'
import type { ListResult } from '../list.ts'
import type { ListSkillsResult } from '../skills/index.ts'
import { stdoutColor } from './colors.ts'

/**
 * MCP list states that are problems worth an individual row. Anything else
 * managed is collapsed into the in-sync summary; inactive targets never appear.
 */
export const MCP_EXCEPTION_STATES = new Set([
  'managed-drifted',
  'stale-managed',
  'user-owned-preserved',
])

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

  const header = anyMatchedBy
    ? `  ${'PATH'.padEnd(pathW)}  ${'ORIGIN'.padEnd(originW)}  MATCHED BY`
    : `  ${'PATH'.padEnd(pathW)}  ORIGIN`

  const divider = anyMatchedBy
    ? `  ${'-'.repeat(pathW)}  ${'-'.repeat(originW)}  ${'-'.repeat(20)}`
    : `  ${'-'.repeat(pathW)}  ${'-'.repeat(originW)}`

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

    if (!anyMatchedBy) {
      lines.push(`  ${sourcePath}  ${originColored}`)
      continue
    }

    const matchedBy = source.matchedBy
      ? stdoutColor(source.matchedBy, 'cyan')
      : '-'

    lines.push(`  ${sourcePath}  ${originColored}  ${matchedBy}`)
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
 * Renders the MCP target status by exception: only drifted, stale, or
 * user-owned targets get rows; the in-sync remainder collapses to one summary
 * line. Inactive targets are dropped entirely. A NEXT hint follows any
 * exception, mirroring the skills view.
 */
function appendMcpTargetStatus(lines: string[], result: ListResult): void {
  const managedTargets = result.mcp.targets.filter(
    (target) => target.artifactState !== 'inactive-target',
  )

  const inactiveTargets = result.mcp.targets.filter(
    (target) => target.artifactState === 'inactive-target',
  )

  const inactiveNote =
    inactiveTargets.length > 0
      ? ` ${stdoutColor(
          `(inactive: ${inactiveTargets
            .map((target) => {
              const reason = inactiveAgentReason(target.targetId)

              return reason ? `${target.targetId} (${reason})` : target.targetId
            })
            .join(', ')})`,
          'dim',
        )}`
      : ''

  const exceptions = managedTargets.filter((target) =>
    MCP_EXCEPTION_STATES.has(target.artifactState),
  )

  const inSyncCount = managedTargets.length - exceptions.length

  if (exceptions.length === 0) {
    lines.push(`  ${inSyncCount} targets managed, in sync${inactiveNote}`)

    return
  }

  const stateW = Math.max(
    5,
    ...exceptions.map((target) => target.artifactState.length),
  )

  const targetW = Math.max(
    6,
    ...exceptions.map((target) => target.targetId.length),
  )

  for (const target of exceptions) {
    lines.push(
      `  ${stdoutColor(target.artifactState.padEnd(stateW), 'yellow')}  ${target.targetId.padEnd(targetW)}  ${target.artifactPath}`,
    )
  }

  lines.push(`  ${inSyncCount} targets managed, in sync${inactiveNote}`)
  // The MCP block surfaces only the MCP-domain warnings here as dim inline
  // hints; the full diagnostics array still reaches the global emitter via
  // emitDiagnostics on stderr.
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
  appendMcpTargetStatus(lines, result)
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
 * detail; the footer answers "what should I run?" in one sentence. Drift that
 * a regenerate would settle routes to `agentplan generate`. User-owned MCP
 * artifacts cannot be repaired by regenerate (the user has to delete or adopt
 * the file), so they get their own verdict instead of a misleading verb.
 */
export function appendStatusFooter(lines: string[], result: ListResult): void {
  const userOwnedPresent = result.mcp.targets.some(
    (target) => target.artifactState === 'user-owned-preserved',
  )

  const regeneratableDrift = result.mcp.targets.some(
    (target) =>
      target.artifactState !== 'inactive-target' &&
      target.artifactState !== 'user-owned-preserved' &&
      MCP_EXCEPTION_STATES.has(target.artifactState),
  )

  const skillsOutOfSync = result.skills?.status === 'out-of-sync'

  lines.push('')
  if (regeneratableDrift || skillsOutOfSync) {
    lines.push(stdoutColor('Next: agentplan generate', ['bold', 'yellow']))
  } else if (userOwnedPresent) {
    lines.push(
      stdoutColor('Action needed: user-owned MCP artifacts (see MCP block).', [
        'bold',
        'cyan',
      ]),
      // Surfacing the actionable next step here so a fresh reader sees the
      // canonical recovery path (declare the missing servers in user config)
      // alongside the verdict, not buried under each preserved row.
      stdoutColor(
        '  tip: declare any missing servers in agentplan.jsonc mcp.servers so Agentplan can merge and own them.',
        'dim',
      ),
    )
  } else {
    lines.push(stdoutColor('Healthy.', 'green'))
  }
}
