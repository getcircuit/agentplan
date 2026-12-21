import type { CommandSpec } from '../command-spec.ts'
import type { CliContext } from '../context.ts'
import { buildDoctorReport } from '../../doctor.ts'
import { doctorWorkspace } from '../../doctor-workspace.ts'
import { hasErrors } from '../../diagnostics.ts'
import { emitDiagnostics, formatVerdict } from '../format/diagnostics.ts'

/** Verifies every generated or managed artifact against config and sources. */
function run(ctx: CliContext): number {
  // One combined verdict over every surface's findings, so the footer counts
  // every finding, not just the last surface's.
  const { diagnostics } = doctorWorkspace(ctx.configPath)

  if (ctx.format === 'json') {
    // The debuggability surface for a no-telemetry, gh-distributed tool: one
    // JSON object on stdout pairing the resolved sources, owned-artifact proofs,
    // lock schemaVersion, and harnesses with the verdict AND the diagnostics
    // themselves. The payload is self-contained, so under --json nothing is
    // written to stderr: a `doctor --json` run emits exactly the JSON, with the
    // findings carried inside it rather than as separate human text printed
    // before it.
    const report = buildDoctorReport(ctx.configPath, diagnostics)

    console.log(JSON.stringify(report, null, 2))

    return report.verdict.ok ? 0 : 1
  }

  // Text mode streams the human-readable findings and a verdict to stderr; the
  // exit code is the single health signal in both modes.
  console.error(`Config: ${ctx.configPath}`)
  emitDiagnostics(diagnostics)
  console.error(formatVerdict(diagnostics, ctx.tui.style))

  return hasErrors(diagnostics) ? 1 : 0
}

/** The `doctor` command spec. */
export const doctorCommand: CommandSpec = {
  name: 'doctor',
  group: 'core',
  summary: 'Verify all managed artifacts match current config and sources',
  usage: 'agentplan doctor [options]',
  // Text mode streams the diagnostics and a verdict to stderr. --json instead
  // prints one machine-readable object on stdout (resolved sources, owned-
  // artifact proofs, lock schemaVersion, harnesses, verdict) for "paste your
  // doctor --json" debugging; the human diagnostics still go to stderr. The exit
  // code carries the health result in both modes. --text forces text output.
  flags: {
    json: {
      type: 'boolean',
      describe: 'Emit one machine-readable JSON object on stdout',
    },
    text: {
      type: 'boolean',
      describe: 'Force text diagnostics and verdict on stderr',
    },
  },
  run,
}
