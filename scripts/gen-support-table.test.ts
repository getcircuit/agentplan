import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, test } from 'vitest'
import { markedBlock, renderSupportTable } from './gen-support-table.ts'

const README_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'README.md',
)

test('README support-table matches the registry-rendered table', () => {
  const readme = readFileSync(README_PATH, 'utf8')
  const block = markedBlock(readme)

  // A missing marker means the block was hand-removed; surface that distinctly
  // from a drifted table so the fix is obvious.
  expect(
    block,
    'README support-table markers are missing; run `yarn gen:support-table`.',
  ).not.toBeNull()

  expect(
    block,
    'README support-table is out of date; run `yarn gen:support-table`.',
  ).toBe(renderSupportTable())
})
