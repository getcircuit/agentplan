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
import { defaultConfigFileNames } from '../../paths.ts'
import { emitGenerateReport, emitStarterConfigReport } from '../format/emit.ts'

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
 * The `--config` value that names a config from the current folder, eg.
 * `../agentplan.jsonc`. A name starting with a dash gets `./` in front, so
 * `-team.jsonc` reads as `./-team.jsonc` rather than as another option.
 */
function configArgument(configPath: string): string {
  const relative = path.relative(process.cwd(), configPath)

  return relative.startsWith('-') ? `./${relative}` : relative
}

/**
 * Handles `generate` with no config: writes the starter config and its schema,
 * says what to do next, and generates nothing. A hand-written AGENTS.md in the
 * folder gets a hint to rename it and list it as a source, since agentplan
 * cannot own a file it did not write.
 */
function createStarterConfig(ctx: CliContext, dryRun: boolean): number {
  const files = writeStarterConfig(ctx.configPath, dryRun)
  // Discovery picks agentplan.jsonc in this folder before anything else. A
  // config anywhere else may lose to a nearer one, or sit in the home folder
  // discovery stops before, so the hint names it, eg. --config ../agentplan.jsonc.
  const discoverable =
    path.resolve(ctx.configPath) ===
    path.resolve(process.cwd(), defaultConfigFileNames[0])
  const nextCommand = discoverable
    ? 'agentplan generate'
    : `agentplan generate --config ${shellWord(configArgument(ctx.configPath))}`

  return emitStarterConfigReport(
    {
      configPath: ctx.configPath,
      dryRun,
      files,
      nextCommand,
      hasAgentsMd: fs.existsSync(
        path.join(path.dirname(ctx.configPath), 'AGENTS.md'),
      ),
    },
    ctx.format,
  )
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
