import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

import { expandHome } from './paths.ts'

test('expandHome expands a leading ~ to the home directory and leaves other paths alone', () => {
  expect(expandHome('~')).toBe(os.homedir())
  expect(expandHome('~/Projects/skills')).toBe(
    path.join(os.homedir(), 'Projects/skills'),
  )
  // Relative, absolute, and `~user` forms are not home shorthand and pass through.
  expect(expandHome('../skills')).toBe('../skills')
  expect(expandHome('/abs/skills')).toBe('/abs/skills')
  expect(expandHome('~user/skills')).toBe('~user/skills')
})
