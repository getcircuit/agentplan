import { expect, test } from 'vitest'

import * as v from './valibot.mjs'

// Guards that the vendored valibot bundle loads under bare node and keeps the
// behavior agentplan's schemas rely on. If a re-vendor breaks either, this
// fails loudly.

test('collects every issue with its path instead of stopping at the first', () => {
  const schema = v.object({
    name: v.string(),
    tags: v.array(v.pipe(v.string(), v.minLength(1))),
  })
  const result = v.safeParse(schema, { name: 1, tags: ['', 'ok', 2] })

  expect(result.success).toBe(false)
  expect(
    result.issues?.map((issue) => issue.path?.map((item) => item.key)),
  ).toEqual([['name'], ['tags', 0], ['tags', 2]])
})

test('a failed validation keeps the output typed, a failed type does not', () => {
  expect(v.safeParse(v.pipe(v.string(), v.minLength(2)), 'a').typed).toBe(true)
  expect(v.safeParse(v.string(), 1).typed).toBe(false)
})

test('a pipe stops before a later schema once an issue exists', () => {
  const schema = v.pipe(
    v.custom<Record<string, unknown>>((input) => typeof input === 'object'),
    v.looseObject({ to: v.string() }),
  )

  expect(v.safeParse(schema, 'x').issues).toHaveLength(1)
})

test('optional defaults fill missing keys', () => {
  const schema = v.object({ args: v.optional(v.array(v.string()), () => []) })

  expect(v.safeParse(schema, {}).output).toEqual({ args: [] })
})
