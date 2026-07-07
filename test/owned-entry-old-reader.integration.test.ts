import { expect, test } from 'vitest'

import {
  isContainedRelativePath,
  serializeOwnedEntryRecord,
} from '../src/artifacts/ledger.ts'

/**
 * Old-reader compatibility (design-04 test matrix row).
 *
 * The owned-entry ledger record is additive under `schemaVersion` 1 with no
 * bump, so an OLDER agentplan checkout — whose parser predates this branch and
 * knows only `file` and `symlink` kinds — will read a lock a newer checkout
 * migrated to per-entry ownership. The cross-version invariant (docs/lifecycle.md
 * and design-04) is degrade-to-preserve: the old reader must DROP the unknown
 * record harmlessly, resolve those targets as user-owned, and never corrupt or
 * hard-fail on the lock.
 *
 * This test drives the old reader directly. `parsePreChangeArtifacts` below is a
 * byte-faithful reproduction of `parseOwnedArtifacts` exactly as it exists on
 * `main` before this branch (verified against `git show main:src/artifacts/
 * ledger.ts`): the `file` and `symlink` branches only, with no `owned-entries`
 * branch. If `main`'s parser changes, this reproduction is the thing to update.
 */

type PreChangeOwnedArtifact =
  | { id: string; path: string; kind: 'file'; contentHash: string }
  | { id: string; path: string; kind: 'symlink'; linkTarget: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The pre-change (main) parser: only `file` and `symlink` kinds are known. */
function parsePreChangeArtifacts(value: unknown): PreChangeOwnedArtifact[] {
  if (!Array.isArray(value)) return []
  const entries: PreChangeOwnedArtifact[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const record = entry
    if (typeof record.id !== 'string') continue
    if (typeof record.path !== 'string') continue
    if (!isContainedRelativePath(record.path)) continue
    if (record.kind === 'file' && typeof record.contentHash === 'string') {
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'file',
        contentHash: record.contentHash,
      })
    } else if (
      record.kind === 'symlink' &&
      typeof record.linkTarget === 'string'
    ) {
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'symlink',
        linkTarget: record.linkTarget,
      })
    }
  }
  return entries
}

test('the pre-change parser drops owned-entry records without hard-failing', () => {
  const migratedLockArtifacts = [
    {
      id: 'instructions:claudeCode',
      path: 'CLAUDE.md',
      kind: 'file',
      contentHash: 'aaa',
    },
    serializeOwnedEntryRecord({
      id: 'mcp-entries:opencode',
      path: 'opencode.json',
      entries: { linear: 'hash-linear', github: 'hash-github' },
    }),
    serializeOwnedEntryRecord({
      id: 'mcp-entries:gemini',
      path: '.gemini/settings.json',
      entries: { linear: 'hash-linear' },
    }),
  ]

  const parsed = parsePreChangeArtifacts(migratedLockArtifacts)

  // Degrade-to-preserve: the two owned-entry records carry no authority for the
  // old reader, so it owns neither opencode.json nor .gemini/settings.json and
  // will leave both user-owned. Only the whole-file record survives.
  expect(parsed).toEqual([
    {
      id: 'instructions:claudeCode',
      path: 'CLAUDE.md',
      kind: 'file',
      contentHash: 'aaa',
    },
  ])
})

test('the pre-change parser preserves file and symlink records beside dropped owned-entry records', () => {
  const parsed = parsePreChangeArtifacts([
    serializeOwnedEntryRecord({
      id: 'mcp-entries:opencode',
      path: 'opencode.json',
      entries: { linear: 'hash-linear' },
    }),
    {
      id: 'skill:example',
      path: '.agents/skills/example',
      kind: 'symlink',
      linkTarget: '../../source/example',
    },
  ])

  // The unknown kind is skipped in place; the symlink record beside it is
  // untouched, so the old reader keeps managing its own artifacts normally.
  expect(parsed).toEqual([
    {
      id: 'skill:example',
      path: '.agents/skills/example',
      kind: 'symlink',
      linkTarget: '../../source/example',
    },
  ])
})
