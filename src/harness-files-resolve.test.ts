import { expect, test } from 'vitest'

import type { HarnessFileEntry } from './harness-files-resolve.ts'
import { resolveHarnessFiles } from './harness-files-resolve.ts'

test('a downstream entry repoints an inherited destination (cross-layer, last wins)', () => {
  const entries: HarnessFileEntry[] = [
    { to: '.claude/statusline.sh', from: 'base/statusline.sh', layer: 'base' },
    { to: '.claude/statusline.sh', from: 'ci/statusline.sh', layer: 'self' },
  ]

  const { effective, diagnostics } = resolveHarnessFiles(entries)

  expect(effective).toEqual([
    { from: 'ci/statusline.sh', to: '.claude/statusline.sh' },
  ])
  expect(diagnostics).toEqual([])
})

test('a drop tombstone suppresses an inherited destination with no diagnostic', () => {
  const entries: HarnessFileEntry[] = [
    { to: '.cursor/sandbox.json', from: 'base/sandbox.json', layer: 'base' },
    { to: '.cursor/sandbox.json', drop: true, layer: 'self' },
  ]

  const { effective, diagnostics } = resolveHarnessFiles(entries)

  expect(effective).toEqual([])
  expect(diagnostics).toEqual([])
})

test('a drop followed by a later re-declare materializes the re-declared source (fold order)', () => {
  // base sets X, middle drops X, self re-adds X — order decides, so the
  // re-added source survives.
  const entries: HarnessFileEntry[] = [
    { to: '.claude/x.sh', from: 'base/x.sh', layer: 'base' },
    { to: '.claude/x.sh', drop: true, layer: 'middle' },
    { to: '.claude/x.sh', from: 'self/x.sh', layer: 'self' },
  ]

  const { effective, diagnostics } = resolveHarnessFiles(entries)

  expect(effective).toEqual([{ from: 'self/x.sh', to: '.claude/x.sh' }])
  expect(diagnostics).toEqual([])
})

test('a same-layer duplicate destination is a config error; the first binding stands', () => {
  const entries: HarnessFileEntry[] = [
    { to: '.claude/x.sh', from: 'a.sh', layer: 'self' },
    { to: '.claude/x.sh', from: 'b.sh', layer: 'self' },
  ]

  const { effective, diagnostics } = resolveHarnessFiles(entries)

  expect(effective).toEqual([{ from: 'a.sh', to: '.claude/x.sh' }])
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'error',
    code: 'harness-file-duplicate-to',
    source: '.claude/x.sh',
  })
})

test('the same destination across different layers is a legal override, not an error', () => {
  const entries: HarnessFileEntry[] = [
    { to: '.claude/x.sh', from: 'a.sh', layer: 'base' },
    { to: '.claude/x.sh', from: 'b.sh', layer: 'self' },
  ]

  const { effective, diagnostics } = resolveHarnessFiles(entries)

  expect(effective).toEqual([{ from: 'b.sh', to: '.claude/x.sh' }])
  expect(diagnostics).toEqual([])
})

test('a tombstone matching no live binding warns and does nothing', () => {
  const entries: HarnessFileEntry[] = [
    { to: '.claude/never-declared.sh', drop: true, layer: 'self' },
  ]

  const { effective, diagnostics } = resolveHarnessFiles(entries)

  expect(effective).toEqual([])
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'warning',
    code: 'harness-file-drop-no-match',
    source: '.claude/never-declared.sh',
  })
})

test('an entry with both from and drop is a structural error and binds nothing', () => {
  const entries: HarnessFileEntry[] = [
    { to: '.claude/x.sh', from: 'a.sh', drop: true, layer: 'self' },
  ]

  const { effective, diagnostics } = resolveHarnessFiles(entries)

  expect(effective).toEqual([])
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'error',
    code: 'harness-file-entry-shape',
    source: '.claude/x.sh',
  })
})

test('an entry with neither from nor drop is a structural error and binds nothing', () => {
  const entries: HarnessFileEntry[] = [{ to: '.claude/x.sh', layer: 'self' }]

  const { effective, diagnostics } = resolveHarnessFiles(entries)

  expect(effective).toEqual([])
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'error',
    code: 'harness-file-entry-shape',
    source: '.claude/x.sh',
  })
})

test('multiple extends bases fold in array order, then self last', () => {
  // base1 sets X, base2 repoints X and sets Y, self repoints Y — later layers
  // win destination-by-destination.
  const entries: HarnessFileEntry[] = [
    { to: '.claude/x.sh', from: 'base1/x.sh', layer: 'base1' },
    { to: '.claude/x.sh', from: 'base2/x.sh', layer: 'base2' },
    { to: '.claude/y.sh', from: 'base2/y.sh', layer: 'base2' },
    { to: '.claude/y.sh', from: 'self/y.sh', layer: 'self' },
  ]

  const { effective, diagnostics } = resolveHarnessFiles(entries)

  expect(effective).toEqual([
    { from: 'base2/x.sh', to: '.claude/x.sh' },
    { from: 'self/y.sh', to: '.claude/y.sh' },
  ])
  expect(diagnostics).toEqual([])
})
