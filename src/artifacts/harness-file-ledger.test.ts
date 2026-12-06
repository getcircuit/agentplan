import { expect, test } from 'vitest'

import { deriveHarnessFileLedger } from './harness-file-ledger.ts'
import type { HarnessFileArtifact } from './harness-file-ledger.ts'

/** A harness-file record with sensible defaults for the field under test. */
function record(
  overrides: Partial<HarnessFileArtifact> & { path: string },
): HarnessFileArtifact {
  return {
    id: `native:${overrides.path}`,
    kind: 'harness-file',
    contentHash: 'hash',
    executable: false,
    ...overrides,
  }
}

test('a user squatter at a fresh path records nothing (squatter protection)', () => {
  const desired = record({ path: '.cursor/sandbox.json' })
  const next = deriveHarnessFileLedger({
    prior: [],
    desired: [desired],
    writeOutcomes: [{ path: '.cursor/sandbox.json', result: 'declined' }],
    removalOutcomes: [],
  })
  expect(next).toEqual([])
})

test('a fresh applied write records the desired proof', () => {
  const desired = record({ path: '.claude/statusline.sh', contentHash: 'abc' })
  const next = deriveHarnessFileLedger({
    prior: [],
    desired: [desired],
    writeOutcomes: [{ path: '.claude/statusline.sh', result: 'applied' }],
    removalOutcomes: [],
  })
  expect(next).toEqual([desired])
})

test('a fresh unchanged write (bytes already on disk from this run) records the desired proof', () => {
  const desired = record({ path: '.vscode/settings.json' })
  const next = deriveHarnessFileLedger({
    prior: [],
    desired: [desired],
    writeOutcomes: [{ path: '.vscode/settings.json', result: 'unchanged' }],
    removalOutcomes: [],
  })
  expect(next).toEqual([desired])
})

test('an owned file re-applied records the updated proof, replacing the prior', () => {
  const prior = record({ path: '.cursor/sandbox.json', contentHash: 'old' })
  const desired = record({ path: '.cursor/sandbox.json', contentHash: 'new' })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [desired],
    writeOutcomes: [{ path: '.cursor/sandbox.json', result: 'applied' }],
    removalOutcomes: [],
  })
  expect(next).toEqual([desired])
})

test('an owned file that is unchanged this run keeps the desired proof', () => {
  const prior = record({ path: '.cursor/sandbox.json', contentHash: 'same' })
  const desired = record({ path: '.cursor/sandbox.json', contentHash: 'same' })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [desired],
    writeOutcomes: [{ path: '.cursor/sandbox.json', result: 'unchanged' }],
    removalOutcomes: [],
  })
  expect(next).toEqual([desired])
})

test('a user edit on a managed harness file keeps its ledger record so it stays visible', () => {
  // Write declined on drift: the on-disk bytes no longer match the recorded
  // proof, so the write was refused. The prior record is RETAINED (not the
  // unproven desired proof) so doctor and future runs still see it.
  const prior = record({
    path: '.cursor/sandbox.json',
    contentHash: 'recorded',
  })
  const desired = record({
    path: '.cursor/sandbox.json',
    contentHash: 'wanted',
  })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [desired],
    writeOutcomes: [{ path: '.cursor/sandbox.json', result: 'declined' }],
    removalOutcomes: [],
  })
  expect(next).toEqual([prior])
})

test('a removal that applied drops the record', () => {
  const prior = record({ path: '.cursor/sandbox.json' })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [],
    writeOutcomes: [],
    removalOutcomes: [{ path: '.cursor/sandbox.json', result: 'applied' }],
  })
  expect(next).toEqual([])
})

test('a removal that found nothing (missing) drops the record', () => {
  const prior = record({ path: '.cursor/sandbox.json' })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [],
    writeOutcomes: [],
    removalOutcomes: [{ path: '.cursor/sandbox.json', result: 'missing' }],
  })
  expect(next).toEqual([])
})

test('a declined removal (user edited the file we were about to orphan) retains the prior record', () => {
  const prior = record({ path: '.cursor/sandbox.json' })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [],
    writeOutcomes: [],
    removalOutcomes: [{ path: '.cursor/sandbox.json', result: 'declined' }],
  })
  expect(next).toEqual([prior])
})

test('an exec-bit-only flip is captured: the applied write records executable:true', () => {
  const prior = record({ path: '.claude/statusline.sh', executable: false })
  const desired = record({ path: '.claude/statusline.sh', executable: true })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [desired],
    writeOutcomes: [{ path: '.claude/statusline.sh', result: 'applied' }],
    removalOutcomes: [],
  })
  expect(next).toEqual([desired])
  expect(next[0].executable).toBe(true)
})

