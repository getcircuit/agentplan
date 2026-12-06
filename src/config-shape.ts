import * as v from './vendor/valibot.mjs'

import { withUpgradeHint } from './upgrade-from-1x/index.ts'

import { error as diagError } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import {
  DUPLICATE_BRIDGE,
  ONE_PATTERN_KEY,
  HARNESS_WITHOUT_BRIDGE,
} from './instruction-config.ts'
import {
  isUnknownKeyIssue,
  issueKeys,
  unknownKeysFirst,
} from './json-shapes.ts'
import { userConfigReadSchema } from './user-config-contract.ts'
import type { UserConfig } from './user-config-contract.ts'

/** Formats `sources.instructions[0]`-style labels. */
function instructionLabel(index: string | number): string {
  return `sources.instructions[${index}]`
}

/**
 * Maps one issue about a `sources.instructions` entry to its diagnostic.
 * `rest` is the path below the entry.
 */
function instructionEntryDiagnostic(
  issue: v.BaseIssue<unknown>,
  index: string | number,
  rest: Array<string | number>,
): Diagnostic {
  const source = instructionLabel(index)
  const [field, bridgeIndex] = rest

  if (field === undefined) {
    return issue.expected === ONE_PATTERN_KEY
      ? diagError(
          'config-shape-sources-instructions',
          `agentplan config ${source} must contain exactly one of include or exclude`,
        )
      : diagError(
          'config-shape-sources-instructions',
          `agentplan config ${source} must be a non-empty string or an object with exactly one of include or exclude`,
        )
  }

  if (isUnknownKeyIssue(issue)) {
    return diagError(
      'config-unknown-key',
      withUpgradeHint(`agentplan config ${source} has unknown key: ${field}`, {
        kind: 'config-key',
        scope: 'instruction',
        key: String(field),
      }),
      { source: String(field) },
    )
  }

  if (field !== 'harnesses') {
    return diagError(
      'config-shape-sources-instructions',
      `agentplan config ${source}.${field} must be a non-empty string or a non-empty array of non-empty strings`,
    )
  }

  if (bridgeIndex === undefined) {
    return diagError(
      'config-shape-sources-instructions',
      `agentplan config ${source}.harnesses must be a non-empty array`,
    )
  }

  const bridgeSource = `${source}.harnesses[${bridgeIndex}]`

  if (issue.expected === DUPLICATE_BRIDGE) {
    return diagError(
      'config-shape-sources-instructions',
      `agentplan config ${source}.harnesses contains duplicate harness: ${issue.received}`,
    )
  }

  if (issue.expected === HARNESS_WITHOUT_BRIDGE) {
    return diagError(
      'config-shape-sources-instructions',
      `agentplan config ${bridgeSource} names ${issue.received}, which reads AGENTS.md and has no instruction file of its own`,
      {
        detail:
          'Text for some harnesses only goes into their own instruction files, such as CLAUDE.md. A harness that reads AGENTS.md shares it with every harness, so it cannot get text of its own.',
      },
    )
  }

  return diagError(
    'config-shape-sources-instructions',
    withUpgradeHint(
      `agentplan config ${bridgeSource} must be a supported harness id`,
      { kind: 'harness-id', id: String(issue.input) },
    ),
  )
}

/**
 * Maps the issues of one `sources.instructions` entry, in report order: unknown
 * keys, then either the include-or-exclude rule alone or the pattern and bridge
 * problems, with bridges reported by position.
 */
