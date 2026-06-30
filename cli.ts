#!/usr/bin/env node

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs, styleText } from 'node:util'
import { pathToFileURL } from 'node:url'

import { UserFacingError, generate } from './src/generate.ts'
import type { GenerateResult, UserConfig } from './src/generate.ts'
import { applySkillOutputs } from './src/apply.ts'
import type {
  ArtifactOperations,
  ArtifactOutcome,
} from './src/artifacts/materialize.ts'
import { AGENTS } from './src/agents/index.ts'
import type { AgentId } from './src/agents/index.ts'
import { hasErrors, warning as diagWarning } from './src/diagnostics.ts'
import type {
  Diagnostic,
  DiagnosticFix,
  DiagnosticSeverity,
} from './src/diagnostics.ts'
import { parseJsonc } from './src/validation.ts'
import { list } from './src/list.ts'
import type { ListResult } from './src/list.ts'
import { projectMcpGenerateState } from './src/mcp/state-projection.ts'
import type { McpGenerateArtifactState } from './src/mcp/state-projection.ts'
import { siblingGeneratedPath } from './src/paths.ts'
import { doctor } from './src/doctor.ts'
import { cleanWorkspace } from './src/clean.ts'
import type { CleanArtifactReport, CleanResult } from './src/clean.ts'
import { startUi } from './src/ui.ts'

import {
  UserFacingError as SkillUserFacingError,
  generateSkills,
  listSkills,
  resolvedSourcesFromConfig,
  doctorSkills,
} from './src/skills/index.ts'
import type {
  SkillGeneratorOptions,
  ListSkillsResult,
} from './src/skills/index.ts'
import { applyConfigEdit } from './src/config-pipeline.ts'
import { doctorCustomAgents } from './src/custom-agents/index.ts'
import {
  generateWorkspace,
  buildSurfaceInputs,
} from './src/generate-workspace.ts'
import type { GenerateReportData } from './src/generate-workspace.ts'
import { readPackageVersion } from './src/version.ts'
import { runInstallSelf } from './src/install/run-install-self.ts'
import { runUninstall } from './src/install/run-uninstall.ts'
import { runUpdate } from './src/update/run-update.ts'

type Command =
  | 'clean'
  | 'doctor'
  | 'generate'
  | 'help'
  | 'install-self'
  | 'list'
  | 'skills'
  | 'ui'
  | 'uninstall'
  | 'update'
  | 'version'

type SkillsSubcommand =
  | 'disable'
  | 'doctor'
  | 'enable'
  | 'generate'
  | 'help'
  | 'list'
  | 'sources'

type CliOptions = {
  command: Command
  configPath: string
  dryRun?: boolean
  filter?: 'disabled' | 'enabled'
  format?: 'json' | 'text'
  skillsSubcommand?: SkillsSubcommand
  skillsKey?: string
  open?: boolean
  /** install-self/update/uninstall flags. */
  install?: InstallCliOptions
}

/**
 * Flags for the self-hosted install lifecycle commands (`install-self`,
 * `update`, `uninstall`). Grouped so the shared parser stays readable and the
 * three handlers read exactly the fields they own.
 */
type InstallCliOptions = {
  /** install-self: extracted package directory (the npm tarball's `package/` root). */
  from?: string
  /** install-self: release manifest path for version cross-check. */
  manifest?: string
  /** install-self/uninstall: override the install root. */
  installRoot?: string
  /** install-self: override the bin directory. */
  binDir?: string
  /** update: explicit target version, such as `0.2.2`. */
  target?: string
  /** install-self/update: replace a foreign entry or reinstall/downgrade. */
  force?: boolean
  /** Emit a machine-readable JSON result. */
  json?: boolean
}

type GenerateMcpArtifactReport = {
  targetId: string
  artifactPath: string
  state: McpGenerateArtifactState
  status: string
  reason: string
  preference: string
  preferenceSource: string
  outputFamily: string
}

/**
 * One materialized (or, on a dry run, planned) change on a non-MCP surface,
 * with the verb already projected into the report's vocabulary. `state` is
 * 'written' | 'removed' | 'linked' | 'unlinked' | 'preserved'.
 */
type GenerateSurfaceRow = {
  state: string
  artifactPath: string
}

type GenerateReport = {
  configPath: string
  dryRun: boolean
  /** True when nothing changed on any surface this run. */
  noOp: boolean
  /**
   * What happened to AGENTS.md: 'updated' when written or rewritten,
   * 'unchanged' when already current, null when this run produced no
   * AGENTS.md content (e.g. a dry run, or a workspace with no sources).
   */
  agents: 'updated' | 'unchanged' | null
  mcpArtifacts: GenerateMcpArtifactReport[]
  /** Harness surface rows: instruction file copies and bridge symlinks. */
  harnessArtifacts: GenerateSurfaceRow[]
  /** Skills runtime rows: package symlinks, proxy packages, legacy cleanup. */
  skillArtifacts: GenerateSurfaceRow[]
  /** Custom-agent rows: per-harness subagent definition files. */
  customAgentArtifacts: GenerateSurfaceRow[]
}

const defaultConfigFileNames = ['agentplan.jsonc', 'agentplan.json']

type StyleTextStyle = Parameters<typeof styleText>[0]

function stderrColor(text: string, code: StyleTextStyle): string {
  if (!process.stderr.isTTY || process.env.NO_COLOR) {
    return text
  }

  return styleText(code, text)
}

function stdoutColor(text: string, code: StyleTextStyle): string {
  if (process.env.NO_COLOR) {
    return text
  }

  return styleText(code, text, { validateStream: false })
}

/**
 * Wraps a UserFacingError thrown out of the generator into a one-line bold
 * error block on stderr. The unified Diagnostic pipeline carries every
 * structured signal; this is the catch handler for hard failures that
 * never reached the diagnostic accumulator (config-parse errors, etc.).
 */
