/**
 * Generates the "Supported harnesses" and user-level instruction file tables in
 * docs/usage.md and the custom-agent support table in docs/custom-agents.md
 * FROM the `HARNESSES` registry so
 * it can never silently go stale as harness surfaces change. Every cell derives
 * from a harness's declared surfaces:
 *   - Bridge: `yes` when agentplan writes an instruction or skills bridge for
 *     the harness, `home only` when its only bridges are skills links a home
 *     config writes, `no` when it reads `AGENTS.md` and `.agents/skills/` directly.
 *   - Instruction file: the instruction surface's path, shown as `native
 *     `AGENTS.md`` when it is the canonical root file, else the bridge path.
 *   - Skills: the skills bridge surface path, or `—`.
 *   - MCP artifact: the mcp surface's `artifactPath`, or `—`.
 *   - Secret reference: the environment reference the MCP file expands.
 *   - Settings: the settings surface's `artifactPath`, or `—`.
 *
 * Two modes:
 *   - `--write` splices each rendered table into its guide between the generated
 *     markers (`yarn gen:support-table`).
 *   - `--check` exits nonzero when a marked block differs from the render,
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
  HARNESSES,
  harnessMcpSurfaces,
  instructionSurfaces,
  harnessNeedsBridge,
  customAgentsSurfaces,
  skillsSurfaces,
} from '../src/agents/index.ts'
import { CANONICAL_AGENTS_FILENAME } from '../src/agents/contract.ts'
import type { Harness, CustomAgentsSurface } from '../src/agents/contract.ts'
import type { CustomAgentTraitBinding } from '../src/custom-agents/trait-bindings.ts'
import { TRAITS } from '../src/custom-agents/renderers/traits.ts'
import type { Trait } from '../src/custom-agents/renderers/traits.ts'

type CustomAgentLiteralField = Extract<
  CustomAgentTraitBinding,
  { kind: 'activeFields' }
>['fields'][number]

/** Placeholder cell for a surface a harness does not declare. */
const EMPTY_CELL = '—'

const BEGIN_MARKER =
  '<!-- BEGIN GENERATED support-table (yarn gen:support-table) -->'
const END_MARKER = '<!-- END GENERATED support-table -->'
const HOME_BEGIN_MARKER =
  '<!-- BEGIN GENERATED home-instructions-table (yarn gen:support-table) -->'
const HOME_END_MARKER = '<!-- END GENERATED home-instructions-table -->'
const CUSTOM_AGENTS_BEGIN_MARKER =
  '<!-- BEGIN GENERATED custom-agent-support-table (yarn gen:support-table) -->'
const CUSTOM_AGENTS_END_MARKER =
  '<!-- END GENERATED custom-agent-support-table -->'

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const USAGE_PATH = path.join(REPO_ROOT, 'docs', 'usage.md')
const CUSTOM_AGENTS_PATH = path.join(REPO_ROOT, 'docs', 'custom-agents.md')

/** Wraps a value in a markdown code span. */
function code(value: string): string {
  return `\`${value}\``
}

/** Joins every projected value for one table cell without dropping later rows. */
function valuesCell(values: string[]): string {
  return values.length === 0 ? EMPTY_CELL : values.join('<br>')
}

/**
 * The instruction-file cell. A harness with no instruction surface reads the
 * canonical root file natively with no bridge, so it renders the same
 * `native `AGENTS.md`` as a harness whose instruction surface IS the canonical
 * file; only a non-canonical bridge path (`CLAUDE.md`, `GEMINI.md`,
 * `.junie/guidelines.md`) shows the bridge.
 */
function instructionCell(harness: Harness): string {
  const surfaces = harness.surfaces.filter(
    (surface) => surface.kind === 'instruction',
  )

  if (surfaces.length === 0) return `native ${code(CANONICAL_AGENTS_FILENAME)}`

  return valuesCell(
    surfaces.map((surface) =>
      surface.path === CANONICAL_AGENTS_FILENAME
        ? `native ${code(CANONICAL_AGENTS_FILENAME)}`
        : code(surface.path),
    ),
  )
}

/** Marks paths that only a home config writes. */
function surfacePath(relativePath: string, homeOnly: boolean): string {
  return code(homeOnly ? `~/${relativePath}` : relativePath)
}

/** Whether agentplan writes bridges for a harness, and if only a home config does. */
function bridgeCell(harness: Harness): string {
  if (!harnessNeedsBridge(harness)) return 'no'

  const hasProjectInstructionBridge = instructionSurfaces(harness).some(
    (surface) => surface.path !== CANONICAL_AGENTS_FILENAME,
  )
  const hasProjectSkillsBridge = skillsSurfaces(harness).some(
    (surface) => !surface.homeOnly,
  )

  return hasProjectInstructionBridge || hasProjectSkillsBridge
    ? 'yes'
    : 'home only'
}

