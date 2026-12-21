import fs from 'node:fs'
import path from 'node:path'

import type { CommandSpec } from '../command-spec.ts'
import type { CliContext } from '../context.ts'
import {
  emitDiagnostics,
  formatUserFacingError,
} from '../format/diagnostics.ts'
import { generateWorkspace } from '../../generate-workspace.ts'
import { writeStarterConfig } from '../../generate.ts'
import { defaultConfigFileNames, isPathInside } from '../../paths.ts'
import { emitGenerateReport } from '../format/emit.ts'

/** Resolves config and materializes every managed surface. */
function run(ctx: CliContext): number {
  const dryRun = Boolean(ctx.flags['dry-run'])

  if (!fs.existsSync(ctx.configPath)) {
    return createStarterConfig(ctx, dryRun)
  }

  // The engine assembles every surface, enforces the custom-agent abort, and
  // applies (or, on a dry run, plans) the writes. The CLI only emits the
  // diagnostics it returns, sets the exit code, and formats the report.
  const generated = generateWorkspace({
    configPath: ctx.configPath,
    dryRun,
  })

  if (!generated.ok) {
    // A custom-agent error carries its cause as a structured diagnostic, so it
    // is emitted through the diagnostic channel (no error block). A
    // UserFacingError carries no diagnostics, so it prints as a one-line
    // error block instead. Either way the run exits nonzero with nothing
    // written.
    if (generated.diagnostics.length > 0) {
      emitDiagnostics(generated.diagnostics)
    } else {
      console.error(formatUserFacingError(generated.error))
    }

    return 1
  }

  // One channel, one renderer. The instruction, skill, and custom-agent phases
  // merged their warnings, notices, and validation signals into one diagnostics
  // list on the report; emitDiagnostics drives label, color, detail, fix, and
  // code from the structured items.
  emitDiagnostics(generated.report.diagnostics)

  return emitGenerateReport(ctx.configPath, generated.report, ctx.format)
}

/**
 * A path as one shell word, eg. `'my plans/x.jsonc'` for a path with a space.
 * Plain paths stay unquoted.
 */
function shellWord(value: string): string {
  if (/^[\w./-]+$/.test(value)) return value

  return `'${value.replaceAll("'", "'\\''")}'`
}

/**
 * Handles `generate` with no config: writes the starter config and its schema,
 * says what to do next, and generates nothing. A hand-written AGENTS.md in the
 * folder gets a hint to rename it and list it as a source, since agentplan
 * cannot own a file it did not write.
 */
function createStarterConfig(ctx: CliContext, dryRun: boolean): number {
  const files = writeStarterConfig(ctx.configPath, dryRun)
  const configName = path.basename(ctx.configPath)
  // Discovery finds only a default name in this folder or above it, so a config
  // elsewhere or under another name needs --config, eg. --config nested/x.jsonc.
  const discoverable =
    defaultConfigFileNames.includes(configName) &&
    isPathInside(path.dirname(ctx.configPath), process.cwd())
  const nextCommand = discoverable
    ? 'agentplan generate'
    : `agentplan generate --config ${shellWord(path.relative(process.cwd(), ctx.configPath))}`
  const hasAgentsMd = fs.existsSync(
    path.join(path.dirname(ctx.configPath), 'AGENTS.md'),
  )

  if (ctx.format === 'json') {
    console.log(
      JSON.stringify(
        { configPath: ctx.configPath, starter: true, dryRun, files },
        null,
        2,
      ),
    )

    return 0
  }

  const lines = [
    dryRun
      ? `Would create ${configName} and its schema. No files were written.`
      : `Created ${configName} and its schema. Nothing else was generated.`,
    `Config: ${ctx.configPath}`,
    '',
    `Next: list your instruction files in sources.instructions in ${configName}, then run ${nextCommand} again.`,
  ]

  if (hasAgentsMd) {
    lines.push(
      "Your AGENTS.md stays as it is. To build from it, rename it (for example to rules.md) and list that name; agentplan then writes each agent's instruction file from it.",
    )
  }

  console.log(lines.join('\n'))

  return 0
}

/** The `generate` command spec. */
export const generateCommand: CommandSpec = {
  name: 'generate',
  group: 'core',
  summary: 'Resolve config and materialize all managed harness surfaces',
  usage: 'agentplan generate [options]',
  flags: {
    'dry-run': {
      type: 'boolean',
      describe: 'Report the plan without writing any files',
    },
    json: {
      type: 'boolean',
      describe: 'Print JSON including MCP artifact state',
    },
    text: {
      type: 'boolean',
      describe: 'Force text output including MCP artifact state',
    },
  },
  run,
}