function formatUserFacingError(message: string): string {
  const summary = message.split('\n')[0]
  const tail = message.split('\n').slice(1).join('\n')
  const head = `${stderrColor('Error:', ['bold', 'red'])} ${stderrColor(summary, 'bold')}`

  return tail ? `${head}\n${tail}` : head
}

const SEVERITY_LABEL: Record<DiagnosticSeverity, string> = {
  error: 'Error',
  warning: 'Warning',
  notice: 'Note',
}

const SEVERITY_STYLE: Record<DiagnosticSeverity, StyleTextStyle> = {
  error: ['bold', 'red'],
  warning: ['bold', 'yellow'],
  notice: 'dim',
}

/**
 * Renders one diagnostic. Severity drives label and color; structured fix
 * data drives the `Fix:` line at render time so producers never embed it in
 * the summary. Notices render dim because they are informational, not
 * actionable on their own.
 */
function formatDiagnostic(diagnostic: Diagnostic): string {
  const { code, detail, fix, severity, source, summary } = diagnostic
  const label = SEVERITY_LABEL[severity]
  const style = SEVERITY_STYLE[severity]

  if (severity === 'notice') {
    const sourceTail = source ? ` ${source}` : ''

    return stderrColor(`${label}: ${summary}${sourceTail}`, style)
  }

  const lines = [
    `${stderrColor(`${label}:`, style)} ${stderrColor(summary, 'bold')}${
      source ? ` ${stderrColor(`(${source})`, 'dim')}` : ''
    }`,
  ]

  if (detail) {
    for (const detailLine of detail.split('\n')) {
      lines.push(`  ${detailLine}`)
    }
  }

  if (fix) {
    lines.push(`  ${formatDiagnosticFix(fix)}`)
  }

  lines.push(`  ${stderrColor(`Code: ${code}`, 'dim')}`)

  return lines.join('\n')
}

function formatDiagnosticFix(fix: DiagnosticFix): string {
  const label = stderrColor('Fix:', ['bold', 'cyan'])

  if (fix.kind === 'run') {
    return `${label} ${fix.command}`
  }

  if (fix.kind === 'edit') {
    return `${label} edit ${fix.path} (${fix.instruction})`
  }

  return `${label} ${fix.text}`
}

function emitDiagnostics(diagnostics: Diagnostic[]): void {
  for (const diagnostic of diagnostics) {
    console.error(formatDiagnostic(diagnostic))
  }
}

function emitVerificationResult(result: { diagnostics: Diagnostic[] }): number {
  emitDiagnostics(result.diagnostics)

  return hasErrors(result.diagnostics) ? 1 : 0
}

function outputFormat(format?: 'json' | 'text'): 'json' | 'text' {
  return format || (process.stdout.isTTY ? 'text' : 'json')
}

/**
 * MCP list states that are problems worth an individual row. Anything else
 * managed is collapsed into the in-sync summary; inactive targets never appear.
 */
const MCP_EXCEPTION_STATES = new Set([
  'managed-drifted',
  'stale-managed',
  'user-owned-preserved',
])

/** True when the workspace was invoked through its `make` wrapper, where `make skills` exists. */
function isWorkspaceMakeWrapped(): boolean {
  // make exports MAKELEVEL to every recipe it runs, so its presence means the
  // CLI was launched via `make agentplan`/`make skills` rather than a bare
  // `node cli.ts`. The wrapper-only `make skills` hint is safe only then.
  return Boolean(process.env.MAKELEVEL)
}

/** The command that opens the full skills tree, adapted to how the CLI was launched. */
function skillsTreeHintCommand(): string {
  return isWorkspaceMakeWrapped() ? 'make skills' : 'agentplan skills list'
}

