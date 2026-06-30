import type { CommandSpec } from '../registry.ts'
import type { CliContext } from '../context.ts'
import { doctor } from '../../doctor.ts'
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

  emitDiagnostics(diagnostics)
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
  // doctor has no JSON renderer; it only ever emits the text diagnostics and a
  // verdict, with the exit code carrying the health result. --json/--text are
  // accepted-and-ignored purely for parity with scripts that health-gate via
  // `agentplan doctor --json`, which used to parse (the flags were global) and
  // would otherwise now fail with an unknown-option error.
  flags: {
    json: {
      type: 'boolean',
      describe: 'Accepted for parity; doctor always emits text diagnostics',
    },
    text: {
      type: 'boolean',
      describe: 'Accepted for parity; doctor always emits text diagnostics',
    },
  },
  run,
}
