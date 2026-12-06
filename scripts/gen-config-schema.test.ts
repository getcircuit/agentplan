import { readFileSync } from 'node:fs'

import { expect, test } from 'vitest'

import { renderUserConfigJsonSchema, SCHEMA_PATH } from './gen-config-schema.ts'

test('the checked-in editor schema matches the valibot user config schema', () => {
  const checkedIn: unknown = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'))

  expect(
    checkedIn,
    'src/user-config.schema.json is out of date; run `yarn gen:config-schema`.',
  ).toEqual(renderUserConfigJsonSchema())
})