function instructionEntryDiagnostics(
  index: string | number,
  issues: v.BaseIssue<unknown>[],
): Diagnostic[] {
  const breaksPatternRule = issues.some(
    (issue) => issue.expected === ONE_PATTERN_KEY,
  )
  const kept = issues.filter((issue) => {
    const [, , , field] = issueKeys(issue)

    return !breaksPatternRule || field === undefined || isUnknownKeyIssue(issue)
  })
  const bridgeIndexOf = (issue: v.BaseIssue<unknown>): number | null => {
    const [, , , field, bridgeIndex] = issueKeys(issue)

    return field === 'harnesses' && typeof bridgeIndex === 'number'
      ? bridgeIndex
      : null
  }

  // Each bridge is reported at its own position: an invalid id, then the
  // duplicate and bridge rules that follow it. The bridge issues are one run,
  // so they are sorted in place of the first one.
  const bridgeIssues = kept
    .filter((issue) => bridgeIndexOf(issue) !== null)
    .sort(
      (left, right) => (bridgeIndexOf(left) ?? 0) - (bridgeIndexOf(right) ?? 0),
    )
  const ordered: v.BaseIssue<unknown>[] = []

  for (const issue of kept) {
    if (bridgeIndexOf(issue) === null) {
      ordered.push(issue)
    } else if (!ordered.includes(bridgeIssues[0])) {
      ordered.push(...bridgeIssues)
    }
  }

  const diagnostics: Diagnostic[] = []
  let reportedPattern = false

  for (const issue of ordered) {
    const rest = issueKeys(issue).slice(3)
    const isPattern =
      rest.length > 0 && rest[0] !== 'harnesses' && !isUnknownKeyIssue(issue)

    if (isPattern && reportedPattern) continue
    if (isPattern) reportedPattern = true

    diagnostics.push(instructionEntryDiagnostic(issue, index, rest))
  }

  return diagnostics
}

/**
 * The error for a key the config schema does not declare, at its dotted path.
 * `scope` and `key` name the object and key, for the upgrade hint.
 */
function unknownKeyDiagnostic(
  label: string,
  scope: 'root' | 'sources' | null,
  key: string,
): Diagnostic {
  const message = `agentplan config has unknown key: ${label}`

  return diagError(
    'config-unknown-key',
    scope === null
      ? message
      : withUpgradeHint(message, { kind: 'config-key', scope, key }),
    { source: label },
  )
}

/** Maps an issue under `sources.skills`, or null when it is not reported. */
function skillSourcesDiagnostic(
  issue: v.BaseIssue<unknown>,
  rest: Array<string | number>,
): Diagnostic | null {
  const [bucket, index] = rest

  if (isUnknownKeyIssue(issue)) {
    return rest.length === 1
      ? unknownKeyDiagnostic(`sources.skills.${bucket}`, null, String(bucket))
      : null
  }

  if (bucket === undefined) {
    return diagError(
      'config-shape-sources-skills',
      'agentplan config "sources.skills" must be an object',
    )
  }

  return index === undefined
    ? diagError(
        'config-shape-sources-skills',
        `agentplan config "sources.skills.${bucket}" must be an array`,
      )
    : diagError(
        'config-shape-sources-skills',
        `agentplan config sources.skills.${bucket}[${index}] must be a string`,
      )
}

/** Maps an issue under `sources` other than instructions, or null when it is not reported. */
function sourcesDiagnostic(
  issue: v.BaseIssue<unknown>,
  rest: Array<string | number>,
): Diagnostic | null {
  const [family, index] = rest
  if (isUnknownKeyIssue(issue) && rest.length === 1) {
    return unknownKeyDiagnostic(`sources.${family}`, 'sources', String(family))
  }

  if (family === undefined) {
    return diagError(
      'config-shape-sources',
      'agentplan config "sources" must be an object',
    )
  }

  if (family === 'skills') {
    return skillSourcesDiagnostic(issue, rest.slice(1))
  }

  if (family === 'customAgents') {
    return index === undefined
      ? diagError(
          'config-shape-sources-custom-agents',
          'agentplan config "sources.customAgents" must be an array',
        )
      : diagError(
          'config-shape-sources-custom-agents',
          `agentplan config sources.customAgents[${index}] must be a string`,
        )
  }

  if (
    isUnknownKeyIssue(issue) &&
    (family === 'harnessFiles' || family === 'settings')
  ) {
    const [, , field] = rest

    return diagError(
      'config-unknown-key',
      `agentplan config sources.${family}[${index}] has unknown key: ${field}`,
      { source: String(field) },
    )
  }

  if (family === 'harnessFiles') {
    return index === undefined
      ? diagError(
          'config-shape-sources-harness-files',
          'agentplan config "sources.harnessFiles" must be an array',
        )
      : diagError(
          'config-shape-sources-harness-files',
          `agentplan config sources.harnessFiles[${index}] must be an object with a string "to"`,
        )
  }

  if (family === 'settings') {
    return index === undefined
      ? diagError(
          'config-shape-sources-settings',
          'agentplan config "sources.settings" must be an array',
        )
      : diagError(
          'config-shape-sources-settings',
          `agentplan config sources.settings[${index}] must be an object with a string "to"`,
        )
  }

  if (family === 'instructions') {
    return diagError(
      'config-shape-sources-instructions',
      'agentplan config "sources.instructions" must be an array',
    )
  }

  return null
}

