import * as v from '../vendor/valibot.mjs'

import { jsonRecord, selectedUnion } from '../json-shapes.ts'
import { isRecord } from '../validation.ts'
import { withUpgradeHint } from '../upgrade-from-1x/index.ts'
import { classifyPreferenceKey } from './skill-helpers.ts'

/**
 * The keys a `skills` preference map accepts: `*`, `skillset:<name>`, a path
 * from the project root (any key with `/` or `**`, optionally globbed with `*`
 * and `**`), or a skill name (where `*` globs within the name). Its source is
 * also the JSON Schema pattern.
 */
const skillPreferenceKeyPattern =
  /^(\*|skillset:[a-z0-9-]+|[^\s:]*\/[^\s:]*|[a-z0-9*][a-z0-9*-]*)$/

/** Explicit string states keep config readable and avoid boolean ambiguity. */
const skillStateSchema = v.picklist(['disabled', 'enabled'])

/** The `expected` value of a `file:` preference with no path after the prefix. */
const FILE_PATH_EMPTY = 'a path after file:'

/** The `expected` value of a `file://` URL, which is not a supported path form. */
const FILE_PATH_URL = 'a path, not a file:// URL'

/** The `expected` value of a `file:` preference on a selector or wildcard key. */
const FILE_PIN_SELECTOR = 'a plain skill name for a file: pin'

/** Whether a key has a `<prefix>:` other than `skillset:`, which no skill key form has. */
function hasUnknownPrefix(key: string): boolean {
  return key.includes(':') && !key.startsWith('skillset:')
}

/** The error for a preference key with a prefix other than `skillset:`. */
function unknownPrefixKeyMessage(key: string): string {
  return withUpgradeHint(
    `Skill key "${key}" has the unknown prefix "${key.slice(0, key.indexOf(':') + 1)}"; a skill key is a name, a path from the project root, or skillset:<name>`,
    { kind: 'skill-key', key },
  )
}

/** A `file:<path>` pin to one skill package directory. */
const filePreferenceSchema = v.pipe(
  v.string(),
  v.startsWith('file:'),
  v.rawCheck<string>(({ dataset, addIssue }) => {
    if (!dataset.typed || !dataset.value.startsWith('file:')) return

    const filePath = dataset.value.slice('file:'.length)

    if (!filePath.trim()) {
      addIssue({ expected: FILE_PATH_EMPTY })
    } else if (filePath.startsWith('//')) {
      addIssue({ expected: FILE_PATH_URL })
    }
  }),
  v.description(
    'file: and the path of one skill folder containing SKILL.md. Picks that folder for this skill name, even outside sources.skills, and enables it unless a more specific key disables it.',
  ),
)

/** One preference value: "enabled", "disabled", or a `file:<path>` pin. */
const skillPreferenceValueSchema = selectedUnion(
  [skillStateSchema, filePreferenceSchema],
  (input) =>
    input === 'enabled' || input === 'disabled'
      ? skillStateSchema
      : filePreferenceSchema,
)

/**
 * The `skills` preference map. A `file:` pin may only sit on a plain skill
 * name; that rule is reported at the pinned key after every key and value
 * issue.
 */
const skillPreferencesSchema = v.pipe(
  jsonRecord(
    v.pipe(v.string(), v.regex(skillPreferenceKeyPattern)),
    skillPreferenceValueSchema,
  ),
  v.rawCheck(({ dataset, addIssue }) => {
    const preferences: unknown = dataset.value

    if (!isRecord(preferences)) return

    for (const [key, value] of Object.entries(preferences)) {
      if (typeof value !== 'string' || !value.startsWith('file:')) continue
      if (classifyPreferenceKey(key) === 'name' && !key.includes('*')) continue

      addIssue({
        expected: FILE_PIN_SELECTOR,
        path: [
          { type: 'object', origin: 'value', input: preferences, key, value },
        ],
      })
    }
  }),
  v.description(
    'Which skills are on. A key is a skill name, a path, a path glob, skillset:<name>, or *; the value is "enabled", "disabled", or file:<path>. A skill no key matches is off.',
  ),
)

/** A skill preference value as it appears in the user config. */
type SkillPreferenceValue = v.InferOutput<typeof skillPreferenceValueSchema>

