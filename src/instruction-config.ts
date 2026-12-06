import * as v from './vendor/valibot.mjs'

import {
  HARNESSES,
  HARNESS_IDS,
  harnessBridgeInstructionPaths,
  isHarnessId,
} from './agents/index.ts'
import { closedObject, selectedUnion } from './json-shapes.ts'
import { isRecord } from './validation.ts'

const instructionPatternKeys = ['include', 'exclude'] as const

/** Only harnesses with a dedicated instruction file can be selected. */
const instructionBridgeHarnesses = HARNESSES.filter(
  (harness) => harnessBridgeInstructionPaths(harness).length > 0,
).map((harness) => harness.id)

/**
 * The `expected` value of an issue for a bridge listed twice. Mappers tell it
 * apart from {@link HARNESS_WITHOUT_BRIDGE} by this value.
 */
const DUPLICATE_BRIDGE = 'a bridge listed once'

/**
 * The `expected` value of an issue for a harness that reads the canonical
 * AGENTS.md directly, so no instruction can be routed to it alone.
 */
const HARNESS_WITHOUT_BRIDGE = 'a harness with an instruction bridge'

/** The `expected` value of an entry that sets both or neither of include and exclude. */
const ONE_PATTERN_KEY = 'exactly one of include or exclude'

/** One instruction path or glob. */
const pathPatternSchema = v.pipe(v.string(), v.minLength(1))

const pathPatternListSchema = v.pipe(v.array(pathPatternSchema), v.minLength(1))

/** A path or glob, or a non-empty list of them. */
const pathPatternsSchema = selectedUnion(
  [pathPatternSchema, pathPatternListSchema],
  (input) =>
    typeof input === 'string' ? pathPatternSchema : pathPatternListSchema,
)

/**
 * The bridges a bridge-only instruction entry or lock source feeds: a non-empty
 * list of distinct harnesses that each have a dedicated instruction bridge. An
 * entry that is not a known harness id is reported once and skipped by the
 * other two rules, which are reported at the index they fail on.
 */
const instructionBridgesSchema = v.pipe(
  v.array(v.picklist(HARNESS_IDS)),
  v.minLength(1),
  v.rawCheck(({ dataset, addIssue }) => {
    const bridges: unknown = dataset.value

    if (!Array.isArray(bridges)) return

    const seen = new Set<string>()

    for (const [index, bridge] of bridges.entries()) {
      if (typeof bridge !== 'string' || !isHarnessId(bridge)) continue

      const path: [v.ArrayPathItem] = [
        {
          type: 'array',
          origin: 'value',
          input: bridges,
          key: index,
          value: bridge,
        },
      ]

      if (seen.has(bridge)) {
        addIssue({ expected: DUPLICATE_BRIDGE, received: bridge, path })
        continue
      }
      seen.add(bridge)

      if (!instructionBridgeHarnesses.includes(bridge)) {
        addIssue({ expected: HARNESS_WITHOUT_BRIDGE, received: bridge, path })
      }
    }
  }),
  v.metadata({
    uniqueItems: true,
    items: { enum: instructionBridgeHarnesses },
  }),
)

/** An entry that selects (`include`) or excludes (`exclude`) paths, optionally for some bridges only. */
const instructionPatternEntrySchema = v.pipe(
  closedObject({
    include: v.optional(pathPatternsSchema),
    exclude: v.optional(pathPatternsSchema),
    harnesses: v.optional(instructionBridgesSchema),
  }),
  v.rawCheck(({ dataset, addIssue }) => {
    const entry: unknown = dataset.value

    if (!isRecord(entry)) return

    const declared = instructionPatternKeys.filter((key) => key in entry)

    if (declared.length !== 1) {
      addIssue({ expected: ONE_PATTERN_KEY, received: declared.join(', ') })
    }
  }),
  v.metadata({
    oneOf: instructionPatternKeys.map((key) => ({ required: [key] })),
  }),
)

/**
 * One `sources.instructions` entry. A bare string is shorthand for
 * `{ include }`. A string input is checked as a path and anything else as an
 * object, so each problem is reported by the form the author wrote.
 */
const instructionEntrySchema = selectedUnion(
  [pathPatternSchema, instructionPatternEntrySchema],
  (input) =>
    typeof input === 'string'
      ? pathPatternSchema
      : instructionPatternEntrySchema,
)

/** The `sources.instructions` list. */
const instructionEntriesSchema = v.pipe(
  v.array(instructionEntrySchema),
  v.description(
    'A bare path or glob is shorthand for include. Each object uses exactly one of include or exclude with a path, a glob, or a non-empty array of paths and globs. Omit harnesses to apply the entry to every instruction file, or list harness ids to apply it to the instruction files of those harnesses only.',
  ),
)

/** An entry selects or excludes one or more instruction paths for the same outputs. */
type InstructionConfigEntry = v.InferOutput<typeof instructionEntrySchema>

/**
 * The patterns a valid `include` or `exclude` value names, or null when the
 * value is not a non-empty path or list of non-empty paths.
 */
function instructionPatterns(value: unknown): string[] | null {
  const result = v.safeParse(pathPatternsSchema, value)

  if (!result.success) return null

  return typeof result.output === 'string' ? [result.output] : result.output
}

export {
  DUPLICATE_BRIDGE,
  ONE_PATTERN_KEY,
  HARNESS_WITHOUT_BRIDGE,
  type InstructionConfigEntry,
  instructionEntriesSchema,
  instructionPatternKeys,
  instructionPatterns,
  instructionBridgeHarnesses,
  instructionBridgesSchema,
}
