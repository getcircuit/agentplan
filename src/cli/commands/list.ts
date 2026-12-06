import type { CommandSpec } from '../command-spec.ts'
import type { CliContext } from '../context.ts'
import { emitInstructionList } from '../format/emit.ts'
import { reportInvalidConfig } from '../inputs.ts'

/** Lists resolved sources, agents, skills, and managed artifact state. */
function run(ctx: CliContext): number {
  if (reportInvalidConfig(ctx.configPath)) return 1

  return emitInstructionList(ctx.configPath, ctx.format)
}

/** The `list` command spec. */
export const listCommand: CommandSpec = {
  name: 'list',
  group: 'core',
  summary: 'List resolved sources, harnesses, skills, and managed artifacts',
  usage: 'agentplan list [options]',
  flags: {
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
