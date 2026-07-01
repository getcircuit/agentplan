import type { CommandSpec } from '../registry.ts'
import type { CliContext } from '../context.ts'
import { buildDoctorReport, doctor } from '../../doctor.ts'
import { doctorSkills } from '../../skills/index.ts'
import { hasErrors } from '../../diagnostics.ts'
import { emitDiagnostics, formatVerdict } from '../../format/diagnostics.ts'
import { doctorCustomAgentsForConfig, readDoctorInputs } from '../inputs.ts'

/** Verifies generated outputs and MCP artifacts match current config and sources. */
function run(ctx: CliContext): number {
  // Each surface keeps its own diagnostics channel; doctor streams them in
  // order, then reports one combined verdict over the union so the footer
  // counts every finding, not just the last surface's.
  const diagnostics = [
    ...doctor({ configPath: ctx.configPath }).diagnostics,
    ...doctorSkills({
      configPath: ctx.configPath,
      ...readDoctorInputs(ctx.configPath),
    }).diagnostics,
    ...doctorCustomAgentsForConfig(ctx.configPath).diagnostics,
  ]

  // Diagnostics always go to stderr (human-readable findings), so stdout stays
  // free for the machine payload under --json. The exit code is the single
  // health signal in both modes.
  emitDiagnostics(diagnostics)

  if (ctx.format === 'json') {
    // The debuggability surface for a no-telemetry, gh-distributed tool: one
    // JSON object on stdout pairing the resolved sources, owned-artifact proofs,
    // lock schemaVersion, and harnesses with the verdict. stdout carries exactly
    // this object; status and diagnostics stay on stderr.
    const report = buildDoctorReport(ctx.configPath, diagnostics)

    console.log(JSON.stringify(report, null, 2))

    return report.verdict.ok ? 0 : 1
  }

  console.error(formatVerdict(diagnostics, ctx.tui.style))

  return hasErrors(diagnostics) ? 1 : 0
}

/** The `doctor` command spec. */
export const doctorCommand: CommandSpec = {
  name: 'doctor',
  group: 'core',
  summary:
    'Verify generated outputs and MCP artifacts match current config and sources',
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