/** A `file:<path>` preference value. */
type FilePreference = `file:${string}`

/** The problems one preference entry can have, in the order they are reported. */
type SkillPreferenceProblem =
  | 'key'
  | 'value'
  | 'file-path-empty'
  | 'file-path-url'
  | 'file-pin-selector'
  | 'unknown-prefix'

/** One problem found in a preference map, tied to the key it belongs to. */
type SkillPreferenceFinding = { key: string; problem: SkillPreferenceProblem }

const problemOrder: readonly SkillPreferenceProblem[] = [
  'unknown-prefix',
  'key',
  'value',
  'file-path-empty',
  'file-path-url',
  'file-pin-selector',
]

function problemOf(issue: v.BaseIssue<unknown>): SkillPreferenceProblem {
  if (issue.path?.[0]?.origin === 'key') {
    return hasUnknownPrefix(String(issue.path[0].key))
      ? 'unknown-prefix'
      : 'key'
  }

  if (issue.expected === FILE_PATH_EMPTY) return 'file-path-empty'
  if (issue.expected === FILE_PATH_URL) return 'file-path-url'
  if (issue.expected === FILE_PIN_SELECTOR) return 'file-pin-selector'

  return 'value'
}

/**
 * Checks a preference map and returns its typed form, or null when `value`
 * is not an object, together with every problem in report order: by key in
 * input order, then in {@link problemOrder}. Each surface words the problems
 * itself.
 */
function checkSkillPreferences(value: unknown): {
  preferences: Record<string, SkillPreferenceValue> | null
  findings: SkillPreferenceFinding[]
} {
  const result = v.safeParse(skillPreferencesSchema, value)

  if (!isRecord(value)) return { preferences: null, findings: [] }

  const keyOrder = Object.keys(value)
  const findings = (result.issues ?? []).map((issue) => ({
    key: String(issue.path?.[0]?.key),
    problem: problemOf(issue),
  }))

  findings.sort(
    (left, right) =>
      keyOrder.indexOf(left.key) - keyOrder.indexOf(right.key) ||
      problemOrder.indexOf(left.problem) - problemOrder.indexOf(right.problem),
  )

  return { preferences: result.typed ? result.output : null, findings }
}

/**
 * The preference problem generation stops at: the first finding in report
 * order whose problem is not the key's form. Generation leaves key forms to
 * doctor, so a `'key'` finding never stops it. Returns undefined when nothing
 * stops generation.
 */
function firstGenerationProblem(
  findings: SkillPreferenceFinding[],
): SkillPreferenceFinding | undefined {
  return findings.find((finding) => finding.problem !== 'key')
}

/**
 * The message for one preference problem, naming its key. Generation throws
 * it, and a base config reports it as an error naming the base.
 */
function skillPreferenceProblemMessage({
  key,
  problem,
}: SkillPreferenceFinding): string {
  if (problem === 'key') {
    return `skills.${key} must be a skill name, a skill path from the project root, a path glob, skillset:name, or *`
  }

  if (problem === 'file-path-empty') {
    return `Invalid file preference for ${key}: \`file:<path>\` must include a non-empty path`
  }

  if (problem === 'file-path-url') {
    return (
      `Invalid file preference for ${key}: \`file://\` URLs are not supported here` +
      `\nNext: use \`file:relative/path\` for project-relative paths or \`file:/absolute/path\` for absolute paths.`
    )
  }

  if (problem === 'unknown-prefix') {
    return unknownPrefixKeyMessage(key)
  }

  if (problem === 'file-pin-selector') {
    return `Invalid file preference for ${key}: \`file:<path>\` can only be used with a plain skill name, not selectors or wildcards`
  }

  return `Invalid skill preference value for ${key}: expected "enabled", "disabled", or "file:<path>"\nNext: use a plain string value like \`"file:./shared/skills/example"\` when pinning one exact skill package.`
}

export {
  checkSkillPreferences,
  firstGenerationProblem,
  hasUnknownPrefix,
  unknownPrefixKeyMessage,
  skillPreferenceKeyPattern,
  skillPreferenceProblemMessage,
  skillPreferencesSchema,
}
export type {
  FilePreference,
  SkillPreferenceFinding,
  SkillPreferenceProblem,
  SkillPreferenceValue,
}
