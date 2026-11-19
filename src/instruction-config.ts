import { AGENTS, agentBridgeInstructionPaths } from './agents/index.ts'
import type { AgentId } from './agents/contract.ts'

type PathPatterns = string | string[]

/** An entry selects or excludes one or more instruction paths for the same outputs. */
type InstructionConfigEntry =
  | string
  | { include: PathPatterns; exclude?: never; targets?: AgentId[] }
  | { exclude: PathPatterns; include?: never; targets?: AgentId[] }

const instructionPatternKeys = ['include', 'exclude'] as const

/** Only harnesses with a dedicated instruction file can be selected. */
const instructionTargets = AGENTS.filter(
  (agent) => agentBridgeInstructionPaths(agent).length > 0,
).map((agent) => agent.id)

function instructionPatterns(value: unknown): string[] | null {
  const patterns: unknown[] = Array.isArray(value) ? value : [value]

  return patterns.length > 0 &&
    patterns.every(
      (pattern): pattern is string =>
        typeof pattern === 'string' && pattern.length > 0,
    )
    ? patterns
    : null
}

const pathPatternSchema = { type: 'string', minLength: 1 }
const instructionSourceSchema = {
  type: 'array',
  description:
    'A bare path or glob is shorthand for include. Each object uses exactly one of include or exclude with a path, a glob, or a non-empty array of paths and globs. Omit targets to apply the entry to every instruction file.',
  items: {
    oneOf: [
      pathPatternSchema,
      ...instructionPatternKeys.map((key) => ({
        type: 'object',
        additionalProperties: false,
        required: [key],
        properties: {
          [key]: {
            oneOf: [
              pathPatternSchema,
              { type: 'array', minItems: 1, items: pathPatternSchema },
            ],
          },
          targets: {
            type: 'array',
            minItems: 1,
            uniqueItems: true,
            items: { enum: instructionTargets },
          },
        },
      })),
    ],
  },
}

export {
  type InstructionConfigEntry,
  instructionPatternKeys,
  instructionPatterns,
  instructionSourceSchema,
  instructionTargets,
}
