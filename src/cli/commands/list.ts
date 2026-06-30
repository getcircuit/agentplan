import type { CommandSpec } from '../registry.ts'
import type { CliContext } from '../context.ts'
import { emitInstructionList } from '../format.ts'

/** Lists resolved sources, harness status, and MCP artifact state. */
function run(ctx: CliContext): number {
  return emitInstructionList(ctx.configPath, ctx.format)
}

/** The `list` command spec. */
export const listCommand: CommandSpec = {
  name: 'list',
  group: 'core',
  summary: 'List resolved sources, harness status, and MCP artifact state',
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
