import { expect, test } from 'vitest'

import { mcpSurfaces } from '../agents/index.ts'
import {
  mcpLedgerId,
  mcpOwnedEntriesLedgerId,
  readUnifiedMcpOwnership,
} from './targets.ts'

// Every MCP surface owns its server entries inside a user-owned native config
// file (design-04): opencode, Gemini, Codex, Claude Code, Cursor, Junie, and
// Copilot are all owned-entry. This module keeps only the lock-ledger identity
// helpers and the previous-ownership reader that recovers a lock's whole-file
// MCP claims — which now only exist for surfaces retired from the registry (an
// old version wrote them and the surface no longer exists), scheduled for
// lock-owned cleanup. A record for a still-registered owned-entry surface is
// excluded here; the owned-entry migration owns it (splitting it into a
// removable orphan would delete the user's file). The preserve/adopt/update/
// remove semantics the old whole-file plan covered live per entry in
// test/owned-entry-*.integration.test.ts.

test('readUnifiedMcpOwnership reads a unified-only lock', () => {
  // Whole-file `mcp:<id>` records are only read back for surface ids that are
  // NOT registered owned-entry surfaces — i.e. surfaces retired from the
  // registry. Records for live surfaces (cursor here) are excluded so the
  // owned-entry migration can own them (splitting one into a removable orphan
  // would delete the user's file).
  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: [
      {
        id: 'instructions:claudeCode',
        path: 'CLAUDE.md',
        kind: 'file',
        contentHash: 'aaa',
      },
      {
        id: 'mcp:cursor',
        path: '.cursor/mcp.json',
        kind: 'file',
        contentHash: 'cx',
      },
      {
        id: 'mcp:retiredA',
        path: 'retired-a.json',
        kind: 'file',
        contentHash: 'ra',
      },
      {
        id: 'mcp:retiredB',
        path: 'retired-b.json',
        kind: 'file',
        contentHash: 'rb',
      },
    ],
  })

  expect(records).toEqual([
    { targetId: 'retiredA', artifactPath: 'retired-a.json', contentHash: 'ra' },
    { targetId: 'retiredB', artifactPath: 'retired-b.json', contentHash: 'rb' },
  ])
})

test('readUnifiedMcpOwnership migrates a legacy-only lock', () => {
  // Same exclusion rule for the legacy `mcp.targets[]` shape: a live surface
  // (claudeCode) is filtered out, a retired one is read back.
  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: [],
    mcp: {
      targets: [
        {
          targetId: 'retiredA',
          artifactPath: 'retired-a.json',
          contentHash: 'ra',
        },
        {
          targetId: 'claudeCode',
          artifactPath: '.mcp.json',
          contentHash: 'cc',
        },
      ],
    },
  })

  expect(records).toEqual([
    { targetId: 'retiredA', artifactPath: 'retired-a.json', contentHash: 'ra' },
  ])
})

test('readUnifiedMcpOwnership unions a mixed lock without dropping either half', () => {
  // One retired surface migrated to the unified ledger, the other still only
  // legacy: a partially-migrated lock must keep both surfaces' ownership, and
  // the same retired surface in both shapes must not be double-counted
  // (unified wins).
  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: [
      {
        id: 'mcp:retiredA',
        path: 'retired-a.json',
        kind: 'file',
        contentHash: 'ra-unified',
      },
    ],
    mcp: {
      targets: [
        // Same surface in the legacy section must NOT override the unified entry.
        {
          targetId: 'retiredA',
          artifactPath: 'retired-a.json',
          contentHash: 'ra-legacy',
        },
        {
          targetId: 'retiredB',
          artifactPath: 'retired-b.json',
          contentHash: 'rb-legacy',
        },
      ],
    },
  })

  expect(records).toEqual([
    {
      targetId: 'retiredA',
      artifactPath: 'retired-a.json',
      contentHash: 'ra-unified',
    },
    {
      targetId: 'retiredB',
      artifactPath: 'retired-b.json',
      contentHash: 'rb-legacy',
    },
  ])
})

test('readUnifiedMcpOwnership excludes every registered owned-entry surface from both lock shapes', () => {
  // The design-04 guard, asserted exhaustively: a stale whole-file record for
  // ANY registered surface — unified or legacy — never flows into whole-file
  // ownership, where it would be scheduled as a removal that deletes the user's
  // file. The owned-entry migration owns these records.
  const surfaceIds = mcpSurfaces().map(({ surface }) => surface.surfaceId)

  expect(surfaceIds.length).toBeGreaterThan(0)

  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: surfaceIds.map((surfaceId) => ({
      id: `mcp:${surfaceId}`,
      path: `${surfaceId}-old.json`,
      kind: 'file',
      contentHash: 'stale',
    })),
    mcp: {
      targets: surfaceIds.map((surfaceId) => ({
        targetId: surfaceId,
        artifactPath: `${surfaceId}-legacy.json`,
        contentHash: 'stale',
      })),
    },
  })

  expect(records).toEqual([])
})

test('readUnifiedMcpOwnership drops hashless and path-escaping records', () => {
  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: [
      // No contentHash: parseOwnedArtifacts drops it (reporting residue).
      { id: 'mcp:retiredA', path: 'retired-a.json', kind: 'file' },
    ],
    mcp: {
      targets: [
        // Escapes the root: refused before it can drive an unlink.
        {
          targetId: 'retiredB',
          artifactPath: '../evil.json',
          contentHash: 'rb',
        },
        // Hashless legacy entry: reporting residue with no authority.
        { targetId: 'retiredA', artifactPath: 'retired-a.json' },
      ],
    },
  })

  expect(records).toEqual([])
})

test('owned-entry ledger ids are disjoint from whole-file mcp ledger ids', () => {
  // The mixed-rollout guarantee (design-04): a surface may carry a whole-file
  // `mcp:<id>` record and a per-entry `mcp-entries:<id>` record in the same lock
  // without either prefix-matching the other, so the ownership reader never
  // double-counts a surface across the two shapes.
  const wholeFile = mcpLedgerId('opencode')
  const ownedEntries = mcpOwnedEntriesLedgerId('opencode')

  expect(wholeFile).toBe('mcp:opencode')
  expect(ownedEntries).toBe('mcp-entries:opencode')
  expect(ownedEntries.startsWith('mcp:')).toBe(false)
  expect(wholeFile.startsWith('mcp-entries:')).toBe(false)
})

test('readUnifiedMcpOwnership ignores owned-entry records without double-counting', () => {
  // A lock carrying an owned-entry record (live surface) beside a whole-file
  // record for a retired surface: the whole-file reader must return only the
  // retired whole-file surface and never claim the owned-entry one.
  const records = readUnifiedMcpOwnership({
    schemaVersion: 1,
    artifacts: [
      {
        id: mcpOwnedEntriesLedgerId('opencode'),
        path: 'opencode.json',
        kind: 'owned-entries',
        entries: { linear: 'hash-linear' },
      },
      {
        id: mcpLedgerId('retiredA'),
        path: 'retired-a.json',
        kind: 'file',
        contentHash: 'ra',
      },
    ],
  })

  expect(records).toEqual([
    { targetId: 'retiredA', artifactPath: 'retired-a.json', contentHash: 'ra' },
  ])
})