/** Maps one issue outside `sources.instructions` entries, or null when it is not reported. */
function configDiagnostic(issue: v.BaseIssue<unknown>): Diagnostic | null {
  const [section, ...rest] = issueKeys(issue)

  if (section === undefined) {
    return diagError(
      'config-shape-root',
      'agentplan config must contain an object',
    )
  }

  if (isUnknownKeyIssue(issue) && rest.length === 0) {
    return unknownKeyDiagnostic(String(section), 'root', String(section))
  }

  if (section === 'extends') {
    return diagError(
      'config-shape-extends',
      'agentplan config "extends" must be a string or an array of strings',
    )
  }

  if (section === 'sources') return sourcesDiagnostic(issue, rest)

  if (section === 'skills') {
    return diagError(
      'config-shape-skills',
      'agentplan config "skills" must be an object',
    )
  }

  const [harnessId] = rest

  return harnessId === undefined
    ? diagError(
        'config-shape-harnesses',
        'agentplan config "harnesses" must be an object',
      )
    : diagError(
        'config-shape-harness-value',
        `agentplan config harnesses.${harnessId} must be "enabled" or "disabled"`,
        { source: String(harnessId) },
      )
}

/**
 * Maps read-schema issues to the config diagnostics, in report order: unknown
 * keys, then `extends`, `sources` in key order with each instruction entry in
 * turn, then `skills`, then `harnesses`. A problem with several
 * issues, such as an invalid `extends` list or a settings entry, is reported
 * once.
 */
function configDiagnostics(
  issues: readonly v.BaseIssue<unknown>[],
): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const reported = new Set<string>()
  const ordered = unknownKeysFirst(issues)

  for (const [position, issue] of ordered.entries()) {
    const keys = issueKeys(issue)
    const [section, family, index] = keys

    if (
      section === 'sources' &&
      family === 'instructions' &&
      index !== undefined
    ) {
      const entryKey = `instructions:${index}`

      if (reported.has(entryKey)) continue
      reported.add(entryKey)

      const entryIssues = ordered.slice(position).filter((other) => {
        const [, otherFamily, otherIndex] = issueKeys(other)

        return otherFamily === 'instructions' && otherIndex === index
      })

      diagnostics.push(...instructionEntryDiagnostics(index, entryIssues))
      continue
    }

    // `extends` and each harness-file or settings entry's shape are one rule
    // each, however many of their parts fail. Each unknown key is its own.
    const isEntryShapeIssue =
      section === 'sources' &&
      (family === 'settings' || family === 'harnessFiles') &&
      index !== undefined &&
      !isUnknownKeyIssue(issue)
    const onceKey =
      section === 'extends'
        ? 'extends'
        : isEntryShapeIssue
          ? `${String(family)}:${index}`
          : null

    if (onceKey !== null && reported.has(onceKey)) continue
    if (onceKey !== null) reported.add(onceKey)

    const diagnostic = configDiagnostic(issue)

    if (diagnostic) diagnostics.push(diagnostic)
  }

  return diagnostics
}

/**
 * Reads a parsed agentplan config against the read schema. Returns the typed
 * config when nothing is reported, otherwise null and the diagnostics. Every
 * command applies the same rules, so a key generate rejects is one doctor
 * reports.
 */
function parseUserConfig(value: unknown): {
  config: UserConfig | null
  diagnostics: Diagnostic[]
} {
  const result = v.safeParse(userConfigReadSchema, value)
  const diagnostics = configDiagnostics(result.issues ?? [])

  return {
    config: result.typed && diagnostics.length === 0 ? result.output : null,
    diagnostics,
  }
}

export { parseUserConfig }
