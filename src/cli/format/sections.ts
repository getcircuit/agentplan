import { HARNESSES } from '../../agents/index.ts'
import type { HarnessListEntry, ListResult } from '../../list.ts'
import type { ListSkillsResult } from '../../skills/list-skills.ts'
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
  const anyBridgeOnly = sources.some((source) => source.harnesses !== undefined)
  const audienceW = Math.max(
    8,
    ...sources.map(
      (source) =>
        (source.harnesses
          ? audienceFormatter.format(source.harnesses)
          : 'universal'
        ).length,
    ),
  )

  const header = [
    `  ${'PATH'.padEnd(pathW)}`,
    'ORIGIN'.padEnd(originW),
    ...(anyBridgeOnly ? ['AUDIENCE'.padEnd(audienceW)] : []),
    ...(anyMatchedBy ? ['MATCHED BY'] : []),
  ].join('  ')

  const divider = [
    `  ${'-'.repeat(pathW)}`,
    '-'.repeat(originW),
    ...(anyBridgeOnly ? ['-'.repeat(audienceW)] : []),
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

    if (!anyMatchedBy && !anyBridgeOnly) {
      lines.push(`  ${sourcePath}  ${originColored}`)
      continue
    }

    const matchedBy = source.matchedBy
      ? stdoutColor(source.matchedBy, 'cyan')
      : '-'
    const audience = (
      source.harnesses
        ? audienceFormatter.format(source.harnesses)
        : 'universal'
    ).padEnd(audienceW)

    lines.push(
      [
        `  ${sourcePath}`,
        originColored,
        ...(anyBridgeOnly ? [audience] : []),
        ...(anyMatchedBy ? [matchedBy] : []),
      ].join('  '),
    )
  }
}

/**
 * Why a harness is not enabled, shown beside its dimmed name: `disabled` when
 * the config turns it off, otherwise the home-relative path detection looked
 * for, prefixed with `~/` to make the home anchor legible. Null when an
 * undetected harness declares no detection paths.
 */
function disabledHarnessReason(entry: HarnessListEntry): string | null {
  if (entry.reason === 'config') return 'disabled'

  const harness = HARNESSES.find((candidate) => candidate.id === entry.id)
  const firstPath = harness?.detection?.globalConfigPaths?.[0]

  return firstPath ? `no ~/${firstPath}` : null
}

/** One harness name, dimmed with its reason when the harness is not enabled. */
function harnessEntryText(entry: HarnessListEntry): string {
  if (entry.enabled) return entry.id

  const reason = disabledHarnessReason(entry)

  return stdoutColor(reason ? `${entry.id} (${reason})` : entry.id, 'dim')
}

/**
 * Renders the harnesses block: one line for harnesses with a bridge (a
 * generated instruction or skills bridge), one line for harnesses that read
 * AGENTS.md natively. A dim legend above the block defines the two categories
 * the first time the reader meets them; harnesses that are not enabled are
 * dimmed in place with the reason, so the reader sees both every harness the
 * project supports AND why each absent entry is absent.
 */
export function appendHarnessesSection(
  lines: string[],
  result: ListResult,
): void {
  const bridged = result.harnesses
    .filter((entry) => entry.bridge !== 'none')
    .map(harnessEntryText)
  const native = result.harnesses
    .filter((entry) => entry.bridge === 'none')
    .map(harnessEntryText)

  if (bridged.length === 0 && native.length === 0) {
    return
  }

  if (result.harnesses.some((entry) => entry.homeInstructions !== null)) {
    appendHomeHarnessLines(lines, result)
    return
  }

  lines.push(
    stdoutColor(
      'Harnesses: a bridge is a per-harness copy of AGENTS.md or link to .agents/skills; the others read AGENTS.md directly.',
      'dim',
    ),
  )

  if (bridged.length > 0) {
    lines.push(`${stdoutColor('Bridged:', 'bold')} ${bridged.join(', ')}`)
  }

  if (native.length > 0) {
    lines.push(`${stdoutColor('Native:', 'bold')} ${native.join(', ')}`)
  }
}

/**
 * Renders the harnesses block for a config in the home folder, where each
 * harness reads its own user-level instruction file instead of AGENTS.md.
 */
function appendHomeHarnessLines(lines: string[], result: ListResult): void {
  const withFile = result.harnesses
    .filter((entry) => entry.homeInstructions !== 'none')
    .map(harnessEntryText)
  const withoutFile = result.harnesses
    .filter((entry) => entry.homeInstructions === 'none')
    .map(harnessEntryText)

  lines.push(
    stdoutColor(
      'Harnesses: at home each harness reads its own user-level instruction file, such as ~/.codex/AGENTS.md.',
      'dim',
    ),
  )

  if (withFile.length > 0) {
    lines.push(
      `${stdoutColor('User-level file:', 'bold')} ${withFile.join(', ')}`,
    )
  }

  if (withoutFile.length > 0) {
    lines.push(
      `${stdoutColor('No file on disk:', 'bold')} ${withoutFile.join(', ')}`,
    )
  }
}

/** Renders one line per declared MCP server: `name -> harnesses` or `name (disabled)`. */
function appendMcpServerLines(lines: string[], result: ListResult): void {
  for (const server of result.mcp.servers) {
    if (!server.enabled) {
      lines.push(`  ${server.name} ${stdoutColor('(disabled)', 'dim')}`)
      continue
    }

    const harnesses = server.materializedHarnesses.join(', ')

    lines.push(`  ${server.name} -> ${harnesses}`)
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
 * Renders the Harness files section: one line per whole-file harness artifact
 * agentplan owns, each an `(exec)`-marked path when its exec bit is
 * recorded. Nothing is printed when no harness files are owned, so a workspace
 * with no `sources.harnessFiles` shows no empty header. Without this section a
 * configured `sources.harnessFiles` pair leaves no trace in `agentplan list` text even
 * though it reaches the JSON.
 */
export function appendHarnessFilesSection(
  lines: string[],
  result: ListResult,
): void {
  if (result.harnessFiles.length === 0) {
    return
  }

  lines.push('', stdoutColor('Harness files:', 'bold'))
  for (const file of result.harnessFiles) {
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
 * Groups enabled scoped skills by their scope folder and renders the top three
 * by count as `repo (count)`, then `+n more repos`.
 */
function summarizeScopedRepos(scopedSkills: Array<{ scope?: string }>): string {
  const countsByRepo = new Map<string, number>()

  for (const skill of scopedSkills) {
    const repo = skill.scope ?? ''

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
 * skill inventory could not be read.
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
        'Skills: unavailable, the config or skill sources could not be read (run agentplan doctor)',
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
    const globalNames = enabledSkills
      .filter((skill) => skill.materialization !== 'proxied')
      .map((skill) => String(skill.name))

    const scopedSkills = enabledSkills.filter(
      (skill) => skill.materialization === 'proxied',
    )

    if (globalNames.length > 0) {
      lines.push(`  global: ${summarizeNames(globalNames)}`)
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
