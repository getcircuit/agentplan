/**
 * Generates `src/user-config.schema.json`, the static part of the
 * `agentplan.schema.json` editors use, FROM the valibot user config schema, so
 * the editor schema cannot drift from the runtime checks. Generation merges in
 * the skill autocomplete it discovers; everything else comes from this file.
 *
 * The conversion runs here, at development time, so the CLI ships the result
 * as data and needs neither the converter nor any other runtime dependency.
 * Checks that only run in code (cross-field rules, transforms) are left out of
 * the conversion; the schema states each one's JSON Schema form as metadata.
 *
 * Two modes:
 *   - `--write` rewrites the file (`yarn gen:config-schema`).
 *   - `--check` exits nonzero when the file differs from the render. The
 *     colocated test enforces the same equality inside `yarn check`.
 *
 * Node-runnable dev script (mirrors scripts/gen-support-table.ts).
 */

import { isDeepStrictEqual } from 'node:util'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { toJsonSchema } from '@valibot/to-json-schema'

import { userConfigEditorSchema } from '../src/user-config-contract.ts'

const SCHEMA_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'user-config.schema.json',
)

/**
 * True for the keywords the converter writes that constrain nothing:
 * `required: []` on every object, `type: "string"` beside an enum of strings,
 * and `type: "string"` on a map's `propertyNames`, since JSON keys are strings.
 */
function isNoOpKeyword(
  key: string,
  value: unknown,
  schema: Record<string, unknown>,
  isPropertyNames: boolean,
): boolean {
  if (key === 'required') return Array.isArray(value) && value.length === 0
  if (key !== 'type' || value !== 'string') return false

  return (
    isPropertyNames ||
    (Array.isArray(schema.enum) &&
      schema.enum.every((option) => typeof option === 'string'))
  )
}

/**
 * Drops {@link isNoOpKeyword} keywords at every depth, and a `propertyNames`
 * left with no keyword.
 */
function withoutNoOpKeywords(value: unknown, isPropertyNames = false): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => withoutNoOpKeywords(item))
  }
  if (value === null || typeof value !== 'object') return value

  const schema = Object.fromEntries(Object.entries(value))

  return Object.fromEntries(
    Object.entries(schema)
      .filter(
        ([key, entry]) => !isNoOpKeyword(key, entry, schema, isPropertyNames),
      )
      .map(([key, entry]) => [
        key,
        withoutNoOpKeywords(entry, key === 'propertyNames'),
      ])
      .filter(
        ([key, entry]) =>
          !(key === 'propertyNames' && isDeepStrictEqual(entry, {})),
      ),
  )
}

/** Renders the static editor schema of `agentplan.jsonc`. */
function renderUserConfigJsonSchema(): unknown {
  const { $schema, ...schema } = toJsonSchema(userConfigEditorSchema, {
    target: 'draft-2020-12',
    // Convert each pipeline from its last schema, which skips the plain-object
    // check every object and map starts with.
    typeMode: 'output',
    ignoreActions: ['check', 'raw_check', 'transform'],
    // A selected union's options cannot overlap, so exactly one matches.
    overrideSchema({ valibotSchema, jsonSchema }) {
      if (!('exclusiveOptions' in valibotSchema) || !jsonSchema.anyOf) {
        return undefined
      }

      const { anyOf, ...rest } = jsonSchema

      return { ...rest, oneOf: anyOf }
    },
  })

  return withoutNoOpKeywords({ $schema, ...schema })
}

function writeSchema(): void {
  writeFileSync(
    SCHEMA_PATH,
    `${JSON.stringify(renderUserConfigJsonSchema(), null, 2)}\n`,
  )
  process.stdout.write('Wrote src/user-config.schema.json\n')
}

function checkSchema(): void {
  const current: unknown = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'))

  if (!isDeepStrictEqual(current, renderUserConfigJsonSchema())) {
    process.stderr.write(
      'src/user-config.schema.json is out of date; run `yarn gen:config-schema`.\n',
    )
    process.exitCode = 1
    return
  }

  process.stdout.write('src/user-config.schema.json is up to date.\n')
}

function main(): void {
  const mode = process.argv[2]
  if (mode === '--write') return writeSchema()
  if (mode === '--check') return checkSchema()
  throw new Error('usage: node scripts/gen-config-schema.ts --write|--check')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main()
}

export { renderUserConfigJsonSchema, SCHEMA_PATH }
