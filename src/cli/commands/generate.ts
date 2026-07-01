import path from 'node:path'

import type { CommandSpec } from '../registry.ts'
import type { CliContext } from '../context.ts'
import {
  emitDiagnostics,
  formatUserFacingError,
} from '../../format/diagnostics.ts'
import { generateWorkspace } from '../../generate-workspace.ts'
import { emitGenerateReport } from '../format.ts'

/** Resolves sources and writes AGENTS.md, lock, schema, harness bridges, and MCP artifacts. */
function run(ctx: CliContext): number {
  // The engine assembles every surface, enforces the custom-agent abort, and
  // applies (or, on a dry run, plans) the writes. The CLI only emits the
  // diagnostics it returns, sets the exit code, and formats the report.
  const generated = generateWorkspace({
    configPath: ctx.configPath,
    dryRun: Boolean(ctx.flags['dry-run']),
  })

  if (!generated.ok) {
    // A custom-agent error carries its cause as a structured diagnostic, so it
    // is emitted through the diagnostic channel (no error block). A generate or
    // skill UserFacingError carries no diagnostics, so it prints as a one-line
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

  // A first run with no config writes a default agentplan.jsonc silently. Tell
  // the operator it happened so they edit it instead of wondering why AGENTS.md
  // is empty. Routed through the TUI status sink (stderr), never stdout, so the
  // --json payload and piped text stay clean.
  if (generated.report.result.configCreated) {
    ctx.tui.log(
      `Created ${path.basename(ctx.configPath)} — add instruction sources, then rerun.`,
    )
  }

  emitGenerateReport(ctx.configPath, generated.report, ctx.format)

  return 0
}

/** The `generate` command spec. */
export const generateCommand: CommandSpec = {
  name: 'generate',
  group: 'core',
  summary:
    'Resolve sources, write AGENTS.md, lock, schema, harness bridges, and managed MCP artifacts',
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
