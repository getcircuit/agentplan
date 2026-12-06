import fs from 'node:fs'
import path from 'node:path'

import { docsGuides } from '../../docs-guides.ts'
import { packageRoot } from '../../paths.ts'
import type { CliContext } from '../context.ts'
import { ExitCode } from '../exit.ts'
import type { CommandSpec } from '../command-spec.ts'

const usage = 'agentplan docs [topic]'

/** Prints the guide index or a Markdown guide from this Agentplan package. */
function run({ positionals, stdout, stderr }: CliContext): number {
  const [topic] = positionals

  if (positionals.length > 1) {
    stderr.write(`Usage: ${usage}\n`)

    return ExitCode.Usage
  }

  if (topic === undefined) {
    stdout.write('Run agentplan docs <topic> to read a guide.\n\n')
    for (const [name, description] of docsGuides) {
      stdout.write(`  ${name.padEnd(16)}  ${description}\n`)
    }

    return ExitCode.Ok
  }

  if (!docsGuides.has(topic)) {
    stderr.write(
      `Unknown guide '${topic}'. Run agentplan docs to list guides.\n`,
    )

    return ExitCode.Usage
  }

  stdout.write(
    fs.readFileSync(path.join(packageRoot(), 'docs', `${topic}.md`), 'utf8'),
  )

  return ExitCode.Ok
}

/** The `docs` command spec. */
export const docsCommand: CommandSpec = {
  name: 'docs',
  group: 'meta',
  summary: 'List guides or print one with agentplan docs <topic>',
  usage,
  run,
}
