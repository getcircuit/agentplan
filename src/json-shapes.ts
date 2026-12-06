import * as v from './vendor/valibot.mjs'

import { isRecord } from './validation.ts'

/**
 * The `expected` value an unknown-key issue carries. Mappers recognize the
 * issue by this value and never by its message.
 */
const UNKNOWN_KEY = 'a declared key'

/**
 * A JSON object value: not null and not an array. valibot's object and record
 * schemas accept arrays, so every agentplan object shape checks this first and
 * reports an array the same way as any other non-object.
 */
const jsonObjectValue = v.custom<Record<string, unknown>>(isRecord)

/** {@link jsonObjectValue} with the message a surface reports for a non-object. */
function jsonObjectWith(message: string | undefined) {
  return message === undefined
    ? jsonObjectValue
    : v.custom<Record<string, unknown>>(isRecord, message)
}

/**
 * Builds the schema for a JSON object that accepts keys it does not declare.
 * The output keeps those keys, so a caller that reads them later still can.
 * `entries` is exposed so callers can list the declared keys.
 */
function openObject<const TEntries extends v.ObjectEntries>(entries: TEntries) {
  return Object.assign(v.pipe(jsonObjectValue, v.looseObject(entries)), {
    entries,
  })
}

/** The rule unknown-key issues are raised under: a validation, not a type check. */
const unknownKeyRule = v.rawCheck(() => {})

/**
 * Builds the schema for a JSON object that rejects keys it does not declare.
 *
 * Every unknown key becomes its own issue, in input order, tagged with
 * {@link UNKNOWN_KEY}. The issue is a validation issue rather than a type
 * issue, so the parse stays typed and a mapper can report each unknown key by
 * name. The issues follow the issues of
 * the declared entries; a mapper that reports unknown keys first reorders them.
 * Keys are read from the input itself, because valibot's object output leaves
 * out `constructor` and `prototype`. The metadata carries the same rule into
 * the generated JSON Schema, and `entries` is exposed so callers can list the
 * declared keys.
 */
function closedObject<const TEntries extends v.ObjectEntries>(
  entries: TEntries,
  notObjectMessage?: string,
) {
  const schema = v.pipe(
    jsonObjectWith(notObjectMessage),
    v.looseObject(entries),
    v.metadata({ additionalProperties: false }),
  )

  return {
    ...schema,
    entries,
    '~run'(
      dataset: v.UnknownDataset,
      config: v.Config<v.BaseIssue<unknown>>,
    ): ReturnType<(typeof schema)['~run']> {
      const input = dataset.value
      const result = schema['~run'](dataset, config)

      if (!isRecord(input)) return result

      for (const key of Object.keys(input)) {
        if (Object.prototype.hasOwnProperty.call(entries, key)) continue

        v._addIssue(unknownKeyRule, 'key', result, config, {
          input: key,
          expected: UNKNOWN_KEY,
          received: JSON.stringify(key),
          path: [
            { type: 'object', origin: 'key', input, key, value: input[key] },
          ],
        })
      }

      return result
    },
  }
}

/**
 * Builds the schema for a JSON object used as a map: every key is checked by
 * `key` and every value by `value`, in input order, and every issue is kept.
 *
 * valibot's record skips the keys `constructor`, `prototype`, and `__proto__`,
 * which are legitimate skill, server, and variable names, so this checks every
 * own key and defines each output property directly. The JSON Schema is the
 * record's.
 */
function jsonRecord<
  const TKey extends v.BaseSchema<string, string, v.BaseIssue<unknown>>,
  const TValue extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>,
