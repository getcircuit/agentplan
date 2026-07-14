/**
 * Generates the README "Supported harnesses" table FROM the `AGENTS` registry so
 * it can never silently go stale as harness surfaces change. Every cell derives
 * from an agent's declared surfaces:
 *   - Instruction file: the instruction surface's path, shown as `native
 *     `AGENTS.md`` when it is the canonical root file, else the bridge path.
 *   - Skills: the skills bridge surface path, or `—`.
 *   - MCP artifact: the mcp surface's `artifactPath`, or the Pi extension note
 *     for the one harness with no core MCP surface.
 *   - Settings: the settings surface's `artifactPath` (design-06), or `—`.
 *
 * Two modes:
 *   - `--write` splices the rendered table into README.md between the generated
 *     markers (`yarn gen:support-table`).
 *   - `--check` exits nonzero when README's marked block differs from the render,
 *     so drift fails the gate. The colocated test enforces the same equality
 *     inside `yarn check`; this mode is the manual/CI-command equivalent.
 *
 * Node-runnable dev script (mirrors scripts/release/*): it is not the shipped
 * cli, so it may use node built-ins, but stays erasable so `node` runs it raw.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  AGENTS,
  agentMcpSurfaces,
  CANONICAL_AGENTS_FILENAME,
  skillsSurface,
} from '../src/agents/index.ts'
import type { Agent, SettingsSurface } from '../src/agents/index.ts'

/** Placeholder cell for a surface an agent does not declare. */
const EMPTY_CELL = '—'

/**
 * The MCP cell for the one harness (Pi) that declares no core MCP surface: MCP
 * reaches Pi only through the `pi-subagents` extension, so it materializes no
 * artifact. Kept as a single literal replicating the current README wording.
 */
const PI_MCP_NOTE = `${EMPTY_CELL} (via the \`pi-subagents\` extension)`

const BEGIN_MARKER =
  '<!-- BEGIN GENERATED support-table (yarn gen:support-table) -->'
const END_MARKER = '<!-- END GENERATED support-table -->'

const README_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'README.md',
)

/** Wraps a value in a markdown code span. */
function code(value: string): string {
  return `\`${value}\``
}

/** The single settings surface an agent declares, or null. */
function agentSettingsSurface(agent: Agent): SettingsSurface | null {
  return (
    agent.surfaces.find(
      (surface): surface is SettingsSurface => surface.kind === 'settings',
    ) ?? null
  )
}

/**
 * The instruction-file cell. An agent with no instruction surface (opencode)
 * reads the canonical root file natively with no bridge, so it renders the same
 * `native `AGENTS.md`` as an agent whose instruction surface IS the canonical
 * file; only a non-canonical bridge path (`CLAUDE.md`, `GEMINI.md`,
 * `.junie/guidelines.md`) shows the bridge.
 */
function instructionCell(agent: Agent): string {
  const surface = agent.surfaces.find(
    (candidate) => candidate.kind === 'instruction',
  )
  if (surface !== undefined && surface.kind === 'instruction') {
    if (surface.path !== CANONICAL_AGENTS_FILENAME) return code(surface.path)
  }
  return `native ${code(CANONICAL_AGENTS_FILENAME)}`
}

/** The five cells for one agent row, in column order. */
function agentRow(agent: Agent): string[] {
  const skills = skillsSurface(agent)
  const mcp = agentMcpSurfaces(agent)[0]
  const settings = agentSettingsSurface(agent)

  return [
    code(agent.id),
    instructionCell(agent),
    skills === null ? EMPTY_CELL : code(skills.path),
    mcp === undefined ? PI_MCP_NOTE : code(mcp.artifactPath),
    settings === null ? EMPTY_CELL : code(settings.artifactPath),
  ]
}

const HEADER = [
  '`AgentId`',
  'Instruction file',
  'Skills',
  'MCP artifact',
  'Settings',
]

/**
 * Renders a GFM table with columns padded to each column's widest cell — the same
 * canonical alignment oxfmt produces, so a rendered table survives `yarn format`
 * unchanged. Every cell here is ASCII or the em dash (display width 1, matching
 * its UTF-16 length), so `String.length` is a faithful width.
 */
function renderTable(header: string[], rows: string[][]): string {
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...rows.map((row) => row[column]!.length)),
  )
  const line = (cells: string[]): string =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column]!)).join(' | ')} |`
  const separator = `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`

  return [line(header), separator, ...rows.map(line)].join('\n')
}

/**
 * The README "Supported harnesses" table, derived entirely from the `AGENTS`
 * registry. Pure: no filesystem or process access, so the gate test can compare
 * it against README's marked block.
 */
export function renderSupportTable(): string {
  return renderTable(HEADER, AGENTS.map(agentRow))
}

/**
 * The table text between the generated markers in a README document, or null when
 * the markers are absent. Trimmed of the blank lines oxfmt inserts between the
 * HTML-comment markers and the table block, so the comparison targets the table
 * itself (internal drift in any cell still shows). Shared by `--write`,
 * `--check`, and the gate test.
 */
function markedBlock(readme: string): string | null {
  const begin = readme.indexOf(BEGIN_MARKER)
  const end = readme.indexOf(END_MARKER)
  if (begin === -1 || end === -1 || end < begin) return null
  return readme.slice(begin + BEGIN_MARKER.length, end).trim()
}

function writeTable(): void {
  const readme = readFileSync(README_PATH, 'utf8')
  const table = renderSupportTable()
  // Blank lines around the table match oxfmt's canonical block separation, so a
  // freshly written README survives `yarn format` unchanged.
  const block = `${BEGIN_MARKER}\n\n${table}\n\n${END_MARKER}`
  const begin = readme.indexOf(BEGIN_MARKER)
  const end = readme.indexOf(END_MARKER)
  if (begin === -1 || end === -1 || end < begin) {
    throw new Error(
      `README.md is missing the support-table markers (${BEGIN_MARKER} … ${END_MARKER}); add them around the table first.`,
    )
  }
  const updated =
    readme.slice(0, begin) + block + readme.slice(end + END_MARKER.length)
  writeFileSync(README_PATH, updated)
  process.stdout.write('Wrote support-table into README.md\n')
}

function checkTable(): void {
  const readme = readFileSync(README_PATH, 'utf8')
  const block = markedBlock(readme)
  const table = renderSupportTable()
  if (block !== table) {
    process.stderr.write(
      'README support-table is out of date; run `yarn gen:support-table`.\n',
    )
    process.exit(1)
  }
  process.stdout.write('README support-table is up to date.\n')
}

function main(): void {
  const mode = process.argv[2]
  if (mode === '--write') return writeTable()
  if (mode === '--check') return checkTable()
  throw new Error('usage: node scripts/gen-support-table.ts --write|--check')
}

// Run only as a script, never on import (the gate test imports renderSupportTable).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main()
}

export { markedBlock }