test('a prior record with no outcome at all is retained (nothing touched it)', () => {
  // Caller-contract behavior: an absent outcome means the file was never part
  // of this run's plan, so its claim stands unchanged rather than being dropped.
  const prior = record({ path: '.cursor/sandbox.json' })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [],
    writeOutcomes: [],
    removalOutcomes: [],
  })
  expect(next).toEqual([prior])
})

test('the emitted ledger is sorted by path regardless of input order', () => {
  const zed = record({ path: 'z.json' })
  const alpha = record({ path: 'a.json' })
  const next = deriveHarnessFileLedger({
    prior: [],
    desired: [zed, alpha],
    writeOutcomes: [
      { path: 'z.json', result: 'applied' },
      { path: 'a.json', result: 'applied' },
    ],
    removalOutcomes: [],
  })
  expect(next.map((r) => r.path)).toEqual(['a.json', 'z.json'])
})

test('a desired write over a prior path with no outcome retains the prior, does not adopt the unproven desired', () => {
  // The write never ran (no outcome), so its proof is unproven. The prior claim
  // stands; we must not record the desired hash we cannot vouch for.
  const prior = record({
    path: '.cursor/sandbox.json',
    contentHash: 'recorded',
  })
  const desired = record({
    path: '.cursor/sandbox.json',
    contentHash: 'wanted',
  })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [desired],
    writeOutcomes: [],
    removalOutcomes: [],
  })
  expect(next).toEqual([prior])
})

test('a desired write reporting missing over a prior path retains the prior (never adopts the unproven desired)', () => {
  const prior = record({
    path: '.cursor/sandbox.json',
    contentHash: 'recorded',
  })
  const desired = record({
    path: '.cursor/sandbox.json',
    contentHash: 'wanted',
  })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [desired],
    writeOutcomes: [{ path: '.cursor/sandbox.json', result: 'missing' }],
    removalOutcomes: [],
  })
  expect(next).toEqual([prior])
})

test('a removal reporting unchanged (neither applied nor missing) retains the prior record', () => {
  const prior = record({ path: '.cursor/sandbox.json' })
  const next = deriveHarnessFileLedger({
    prior: [prior],
    desired: [],
    writeOutcomes: [],
    removalOutcomes: [{ path: '.cursor/sandbox.json', result: 'unchanged' }],
  })
  expect(next).toEqual([prior])
})

test('a fresh desired write with no outcome records nothing (does not adopt the unproven desired)', () => {
  const desired = record({ path: '.cursor/sandbox.json' })
  const next = deriveHarnessFileLedger({
    prior: [],
    desired: [desired],
    writeOutcomes: [],
    removalOutcomes: [],
  })
  expect(next).toEqual([])
})

test('a duplicate path within writeOutcomes throws, naming the path and list', () => {
  expect(() =>
    deriveHarnessFileLedger({
      prior: [],
      desired: [record({ path: '.cursor/sandbox.json' })],
      writeOutcomes: [
        { path: '.cursor/sandbox.json', result: 'declined' },
        { path: '.cursor/sandbox.json', result: 'applied' },
      ],
      removalOutcomes: [],
    }),
  ).toThrow(
    'duplicate harness-file path in writeOutcomes: .cursor/sandbox.json',
  )
})

test('a duplicate path within desired throws, naming the path and list', () => {
  expect(() =>
    deriveHarnessFileLedger({
      prior: [],
      desired: [
        record({ path: '.cursor/sandbox.json', contentHash: 'a' }),
        record({ path: '.cursor/sandbox.json', contentHash: 'b' }),
      ],
      writeOutcomes: [{ path: '.cursor/sandbox.json', result: 'applied' }],
      removalOutcomes: [],
    }),
  ).toThrow('duplicate harness-file path in desired: .cursor/sandbox.json')
})

test('mixed writes and removals in one run each follow their own row', () => {
  const written = record({ path: '.claude/statusline.sh', contentHash: 'new' })
  const squatter = record({ path: '.cursor/sandbox.json' })
  const removedPrior = record({ path: '.vscode/settings.json' })
  const retainedPrior = record({ path: '.claude/output-styles/x.md' })

  const next = deriveHarnessFileLedger({
    prior: [removedPrior, retainedPrior],
    desired: [written, squatter],
    writeOutcomes: [
      { path: '.claude/statusline.sh', result: 'applied' },
      { path: '.cursor/sandbox.json', result: 'declined' },
    ],
    removalOutcomes: [
      { path: '.vscode/settings.json', result: 'applied' },
      { path: '.claude/output-styles/x.md', result: 'declined' },
    ],
  })

  // statusline recorded, squatter unclaimed, vscode dropped, output-style retained.
  expect(next).toEqual([retainedPrior, written])
})
