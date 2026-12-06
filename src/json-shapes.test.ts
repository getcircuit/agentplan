import { expect, test } from 'vitest'

import * as v from './vendor/valibot.mjs'
import {
  closedObject,
  isUnknownKeyIssue,
  issueKeys,
  jsonRecord,
  selectedUnion,
  unknownKeysFirst,
} from './json-shapes.ts'

test('a closed object reports every unknown key, including constructor, and stays typed', () => {
  const schema = closedObject({ name: v.string() })
  const result = v.safeParse(schema, {
    name: 'a',
    extra: 1,
    constructor: 2,
  })

  expect(result.typed).toBe(true)
  expect(result.issues?.map((issue) => issueKeys(issue))).toEqual([
    ['extra'],
    ['constructor'],
  ])
  expect(result.issues?.every(isUnknownKeyIssue)).toBe(true)
})

test('an array is not a JSON object', () => {
  expect(v.safeParse(closedObject({}), []).success).toBe(false)
  expect(v.safeParse(jsonRecord(v.string(), v.string()), []).success).toBe(
    false,
  )
})

test('a record keeps keys that valibot records skip', () => {
  const result = v.safeParse(jsonRecord(v.string(), v.string()), {
    constructor: 'a',
    prototype: 'b',
  })

  expect(result.output).toEqual({ constructor: 'a', prototype: 'b' })
})

test('a selected union reports the issues of the option chosen for the input', () => {
  const list = v.array(v.string())
  const schema = selectedUnion([v.string(), list], (input) =>
    typeof input === 'string' ? v.string() : list,
  )
  const result = v.safeParse(schema, ['ok', 1])

  expect(result.issues?.map((issue) => issueKeys(issue))).toEqual([[1]])
  expect(v.safeParse(schema, 'ok').success).toBe(true)
})

test('unknown keys move before the other issues of their object only', () => {
  const schema = closedObject({
    first: v.string(),
    nested: closedObject({ inner: v.string() }),
  })
  const result = v.safeParse(schema, {
    first: 1,
    nested: { inner: 2, stray: true },
    top: true,
  })

  expect(
    unknownKeysFirst(result.issues ?? []).map((issue) => issueKeys(issue)),
  ).toEqual([['top'], ['first'], ['nested', 'stray'], ['nested', 'inner']])
})
