import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

import { expandHome, resolveUserPath } from './paths.ts'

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

test('resolveUserPath expands ~, resolves relative paths against rootDir, and leaves absolute paths unchanged', () => {
  const rootDir = '/workspace/root'

  expect(resolveUserPath(rootDir, '~')).toBe(os.homedir())
  expect(resolveUserPath(rootDir, '~/x/y')).toBe(path.join(os.homedir(), 'x/y'))
  expect(resolveUserPath(rootDir, 'relative/path.md')).toBe(
    path.resolve(rootDir, 'relative/path.md'),
  )
  expect(resolveUserPath(rootDir, '/abs/path.md')).toBe('/abs/path.md')
})