/** Renders the Sources section, dropping the all-empty MATCHED BY column. */
function appendSourcesSection(lines: string[], result: ListResult): void {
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
function appendHarnessesSection(lines: string[], result: ListResult): void {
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
function appendMcpSectionText(lines: string[], result: ListResult): void {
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
function appendSkillsSection(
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

function formatInstructionListText(
  result: ListResult,
  skillsDetail: ListSkillsResult | null,
): string {
  const lines = [`${stdoutColor('Config:', 'bold')} ${result.configPath}`, '']

  appendSourcesSection(lines, result)
  lines.push('')
  appendHarnessesSection(lines, result)
  appendMcpSectionText(lines, result)
  appendSkillsSection(lines, result, skillsDetail)
  appendStatusFooter(lines, result)

  // This formatter is the text path only, so the make-skills hint always
  // prints here; JSON output never reaches this function.
  lines.push(
    '',
    stdoutColor(`Full skills tree: ${skillsTreeHintCommand()}`, 'dim'),
  )

  return lines.join('\n')
}

/**
 * Single trailing verdict line. The body sections above carry the per-surface
 * detail; the footer answers "what should I run?" in one sentence. Drift that
 * a regenerate would settle routes to `agentplan generate`. User-owned MCP
 * artifacts cannot be repaired by regenerate (the user has to delete or adopt
 * the file), so they get their own verdict instead of a misleading verb.
 */
function appendStatusFooter(lines: string[], result: ListResult): void {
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

function formatSkillsListText(result: ListSkillsResult): string {
  const {
    disabled,
    enabled,
    globalSkills,
    problems,
    skills,
    unmanagedRuntimeSkills,
  } = result

  const nameW = Math.max(4, ...skills.map((skill) => String(skill.name).length))
  const statusW = 8
  const scopeW = 10
  const sourceW = Math.max(
    6,
    ...skills.map((skill) => String(skill.source).length),
  )

  const statusText = (skill: ListSkillsResult['skills'][number]) =>
    skill.enabled
      ? stdoutColor('enabled'.padEnd(statusW), 'green')
      : stdoutColor('disabled'.padEnd(statusW), 'red')

  const scopeText = (skill: ListSkillsResult['skills'][number]) =>
    skill.materialization === 'proxied'
      ? stdoutColor('scoped'.padEnd(scopeW), 'yellow')
      : stdoutColor('standalone'.padEnd(scopeW), 'blue')

  const nameText = (skill: ListSkillsResult['skills'][number]) => {
    const name = String(skill.name).padEnd(nameW)

    if (skill.materialization !== 'proxied') return name

    const sourceRepo =
      typeof skill.source === 'string' ? skill.source.split(':')[0] : ''

    const prefix = `${sourceRepo}-`

    if (!sourceRepo || !String(skill.name).startsWith(prefix)) return name

    return stdoutColor(prefix, 'dim') + name.slice(prefix.length)
  }

  const matchedByText = (skill: ListSkillsResult['skills'][number]) => {
    const matchedBy = skill.matchedBy?.replace(/^(manifest|skill):/, '') || '-'

    if (matchedBy !== '-') {
      return stdoutColor(matchedBy, 'cyan')
    }

    return matchedBy
  }

  const lines = [
    stdoutColor(
      `${'NAME'.padEnd(nameW)}  ${'STATUS'.padEnd(statusW)}  ${'SCOPE'.padEnd(scopeW)}  ${'SOURCE'.padEnd(sourceW)}  MATCHED BY`,
      'bold',
    ),
    stdoutColor(
      `${'-'.repeat(nameW)}  ${'-'.repeat(statusW)}  ${'-'.repeat(scopeW)}  ${'-'.repeat(sourceW)}  ${'-'.repeat(20)}`,
      'dim',
    ),
  ]

  for (const skill of skills) {
    lines.push(
      `${nameText(skill)}  ${statusText(skill)}  ${scopeText(skill)}  ${String(skill.source).padEnd(sourceW)}  ${matchedByText(skill)}`,
    )
  }

  if (unmanagedRuntimeSkills.length > 0) {
    const unmanagedNameW = Math.max(
      4,
      ...unmanagedRuntimeSkills.map((skill) => skill.length),
    )

    const unmanagedSourceW = Math.max(
      6,
      ...unmanagedRuntimeSkills.map(
        (skill) => `.agents/skills/${skill}`.length,
      ),
    )

    lines.push(
      '',
      stdoutColor('Project-local unmanaged skills:', 'bold'),
      stdoutColor(`${'NAME'.padEnd(unmanagedNameW)}  SOURCE`, 'bold'),
      stdoutColor(
        `${'-'.repeat(unmanagedNameW)}  ${'-'.repeat(unmanagedSourceW)}`,
        'dim',
      ),
    )

    for (const skill of unmanagedRuntimeSkills) {
      lines.push(`${skill.padEnd(unmanagedNameW)}  .agents/skills/${skill}`)
    }
  }

  if (globalSkills.length > 0) {
    lines.push(
      '',
      stdoutColor(`Global ~/.agents/skills: ${globalSkills.join(', ')}`, 'dim'),
    )
  }

  lines.push(
    '',
    `${stdoutColor(`${skills.length} skills`, 'bold')} (${stdoutColor(`${enabled} enabled`, 'green')}, ${stdoutColor(`${disabled} disabled`, 'red')})`,
  )

  if (problems.length === 0) {
    lines.push(`Skills status: ${stdoutColor('synced', 'green')}`)
  } else {
    lines.push(`Skills status: ${stdoutColor('out of sync', 'yellow')}`)
    lines.push(`Reason: ${problems[0].message}`)
    if (problems.length > 1) {
      lines.push(`Also: ${problems.length - 1} more issue(s)`)
    }

    lines.push(stdoutColor('NEXT: agentplan skills generate', 'bold'))
  }

  return lines.join('\n')
}

function emitInstructionList(
  configPath: string,
  format: 'json' | 'text' | undefined,
): number {
  const result = list({ configPath })

  if (!result) {
    const lockFile = siblingGeneratedPath(configPath, 'lock.json')

    console.error(
      `No ${path.basename(lockFile)} found. Run 'agentplan generate' first.`,
    )

    return 1
  }

  if (outputFormat(format) === 'json') {
    console.log(JSON.stringify(result, null, 2))

    return 0
  }

  // The text view names a few representative skills, which needs the per-skill
  // inventory the lean summary intentionally omits. Fetched only here, in the
  // text path; a missing or unreadable skills lock degrades to counts alone.
  const skillsDetail = readSkillsDetail(configPath)

  console.log(formatInstructionListText(result, skillsDetail))

  return 0
}

/** Reads the per-skill inventory for the text overview, tolerating a missing or unreadable lock. */
function readSkillsDetail(configPath: string): ListSkillsResult | null {
  try {
    return listSkills({ configPath })
  } catch {
    return null
  }
}

function emitSkillsList(
  configPath: string,
  filter: 'disabled' | 'enabled' | undefined,
  format: 'json' | 'text' | undefined,
): number {
  const result = listSkills({ configPath, filter })

  if (!result) {
    const lockFile = siblingGeneratedPath(configPath, 'lock.json')

    console.error(
      `No ${path.basename(lockFile)} found. Run 'agentplan skills generate' first.`,
    )

    return 1
  }

  if (outputFormat(format) === 'json') {
    console.log(JSON.stringify(result, null, 2))

    return 0
  }

  console.log(formatSkillsListText(result))

  return 0
}

function buildGenerateReport(
  configPath: string,
  data: GenerateReportData,
): GenerateReport {
  const { result, applied, dryRunPlans } = data
  // Dry runs report the plan; real runs report what the executor did, so a
  // write declined at the last moment shows up as preserved, not created.
  const outcomesByPath = new Map(
    (applied?.mcpOutcomes ?? []).map((outcome) => [
      outcome.rootRelativePath,
      outcome,
    ]),
  )

  const mcpArtifacts = result.mcpPlan.targets.map((target) => ({
    targetId: target.targetId,
    artifactPath: target.rootRelativePath,
    state: projectMcpGenerateState(
      target,
      outcomesByPath.get(target.rootRelativePath),
    ),
    status: target.status,
    reason: target.reason,
    preference: target.preference,
    preferenceSource: target.preferenceSource,
    outputFamily: target.outputFamily,
  }))

  // On a real run, harness and skill rows come from the executor's outcomes,
  // already filtered to what actually changed. On a dry run there are no
  // outcomes, so both sections are derived from the planned operations.
  const harnessArtifacts = result.dryRun
    ? planRowsFromOperations(harnessSurfaceOperations(result))
    : outcomeRows(applied?.harnessOutcomes ?? [])

  const skillArtifacts = result.dryRun
    ? planRowsFromOperations(
        dryRunPlans?.skillOperations ?? emptyArtifactOperations(),
      )
    : outcomeRows(applied?.skillOutcomes ?? [])

  const customAgentArtifacts = result.dryRun
    ? planRowsFromOperations(
        dryRunPlans?.customAgentOperations ?? emptyArtifactOperations(),
      )
    : outcomeRows(applied?.customAgentOutcomes ?? [])

  const agents = applied?.agentsOutcome ?? null

  const mcpChanged = mcpArtifacts.some(
    (artifact) => !['unchanged', 'skipped-inactive'].includes(artifact.state),
  )

  const harnessChanged = harnessArtifacts.some(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  const skillsChanged = skillArtifacts.some(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  const customAgentsChanged = customAgentArtifacts.some(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  const noOp =
    agents !== 'updated' &&
    !mcpChanged &&
    !harnessChanged &&
    !skillsChanged &&
    !customAgentsChanged

  return {
    configPath: path.resolve(configPath),
    dryRun: result.dryRun,
    noOp,
    agents,
    mcpArtifacts,
    harnessArtifacts,
    skillArtifacts,
    customAgentArtifacts,
  }
}

/**
 * The harness surface's planned operations, used to render the dry-run harness
 * rows. Falls back to an empty record if no harness surface plan is present.
 */
function harnessSurfaceOperations(result: GenerateResult): ArtifactOperations {
  const harness = result.surfacePlans.find(
    (surface) => surface.surfaceId === 'harness',
  )

  return harness?.operations ?? emptyArtifactOperations()
}

/** An empty operations record, used when no skill plan reached the report. */
function emptyArtifactOperations(): ArtifactOperations {
  return {
    ensureDirs: [],
    writes: [],
    removals: [],
    linkWrites: [],
    linkRemovals: [],
  }
}

/** The report verb for one executed outcome. */
function surfaceStateFromOutcome(outcome: ArtifactOutcome): string {
  // Ownership could not be proven, so the file was left untouched. Worth
  // surfacing so the user knows Agentplan deferred to their copy.
  if (outcome.result === 'declined') return 'preserved'
  // The path already matched the plan, so nothing was written. The text report
  // hides these; JSON keeps them so machines see the full picture.
  if (outcome.result === 'unchanged') return 'unchanged'
  switch (outcome.operation) {
    case 'write':
      return 'written'
    case 'remove':
      return 'removed'
    case 'link':
      return 'linked'
    case 'unlink':
      return 'unlinked'
  }
}

/**
 * The surface states the text report hides: 'unchanged' rows describe paths
 * that already matched the plan, which is noise in the human view but kept in
 * JSON so machines get every row.
 */
const HIDDEN_TEXT_SURFACE_STATES = new Set(['unchanged'])

/**
 * Projects executor outcomes into report rows. 'missing' (a removal found
 * nothing to remove) is a genuine non-event and produces no row at all;
 * 'unchanged' rows are kept so the JSON report is complete and are filtered out
 * of the text report at render time.
 */
function outcomeRows(outcomes: ArtifactOutcome[]): GenerateSurfaceRow[] {
  const rows: GenerateSurfaceRow[] = []

  for (const outcome of outcomes) {
    if (outcome.result === 'missing') continue
    rows.push({
      state: surfaceStateFromOutcome(outcome),
      artifactPath: outcome.rootRelativePath,
    })
  }

  return rows
}

/**
 * Derives planned pseudo-rows from artifact operations for the dry-run report,
 * using the same vocabulary as executed outcomes. There are no ownership
 * decisions at plan time, so every planned operation becomes a row.
 */
function planRowsFromOperations(
  operations: ArtifactOperations,
): GenerateSurfaceRow[] {
  const rows: GenerateSurfaceRow[] = []

  for (const removal of operations.removals) {
    rows.push({ state: 'removed', artifactPath: removal.rootRelativePath })
  }

  for (const removal of operations.linkRemovals) {
    rows.push({ state: 'unlinked', artifactPath: removal.rootRelativePath })
  }

  for (const write of operations.writes) {
    rows.push({ state: 'written', artifactPath: write.rootRelativePath })
  }

  for (const write of operations.linkWrites) {
    rows.push({ state: 'linked', artifactPath: write.rootRelativePath })
  }

  return rows
}

function formatGenerateReportText(report: GenerateReport): string {
  const lines = [
    report.dryRun
      ? 'Dry run complete. No files were written.'
      : 'Generate complete.',
    `Config: ${report.configPath}`,
  ]

  // Nothing touched any surface: a single line, no section headers.
  if (report.noOp) {
    lines.push('', 'No changes.')

    return lines.join('\n')
  }

  if (report.agents === 'updated') {
    lines.push('', 'AGENTS.md updated')
  }

  appendSurfaceSection(lines, 'Harness surfaces:', report.harnessArtifacts)
  appendSurfaceSection(lines, 'Skills runtime:', report.skillArtifacts)
  appendSurfaceSection(lines, 'Custom agents:', report.customAgentArtifacts)
  appendMcpSection(lines, report.mcpArtifacts)

  return lines.join('\n')
}

/**
 * Color for a generate-report verb. Constructive verbs (written, updated,
 * linked, adopted) are green; destructive verbs (removed, unlinked) are
 * yellow; preserved is cyan because it signals a user-edit that the reader
 * may want to act on; unchanged is dim because it is the absence of news.
 */
function verbColor(state: string): StyleTextStyle {
  if (PRESERVED_VERBS.has(state)) return 'cyan'
  if (DESTRUCTIVE_VERBS.has(state)) return 'yellow'
  if (UNCHANGED_VERBS.has(state)) return 'dim'
  return 'green'
}

const PRESERVED_VERBS = new Set(['preserved', 'preserved-user-owned'])
const DESTRUCTIVE_VERBS = new Set(['removed', 'unlinked'])
const UNCHANGED_VERBS = new Set(['unchanged'])

/**
 * Appends the MCP section, keeping its target-id column and dropping the
 * skipped-inactive rows that describe targets Agentplan never materializes.
 */
function appendMcpSection(
  lines: string[],
  artifacts: GenerateMcpArtifactReport[],
): void {
  const activeArtifacts = artifacts.filter(
    (artifact) => artifact.state !== 'skipped-inactive',
  )

  if (activeArtifacts.length === 0) return

  const targetW = Math.max(
    6,
    ...activeArtifacts.map((artifact) => artifact.targetId.length),
  )

  const stateW = Math.max(
    5,
    ...activeArtifacts.map((artifact) => artifact.state.length),
  )

  lines.push('', 'MCP artifacts:')
  for (const artifact of activeArtifacts) {
    lines.push(
      `  ${stdoutColor(artifact.state.padEnd(stateW), verbColor(artifact.state))}  ${artifact.targetId.padEnd(targetW)}  ${artifact.artifactPath}`,
    )
  }
}

/**
 * Appends a non-MCP surface section, padding the state column to the widest
 * state within that section. Rows whose state the text view hides (unchanged
 * paths) are dropped first; the section is suppressed when nothing visible
 * remains.
 */
function appendSurfaceSection(
  lines: string[],
  header: string,
  rows: GenerateSurfaceRow[],
): void {
  const visibleRows = rows.filter(
    (row) => !HIDDEN_TEXT_SURFACE_STATES.has(row.state),
  )

  if (visibleRows.length === 0) return

  const stateW = Math.max(...visibleRows.map((row) => row.state.length))

  lines.push('', header)
  for (const row of visibleRows) {
    lines.push(
      `  ${stdoutColor(row.state.padEnd(stateW), verbColor(row.state))}  ${row.artifactPath}`,
    )
  }
}

function emitGenerateReport(
  configPath: string,
  data: GenerateReportData,
  format: 'json' | 'text' | undefined,
): void {
  const report = buildGenerateReport(configPath, data)

  if (format === 'json') {
    console.log(JSON.stringify(report, null, 2))

    return
  }

  console.log(formatGenerateReportText(report))
}

/** The report label for one cleaned artifact, in the clean command's vocabulary. */
function cleanArtifactLabel(report: CleanArtifactReport): {
  state: string
  color: StyleTextStyle
} {
  if (report.state === 'removed') return { state: 'removed', color: 'yellow' }
  if (report.state === 'preserved') {
    return { state: 'preserved (user-edited)', color: 'cyan' }
  }

  return { state: 'missing', color: 'dim' }
}

function formatCleanReportText(result: CleanResult): string {
  if (result.status === 'nothing-to-clean') {
    return 'Nothing to clean (no lock found). Run agentplan generate first.'
  }

  if (result.status === 'lock-unreadable') {
    return stdoutColor(
      'Lock is unreadable (corrupt or malformed). Nothing was removed. ' +
        'Fix or delete agentplan.lock.json, then run agentplan generate.',
      'red',
    )
  }

  const lines = [
    result.dryRun
      ? 'Dry run complete. No files were removed.'
      : 'Clean complete.',
  ]

  const artifactRows = result.artifacts
    // 'missing' rows are non-events (nothing was there); keep them out of the
    // human view, matching how the generate report hides no-op rows.
    .filter((report) => report.state !== 'missing')
    .map((report) => ({ label: cleanArtifactLabel(report), path: report.path }))

  if (artifactRows.length > 0) {
    const stateW = Math.max(
      ...artifactRows.map((row) => row.label.state.length),
    )

    lines.push('', 'Artifacts:')
    for (const row of artifactRows) {
      lines.push(
        `  ${stdoutColor(row.label.state.padEnd(stateW), row.label.color)}  ${row.path}`,
      )
    }
  }

  if (result.agents.state === 'removed') {
    lines.push(
      '',
      `${stdoutColor('removed', 'yellow')} AGENTS.md (matched generated)`,
    )
  } else if (result.agents.state === 'preserved') {
    const why =
      result.agents.reason === 'drifted'
        ? 'you edited it'
        : 'cannot verify it is generated'

    lines.push('', `${stdoutColor('preserved', 'cyan')} AGENTS.md (${why})`)
  }

  if (result.gitignore.state === 'stripped') {
    const verb = result.dryRun ? 'would strip' : 'stripped'

    lines.push('', `${stdoutColor(verb, 'yellow')} managed .gitignore block`)
  } else if (result.gitignore.state === 'malformed') {
    lines.push(
      '',
      stdoutColor(
        'left .gitignore untouched: its agentplan block is malformed ' +
          '(stray or duplicate marker). Repair it manually so exactly one ' +
          '# BEGIN..# END pair remains.',
        'yellow',
      ),
    )
  }

  lines.push('')
  if (result.meta.state === 'deleted') {
    lines.push(
      result.dryRun
        ? stdoutColor('would delete lock + schema', 'yellow')
        : stdoutColor('deleted lock + schema', 'yellow'),
    )
  } else {
    const { preservedCount, unaccountedCount } = result.meta
    const reasons = [`${preservedCount} path(s) preserved`]

    if (unaccountedCount > 0) {
      reasons.push(`${unaccountedCount} unreadable lock entr(ies)`)
    }

    lines.push(stdoutColor(`lock retained (${reasons.join(', ')})`, 'cyan'))
  }

  return lines.join('\n')
}

/**
 * Emits the clean report and returns the exit code. A clean that removed
 * everything (or had nothing to clean) is 0; a run that had to preserve a
 * user-edited file exits 1 so scripts and callers notice the survivors, the
 * same way doctor signals issues with a nonzero code. An unreadable lock also
 * exits 1: it removed nothing and the caller must intervene.
 */
function emitCleanReport(
  configPath: string,
  result: CleanResult,
  format: 'json' | 'text' | undefined,
): number {
  if (format === 'json') {
    console.log(
      JSON.stringify(
        { configPath: path.resolve(configPath), ...result },
        null,
        2,
      ),
    )
  } else {
    console.log(formatCleanReportText(result))
  }

  if (result.status === 'lock-unreadable') {
    return 1
  }

  if (result.status === 'cleaned' && result.meta.state === 'retained') {
    return 1
  }

  return 0
}

/** Walks upward from startDir to find the nearest agentplan config, stopping at home or filesystem root. */
function findWorkspaceConfig(
  startDir = process.cwd(),
  fileNames = defaultConfigFileNames,
): string | null {
  let currentDir = path.resolve(startDir)
  const homeDir = path.resolve(os.homedir())

  while (true) {
    for (const configFileName of fileNames) {
      const configPath = path.join(currentDir, configFileName)

      if (fs.existsSync(configPath)) {
        return configPath
      }
    }

    if (currentDir === homeDir || currentDir === path.dirname(currentDir)) {
      return null
    }

    currentDir = path.dirname(currentDir)
  }
}

function defaultConfigPath(): string {
  // Portable discovery: an explicit --config wins upstream; otherwise walk up
  // from cwd to the nearest agentplan config; otherwise fall back to a config
  // in the current directory. No assumption about install depth or workspace
  // layout, so the tool resolves correctly outside its original nesting.
  return (
    findWorkspaceConfig() ||
    path.resolve(process.cwd(), defaultConfigFileNames[0])
  )
}

function printHelp(): void {
  const isTty = process.stdout.isTTY && !process.env.NO_COLOR
  const badge = isTty ? '✦ ' : ''

  console.log(`${badge}Usage: agentplan <command> [options]

Commands:
  generate              Resolve sources, write AGENTS.md, lock, schema, harness bridges, and managed MCP artifacts
  clean                 Remove everything generate produced (lock-driven), preserving any files you have edited
  doctor                Verify generated outputs and MCP artifacts match current config and sources
  list                  List resolved sources, harness status, and MCP artifact state
  skills <subcommand>   Manage workspace skill packages
  ui                    Open the browser dashboard (loopback-only, token-gated)
  update                Update the installed agentplan CLI from its GitHub release
  uninstall             Remove the self-hosted agentplan install (keeps your workspaces)
  help                  Show this help

Skills subcommands:
  skills generate       Regenerate skill schema, lock, and runtime surfaces
  skills doctor         Verify skill config, lock, and runtime surfaces
  skills list           List resolved skills and sync status
  skills sources        Print resolved skill sources after extends merge
  skills enable <key>   Set a skill preference to enabled
  skills disable <key>  Set a skill preference to disabled

Options:
  --config <path>       Path to agentplan.jsonc
  --dry-run             With generate or clean, report the plan without writing or deleting any files
  --json                With generate or list, print JSON including MCP artifact state
  --text                With generate or list, force text output including MCP artifact state
  --enabled             With skills list, show only enabled skills
  --disabled            With skills list, show only disabled skills
  --no-open             With ui, start the server without opening a browser
  --target <version>    With update, the release version to install (default: latest)
  --force               With update, reinstall the same version or downgrade
  --version             Print the agentplan version
  --help                Show this help`)
}

/** Parses CLI argv into structured options. Returns null for unrecognized commands. */
function parseCliArgs(argv: string[]): CliOptions | null {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'bin-dir': { type: 'string' },
      config: { type: 'string' },
      disabled: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      enabled: { type: 'boolean' },
      force: { type: 'boolean' },
      from: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      'install-root': { type: 'string' },
      json: { type: 'boolean' },
      manifest: { type: 'string' },
      'no-open': { type: 'boolean' },
      target: { type: 'string' },
      text: { type: 'boolean' },
      version: { type: 'boolean' },
    },
  })

  if (values.version) {
    return {
      command: 'version',
      configPath: values.config || defaultConfigPath(),
    }
  }

  if (values.help) {
    return { command: 'help', configPath: values.config || defaultConfigPath() }
  }

  const command = positionals[0] as Command | undefined

  if (
    !command ||
    ![
      'clean',
      'doctor',
      'generate',
      'install-self',
      'list',
      'skills',
      'help',
      'ui',
      'uninstall',
      'update',
    ].includes(command)
  ) {
    return null
  }

  if (values.json && values.text) {
    throw new Error('Use only one of --json or --text')
  }

  if (values.enabled && values.disabled) {
    throw new Error('Use only one of --enabled or --disabled')
  }

  const result: CliOptions = {
    command,
    configPath: path.resolve(values.config || defaultConfigPath()),
    dryRun: values['dry-run'],
    format: values.json ? 'json' : values.text ? 'text' : undefined,
    open: !values['no-open'],
  }

  if (
    command === 'install-self' ||
    command === 'update' ||
    command === 'uninstall'
  ) {
    result.install = {
      from: values.from,
      manifest: values.manifest,
      installRoot: values['install-root'],
      binDir: values['bin-dir'],
      target: values.target,
      force: values.force,
      json: values.json,
    }
    // install-self is the install.sh handoff and cannot proceed without the
    // extracted package directory; fail fast with a clear message.
    if (command === 'install-self' && !values.from) {
      throw new Error('install-self requires --from <extracted-package-dir>')
    }
  }

  if (command === 'skills') {
    const subcommand = positionals[1] as SkillsSubcommand | undefined

    if (
      !subcommand ||
      ![
        'doctor',
        'generate',
        'list',
        'sources',
        'enable',
        'disable',
        'help',
      ].includes(subcommand)
    ) {
      return null
    }

    result.skillsSubcommand = subcommand
    result.filter = values.enabled
      ? 'enabled'
      : values.disabled
        ? 'disabled'
        : undefined
    result.skillsKey = positionals[2]
  }

  return result
}

// Config reading helpers

function readAgentplanConfig(configPath: string): UserConfig | null {
  if (!fs.existsSync(configPath)) return null
  return parseJsonc<UserConfig>(fs.readFileSync(configPath, 'utf8'))
}

/** Preloads config, schema, and lock artifacts for doctor commands. Missing files resolve to null; parse failures resolve to undefined so the verifier reads and reports them. */
function readDoctorInputs(configPath: string): {
  preloadedConfig: Record<string, unknown> | null | undefined
  preloadedSchema: Record<string, unknown> | null | undefined
  preloadedLock: Record<string, unknown> | null | undefined
} {
  const schemaPath = siblingGeneratedPath(configPath, 'schema.json')
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')

  return {
    preloadedConfig: tryReadJsonc(configPath),
    preloadedSchema: tryReadJson(schemaPath),
    preloadedLock: tryReadJson(lockPath),
  }
}

/** Returns parsed content, null if the file is missing, or undefined if parsing fails. */
function tryReadJsonc(
  filePath: string,
): Record<string, unknown> | null | undefined {
  if (!fs.existsSync(filePath)) return null
  try {
    return parseJsonc<Record<string, unknown>>(
      fs.readFileSync(filePath, 'utf8'),
    )
  } catch (error) {
    emitDiagnostics([
      diagWarning(
        'cli-config-read-failed',
        `Failed to parse ${path.basename(filePath)}`,
        {
          detail: error instanceof Error ? error.message : String(error),
          source: filePath,
        },
      ),
    ])

    return undefined
  }
}

/** Returns parsed content, null if the file is missing, or undefined if parsing fails. */
function tryReadJson(
  filePath: string,
): Record<string, unknown> | null | undefined {
  if (!fs.existsSync(filePath)) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    emitDiagnostics([
      diagWarning(
        'cli-config-read-failed',
        `Failed to parse ${path.basename(filePath)}`,
        {
          detail: error instanceof Error ? error.message : String(error),
          source: filePath,
        },
      ),
    ])

    return undefined
  }
}

/**
 * Builds typed skill generator options from the agentplan config. A thin
 * wrapper over the engine's shared surface-input assembler so the skills
 * subcommand (generate, sources) reads config exactly as the full generate
 * does. Returns null when there is no config to read.
 */
function buildSkillGeneratorOptions(
  configPath: string,
  overrides?: { dryRun?: boolean },
): SkillGeneratorOptions | null {
  return buildSurfaceInputs(configPath, overrides)?.skillOptions ?? null
}

/**
 * Runs the custom-agents doctor for a config path. It needs host detection and
 * the disabled-target set, which a dry-run generate produces; a config that
 * cannot generate (parse error) yields no custom-agents diagnostics, leaving the
 * instruction doctor to report the underlying failure. Reads custom-agent
 * sources through the same shared assembler the generate path uses.
 */
function doctorCustomAgentsForConfig(configPath: string): {
  diagnostics: Diagnostic[]
} {
  const inputs = buildSurfaceInputs(configPath)

  if (!inputs) return { diagnostics: [] }
  let result: GenerateResult

  try {
    result = generate({ configPath, dryRun: true })
  } catch {
    return { diagnostics: [] }
  }

  return doctorCustomAgents({
    rootDir: inputs.rootDir,
    sources: inputs.customAgentsSources,
    extends: inputs.extends,
    enabledTargets: result.enabledTargets,
    previousArtifacts: inputs.previousArtifacts,
    rawCustomAgentsSource: inputs.customAgentsSources,
  })
}

// Skills subcommand handler

/** Dispatches skills subcommands: generate, doctor, list, sources, enable, and disable. */
function runSkillsCommand(parsed: CliOptions): number {
  const { configPath } = parsed

  if (parsed.skillsSubcommand === 'help') {
    printHelp()

    return 0
  }

  if (parsed.skillsSubcommand === 'generate') {
    try {
      const skillOptions = buildSkillGeneratorOptions(configPath, {
        dryRun: parsed.dryRun,
      })

      if (!skillOptions) {
        console.error(`Config not found: ${configPath}`)

        return 1
      }

      const result = generateSkills(skillOptions)

      emitDiagnostics(result.diagnostics)

      if (!result.dryRun) {
        applySkillOutputs(configPath, result)
      }

      if (result.dryRun) {
        console.log('Dry run complete. No files were written.')
      }

      return 0
    } catch (error) {
      if (error instanceof SkillUserFacingError) {
        console.error(formatUserFacingError(error.message))

        return 1
      }

      throw error
    }
  }

  if (parsed.skillsSubcommand === 'doctor') {
    return emitVerificationResult(
      doctorSkills({
        configPath,
        ...readDoctorInputs(configPath),
      }),
    )
  }

  if (parsed.skillsSubcommand === 'sources') {
    const skillOptions = buildSkillGeneratorOptions(configPath)

    if (!skillOptions) {
      console.error(`Config not found: ${configPath}`)

      return 1
    }

    const sources = resolvedSourcesFromConfig(skillOptions)

    if (parsed.format === 'json' || (!parsed.format && !process.stdout.isTTY)) {
      console.log(JSON.stringify({ sources }, null, 2))

      return 0
    }

    for (const source of sources) {
      console.log(source)
    }

    return 0
  }

  if (
    parsed.skillsSubcommand === 'enable' ||
    parsed.skillsSubcommand === 'disable'
  ) {
    if (!parsed.skillsKey) {
      console.error(
        `Usage: agentplan skills ${parsed.skillsSubcommand} <preference-key>`,
      )

      return 1
    }

    const resolvedPath = path.resolve(configPath)

    if (!fs.existsSync(resolvedPath)) {
      console.error("No workspace skill config found. Run 'make setup' first.")

      return 1
    }

    const state = parsed.skillsSubcommand === 'enable' ? 'enabled' : 'disabled'

    const result = applyConfigEdit({
      configPath: resolvedPath,
      op: { kind: 'skill.set', key: parsed.skillsKey, state },
    })

    if (!result.ok) {
      console.error(result.error)

      return 1
    }

    console.log(`${parsed.skillsKey}: ${state}`)
    // This path never dry-runs, so the result always carries the pipeline's
    // pre-edit conflict warnings and the runtime-stale signal.
    if (!result.dryRun) {
      for (const warning of result.warnings) {
        console.warn(warning)
      }

      if (result.runtimeStale) {
        console.warn(`Warning: runtime not regenerated: ${result.runtimeError}`)
      }
    }

    return 0
  }

  // Default: list
  return emitSkillsList(configPath, parsed.filter, parsed.format)
}

// Main

/** CLI entrypoint. Coordinates instruction and skill generation, verification, listing, and the install lifecycle. */
async function main(argv = process.argv.slice(2)): Promise<number> {
  const parsed = parseCliArgs(argv)

  if (!parsed) {
    printHelp()

    return 1
  }

  if (parsed.command === 'help') {
    printHelp()

    return 0
  }

  if (parsed.command === 'version') {
    console.log(readPackageVersion())

    return 0
  }

  if (parsed.command === 'install-self') {
    // install.sh hands off here after download/verify/extract. parseCliArgs
    // already enforced --from, so the value is present.
    return runInstallSelf({
      from: parsed.install?.from as string,
      manifest: parsed.install?.manifest,
      binDir: parsed.install?.binDir,
      installRoot: parsed.install?.installRoot,
      force: parsed.install?.force,
      json: parsed.install?.json,
    })
  }

  if (parsed.command === 'update') {
    return runUpdate({
      target: parsed.install?.target ?? null,
      json: parsed.install?.json ?? false,
      force: parsed.install?.force ?? false,
    })
  }

  if (parsed.command === 'uninstall') {
    return runUninstall({
      json: parsed.install?.json,
      installRoot: parsed.install?.installRoot,
    })
  }

  if (parsed.command === 'skills') {
    return runSkillsCommand(parsed)
  }

  if (parsed.command === 'ui') {
    startUi({ configPath: parsed.configPath, open: parsed.open })

    return 0
  }

  if (parsed.command === 'generate') {
    // The engine assembles every surface, enforces the custom-agent abort, and
    // applies (or, on a dry run, plans) the writes. The CLI only emits the
    // diagnostics it returns, sets the exit code, and formats the report.
    const generated = generateWorkspace({
      configPath: parsed.configPath,
      dryRun: parsed.dryRun,
    })

    if (!generated.ok) {
      // A custom-agent error carries its cause as a structured diagnostic, so
      // it is emitted through the diagnostic channel (no error block). A
      // generate or skill UserFacingError carries no diagnostics, so it prints
      // as a one-line error block instead. Either way the run exits nonzero
      // with nothing written.
      if (generated.diagnostics.length > 0) {
        emitDiagnostics(generated.diagnostics)
      } else {
        console.error(formatUserFacingError(generated.error))
      }

      return 1
    }

    // One channel, one renderer. The instruction, skill, and custom-agent
    // phases merged their warnings, notices, and validation signals into one
    // diagnostics list on the report; emitDiagnostics drives label, color,
    // detail, fix, and code from the structured items.
    emitDiagnostics(generated.report.diagnostics)

    emitGenerateReport(parsed.configPath, generated.report, parsed.format)

    return 0
  }

  if (parsed.command === 'clean') {
    // The engine reuses the materialize executor to remove every lock-owned
    // artifact (preserving drifted ones), then deletes the lock and schema only
    // when nothing was preserved. The CLI formats the report and sets the exit
    // code: a clean clean is 0; a run that had to preserve a user-edited file
    // exits 1 so callers and scripts notice survivors, mirroring how doctor
    // signals issues.
    const result = cleanWorkspace({
      configPath: parsed.configPath,
      dryRun: parsed.dryRun,
    })

    return emitCleanReport(parsed.configPath, result, parsed.format)
  }

  if (parsed.command === 'doctor') {
    const instructionResult = emitVerificationResult(
      doctor({ configPath: parsed.configPath }),
    )

    const skillResult = emitVerificationResult(
      doctorSkills({
        configPath: parsed.configPath,
        ...readDoctorInputs(parsed.configPath),
      }),
    )

    const customAgentsResult = emitVerificationResult(
      doctorCustomAgentsForConfig(parsed.configPath),
    )

    if (instructionResult !== 0) {
      return instructionResult
    }

    if (skillResult !== 0) {
      return skillResult
    }

    return customAgentsResult
  }

  return emitInstructionList(parsed.configPath, parsed.format)
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}
