import { expect, test } from 'vitest'
import { assertReleaseGuides } from './release-guides.ts'

test('a release archive that omits one listed guide is rejected', () => {
  expect(() =>
    assertReleaseGuides([
      'package/dist/cli.mjs',
      'package/docs/usage.md',
      'package/docs/instructions.md',
    ]),
  ).toThrow('tarball does not contain package/docs/custom-agents.md')
})