>(key: TKey, value: TValue, notObjectMessage?: string) {
  const guard = jsonObjectWith(notObjectMessage)
  const schema = v.pipe(guard, v.record(key, value))

  return {
    ...schema,
    '~run'(
      dataset: v.UnknownDataset,
      config: v.Config<v.BaseIssue<unknown>>,
    ): ReturnType<(typeof schema)['~run']> {
      const input = dataset.value

      if (!isRecord(input)) return schema['~run'](dataset, config)

      const output: Record<string, unknown> = {}
      const issues: v.BaseIssue<unknown>[] = []
      let typed = true

      for (const entryKey of Object.keys(input)) {
        const entryValue = input[entryKey]
        const keyResult = key['~run']({ value: entryKey }, config)
        const valueResult = value['~run']({ value: entryValue }, config)
        const item = {
          type: 'object',
          input,
          key: entryKey,
          value: entryValue,
        } as const

        for (const issue of keyResult.issues ?? []) {
          issues.push({ ...issue, path: [{ ...item, origin: 'key' }] })
        }

        for (const issue of valueResult.issues ?? []) {
          issues.push({
            ...issue,
            path: [{ ...item, origin: 'value' }, ...(issue.path ?? [])],
          })
        }

        if (!keyResult.typed || !valueResult.typed) typed = false

        Object.defineProperty(output, entryKey, {
          value: valueResult.value,
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }

      // Every value in `output` came out of `value`'s own run and every key was
      // checked by `key`, so this is the record's output dataset by construction.
      const [firstIssue, ...otherIssues] = issues

      return (
        firstIssue === undefined
          ? { typed: true, value: output }
          : { typed, value: output, issues: [firstIssue, ...otherIssues] }
      ) as ReturnType<(typeof schema)['~run']>
    },
  }
}

/**
 * Builds a union whose input is checked against the one option `select` picks,
 * instead of against every option.
 *
 * At runtime a failed input reports the issues of the option written for it,
 * with their full paths, rather than one union issue that hides them. `select`
 * must pick the option any valid input belongs to, so the options must not
 * overlap and must be told apart by something `select` can read, such as the
 * input's JSON type. Because they cannot overlap, the generated JSON Schema
 * states the options as `oneOf`. `select` may also return a schema that never
 * succeeds, to report an input that fits no option in its own words; such a
 * schema is not part of the JSON Schema.
 */
function selectedUnion<const TOptions extends v.UnionOptions>(
  options: TOptions,
  select: (
    input: unknown,
  ) => TOptions[number] | v.BaseSchema<unknown, never, v.BaseIssue<unknown>>,
) {
  const union = v.union(options)

  return {
    ...union,
    exclusiveOptions: true as const,
    '~run'(
      dataset: v.UnknownDataset,
      config: v.Config<v.BaseIssue<unknown>>,
    ): v.OutputDataset<v.InferOutput<TOptions[number]>, v.BaseIssue<unknown>> {
      return select(dataset.value)['~run'](dataset, config)
    },
  }
}

/** True when the issue reports a key a closed object does not declare. */
function isUnknownKeyIssue(issue: v.BaseIssue<unknown>): boolean {
  return issue.expected === UNKNOWN_KEY
}

/**
 * The keys and array indexes an issue points at, outermost first. An empty
 * list means the issue is about the value that was parsed.
 */
function issueKeys(issue: v.BaseIssue<unknown>): Array<string | number> {
  const keys: Array<string | number> = []

  for (const item of issue.path ?? []) {
    if (typeof item.key === 'string' || typeof item.key === 'number') {
      keys.push(item.key)
    }
  }

  return keys
}

/** True when `keys` starts with every key of `prefix`, in order. */
function startsWithKeys(
  keys: Array<string | number>,
  prefix: Array<string | number>,
): boolean {
  return prefix.every((key, index) => keys[index] === key)
}

/**
 * Reorders issues so each object's unknown keys come before every other issue
 * about that object or anything inside it, keeping all other order. A closed
 * object reports its unknown keys after its entries; agentplan reports them
 * first.
 */
function unknownKeysFirst<TIssue extends v.BaseIssue<unknown>>(
  issues: readonly TIssue[],
): TIssue[] {
  const ordered: TIssue[] = []

  for (const issue of issues) {
    if (!isUnknownKeyIssue(issue)) {
      ordered.push(issue)
      continue
    }

    const objectKeys = issueKeys(issue).slice(0, -1)
    const firstInObject = ordered.findIndex((other) => {
      const otherKeys = issueKeys(other)
      const isSiblingUnknownKey =
        isUnknownKeyIssue(other) && otherKeys.length - 1 === objectKeys.length

      return startsWithKeys(otherKeys, objectKeys) && !isSiblingUnknownKey
    })

    if (firstInObject === -1) {
      ordered.push(issue)
    } else {
      ordered.splice(firstInObject, 0, issue)
    }
  }

  return ordered
}

export {
  closedObject,
  isUnknownKeyIssue,
  issueKeys,
  jsonObjectValue,
  jsonRecord,
  openObject,
  selectedUnion,
  unknownKeysFirst,
}