/** The cells for one harness row, in column order. */
function harnessRow(harness: Harness): string[] {
  const settings = harness.surfaces.filter(
    (surface) => surface.kind === 'settings',
  )

  return [
    code(harness.id),
    bridgeCell(harness),
    instructionCell(harness),
    valuesCell(
      skillsSurfaces(harness).map((surface) =>
        surfacePath(surface.path, surface.homeOnly),
      ),
    ),
    valuesCell(
      harnessMcpSurfaces(harness).map((surface) =>
        surfacePath(surface.artifactPath, surface.homeOnly),
      ),
    ),
    secretReferenceCell(harness),
    valuesCell(settings.map((surface) => code(surface.artifactPath))),
  ]
}

/**
 * The environment reference each MCP file expands, such as `${TOKEN}`. `none`
 * marks an MCP file with no inline reference syntax, where any value is a
 * literal; a harness without MCP gets the empty cell.
 */
function secretReferenceCell(harness: Harness): string {
  const surfaces = harnessMcpSurfaces(harness)

  if (surfaces.length === 0) return EMPTY_CELL

  return valuesCell(
    surfaces.map((surface) =>
      surface.secretReference ? code(surface.secretReference.example) : 'none',
    ),
  )
}

const HEADER = [
  'Harness',
  'Bridge',
  'Instruction file',
  'Skills',
  'MCP artifact',
  'Secret reference',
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
    Math.max(cell.length, ...rows.map((row) => row[column]?.length ?? 0)),
  )
  const line = (cells: string[]): string =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(' | ')} |`
  const separator = `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`

  return [line(header), separator, ...rows.map(line)].join('\n')
}

/**
 * The "Supported harnesses" table, derived entirely from the `HARNESSES`
 * registry. Pure: no filesystem or process access, so the gate test can compare
 * it against the marked block in docs/usage.md.
 */
export function renderSupportTable(
  harnesses: readonly Harness[] = HARNESSES,
): string {
  return renderTable(HEADER, harnesses.map(harnessRow))
}

/**
 * The table of each agent's user-level instruction file, the `homePath` a
 * config in the home folder writes, such as `~/.codex/AGENTS.md`. An agent
 * without one shows `none`.
 */
export function renderHomeInstructionsTable(
  harnesses: readonly Harness[] = HARNESSES,
): string {
  return renderTable(
    ['Agent', 'User-level instruction file'],
    harnesses.map((harness) => {
      const homePaths = instructionSurfaces(harness).flatMap((surface) =>
        surface.homePath === null ? [] : [code(`~/${surface.homePath}`)],
      )

      return [
        harness.label,
        homePaths.length === 0 ? 'none' : homePaths.join('<br>'),
      ]
    }),
  )
}

/** A readable rendering of one adapter binding for the support matrix. */
function traitBindingCell(
  trait: Trait,
  binding: CustomAgentTraitBinding,
): string {
  switch (binding.kind) {
    case 'field':
      return `field ${code(binding.key)}`
    case 'filename':
      return 'filename'
    case 'invocation':
      return code(binding.command)
    case 'mappedField':
      return Object.entries(binding.values)
        .map(
          ([source, target]) =>
            `${code(binding.key)}: ${code(source)} → ${code(target)}`,
        )
        .join('; ')
    case 'activeFields':
      return binding.fields.map(literalFieldCell).join('; ')
    case 'unsupported':
      return trait.whenUnexpressible === 'skip' ? 'Skip' : 'Drop'
    default: {
      const exhaustive: never = binding

      throw new Error(`unsupported custom-agent binding: ${String(exhaustive)}`)
    }
  }
}

/** A cell for one field written only when the portable trait is active. */
function literalFieldCell(field: CustomAgentLiteralField): string {
  if (field.kind === 'scalar') {
    return `${code(field.key)} = ${code(field.value)}`
  }

  return Object.entries(field.entries)
    .map(([key, value]) => `${code(`${field.key}.${key}`)} = ${code(value)}`)
    .join(', ')
}

/** The custom-agent artifact's path and serialization format. */
function customAgentArtifactCell(surface: CustomAgentsSurface): string {
  const artifactPath = `${surface.dir}/<name>${surface.fileSuffix}`

  return surface.renderer.format === 'markdown'
    ? code(artifactPath)
    : `${code(artifactPath)} (TOML)`
}

/** Extra capability conditions that affect whether a harness sees subagents. */
function customAgentReadsCell(surface: CustomAgentsSurface): string {
  return surface.crossReadsSurfaceIds.length === 0
    ? EMPTY_CELL
    : surface.crossReadsSurfaceIds.map(code).join(', ')
}

function customAgentExtensionGateCell(surface: CustomAgentsSurface): string {
  if (surface.extensionSignal === null) return EMPTY_CELL

  const extensionPath = `~/${surface.extensionSignal.defaultHomeRelative}/${surface.extensionSignal.homePaths.join('/')}`

  return `${code(extensionPath)} or ${code(`${surface.extensionSignal.homeEnvVar}/…`)}`
}

const TRAIT_HEADERS: Record<Trait['field'], string> = {
  name: 'Name',
  description: 'Description',
  launchable: 'Launchable',
  readonly: 'Read-only',
}

const CUSTOM_AGENT_HEADER = [
  'Harness',
  'Artifact',
  ...TRAITS.map((trait) => TRAIT_HEADERS[trait.field]),
  'Reads',
  'Extension gate',
]

/**
 * Custom-agent capabilities rendered from the inline `customAgents` surface in
 * each adapter's sole `harness` export.
 */
export function renderCustomAgentSupportTable(): string {
  return renderTable(
    CUSTOM_AGENT_HEADER,
    customAgentsSurfaces().map(({ harness, surface }) => [
      code(harness.id),
      customAgentArtifactCell(surface),
      ...TRAITS.map((trait) =>
        traitBindingCell(trait, surface.traits[trait.field]),
      ),
      customAgentReadsCell(surface),
      customAgentExtensionGateCell(surface),
    ]),
  )
}

/**
 * The table text between the generated markers in a document, or null when
 * the markers are absent. Trimmed of the blank lines oxfmt inserts between the
 * HTML-comment markers and the table block, so the comparison targets the table
 * itself (internal drift in any cell still shows). Shared by `--write`,
 * `--check`, and the gate test.
 */
function markedBlockBetween(
  readme: string,
  beginMarker: string,
  endMarker: string,
): string | null {
  const begin = readme.indexOf(beginMarker)
  const end = readme.indexOf(endMarker)
  if (begin === -1 || end === -1 || end < begin) return null
  return readme.slice(begin + beginMarker.length, end).trim()
}

function markedBlock(document: string): string | null {
  return markedBlockBetween(document, BEGIN_MARKER, END_MARKER)
}

function markedHomeInstructionsBlock(document: string): string | null {
  return markedBlockBetween(document, HOME_BEGIN_MARKER, HOME_END_MARKER)
}

function markedCustomAgentSupportBlock(document: string): string | null {
  return markedBlockBetween(
    document,
    CUSTOM_AGENTS_BEGIN_MARKER,
    CUSTOM_AGENTS_END_MARKER,
  )
}

function replaceMarkedBlock(
  document: string,
  beginMarker: string,
  endMarker: string,
  table: string,
): string {
  const begin = document.indexOf(beginMarker)
  const end = document.indexOf(endMarker)
  if (begin === -1 || end === -1 || end < begin) {
    throw new Error(
      `Missing generated-table markers (${beginMarker} … ${endMarker}); add them around the table first.`,
    )
  }

  const block = `${beginMarker}\n\n${table}\n\n${endMarker}`
  return (
    document.slice(0, begin) + block + document.slice(end + endMarker.length)
  )
}

/** Each generated table and the guide that holds it. */
const TARGETS = [
  {
    filePath: USAGE_PATH,
    beginMarker: BEGIN_MARKER,
    endMarker: END_MARKER,
    render: () => renderSupportTable(),
  },
  {
    filePath: USAGE_PATH,
    beginMarker: HOME_BEGIN_MARKER,
    endMarker: HOME_END_MARKER,
    render: () => renderHomeInstructionsTable(),
  },
  {
    filePath: CUSTOM_AGENTS_PATH,
    beginMarker: CUSTOM_AGENTS_BEGIN_MARKER,
    endMarker: CUSTOM_AGENTS_END_MARKER,
    render: renderCustomAgentSupportTable,
  },
]

function writeTable(): void {
  // Render every guide before writing any, so a missing marker leaves every
  // guide untouched. Tables sharing a guide apply in turn to the same text.
  const contents = new Map<string, string>()

  for (const target of TARGETS) {
    const current =
      contents.get(target.filePath) ?? readFileSync(target.filePath, 'utf8')

    contents.set(
      target.filePath,
      replaceMarkedBlock(
        current,
        target.beginMarker,
        target.endMarker,
        target.render(),
      ),
    )
  }

  for (const [filePath, content] of contents) {
    writeFileSync(filePath, content)
  }
  process.stdout.write('Wrote generated support tables into docs/\n')
}

function checkTable(): void {
  const stale = TARGETS.filter(
    (target) =>
      markedBlockBetween(
        readFileSync(target.filePath, 'utf8'),
        target.beginMarker,
        target.endMarker,
      ) !== target.render(),
  )
  if (stale.length > 0) {
    process.stderr.write(
      'Support tables are out of date; run `yarn gen:support-table`.\n',
    )
    process.exit(1)
  }
  process.stdout.write('Support tables are up to date.\n')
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

export {
  CUSTOM_AGENTS_PATH,
  USAGE_PATH,
  markedBlock,
  markedCustomAgentSupportBlock,
  markedHomeInstructionsBlock,
}
