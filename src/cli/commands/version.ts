import type { CommandSpec } from '../command-spec.ts'
import { readPackageVersion } from '../../version.ts'

/** Prints the agentplan version. */
function run(): number {
  console.log(readPackageVersion())

  return 0
}

/** The `version` command spec. */
export const versionCommand: CommandSpec = {
  name: 'version',
  group: 'meta',
  summary: 'Print the agentplan version',
  usage: 'agentplan version',
  run,
}
