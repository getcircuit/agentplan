import { expect, test } from 'vitest'

import { WHOLE_FILE_MCP_SURFACE_IDS, mcpSurfaces } from '../agents/index.ts'
import {
  buildMcpMaterializationPlan,
  MCP_TARGETS,
  mcpLedgerId,
  mcpOwnedEntriesLedgerId,
  readUnifiedMcpOwnership,
  splitMcpOwnership,
} from './targets.ts'

import { buildTestLocalServer } from '#test/utils/agentplan-fixtures.ts'

// Every MCP surface owns its server entries inside a user-owned native config
// file now (design-04, extended after the ownership audit): opencode, Gemini,
// Codex, Claude Code, Cursor, Junie, and Copilot all carry
// `ownershipMode: 'owned-entries'`. The whole-file lifecycle this module
// implements (MCP_TARGETS, buildMcpMaterializationPlan's status/reason decision
// tree, the whole-file half of the ownership reader) therefore has NO remaining
// production surface: MCP_TARGETS is empty, the plan is always empty, and a
// whole-file `mcp:<id>` / legacy `mcp.targets[]` record for any REGISTERED
// surface is excluded from the whole-file reader (the owned-entry migration
// owns it instead). Only a record for a surface id that is no longer registered
// at all (retired in a past version) still flows through the whole-file cleanup
// path. The tests below pin exactly that reality; the preserve/adopt/update/
// remove semantics the old whole-file tests covered live on per entry in
// test/owned-entry-*.integration.test.ts.

test('represents MCP targets independently from instruction harnesses', () => {
  // Every registered MCP surface is owned-entries (design-04), so the
  // whole-file target map is EMPTY: no surface projects into it.
  expect(MCP_TARGETS).toEqual({})
  expect(WHOLE_FILE_MCP_SURFACE_IDS).toEqual([])

  // Belt and suspenders directly against the registry: every mcp surface row
  // declares the owned-entry ownership mode and no whole-file builder.
  for (const { surface } of mcpSurfaces()) {
    expect(surface.ownershipMode).toBe('owned-entries')
    expect(surface.buildArtifact).toBeNull()
  }
})

test('plans zero whole-file targets regardless of gates, detection, and ownership options', () => {
  // The whole-file planner still runs (generate calls it), but with an empty
  // MCP_TARGETS it must plan NOTHING under every option combination the old
  // per-mechanic tests exercised: detection-defaulted, explicit enabled or
  // disabled gates, degraded targets, declared servers or none, and
  // desired/existing/previous artifact state for an ex-whole-file path. The
  // gate and ownership semantics themselves now live in the owned-entry
  // planner (test/owned-entry-mcp-generate.integration.test.ts et al.).
  const servers = {
    docs: buildTestLocalServer({ args: ['scripts/mcp/docs.js'] }),
  }
  const ownershipOptions = {
    desiredArtifacts: { cursor: { contentHash: 'desired-hash' } },
    existingArtifacts: {
      '.cursor/mcp.json': { contentHash: 'existing-hash' },
    },
    previousTargets: [
      {
        targetId: 'cursor',
        artifactPath: '.cursor/mcp.json',
        contentHash: 'previous-agentplan-hash',
      },
    ],
  }

  const scenarios = [
    buildMcpMaterializationPlan({ servers }, {}, {}),
    buildMcpMaterializationPlan(
      { servers },
      {},
      { detectedTargets: new Set(['cursor', 'claudeCode']) },
    ),
    buildMcpMaterializationPlan(
      { servers },
      { cursor: 'disabled', junie: 'enabled' },
      { detectedTargets: new Set(['cursor']) },
    ),
    buildMcpMaterializationPlan(
      { servers },
      {},
      {
        detectedTargets: new Set(['claudeCode']),
        degradedTargets: new Set(['claudeCode']),
      },
    ),
    buildMcpMaterializationPlan({ servers: {} }, { junie: 'enabled' }),
    buildMcpMaterializationPlan({ servers }, {}, ownershipOptions),
    buildMcpMaterializationPlan({ servers: {} }, {}, ownershipOptions),
  ]

  for (const plan of scenarios) {
    expect(plan.targets).toEqual([])
  }
})

test('passes orphaned artifacts through the plan for lock-owned cleanup', () => {
  // orphanedArtifacts is the one whole-file plan channel that still matters:
  // a record for a RETIRED surface id (no longer registered) is scheduled for
  // lock-owned removal so the old file is not left behind. Registered surface
  // ids never reach here (readUnifiedMcpOwnership excludes them; the
  // owned-entry migration owns their records).
  const orphan = {
    targetId: 'retiredSurface',
    artifactPath: 'old-retired-mcp.json',
    contentHash: 'stale-hash',
  }
  const plan = buildMcpMaterializationPlan(
    { servers: {} },
    {},
    { orphanedArtifacts: [orphan] },
  )

  expect(plan.targets).toEqual([])
  expect(plan.orphanedArtifacts).toEqual([orphan])
})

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
  // ownership, where split would classify it orphaned and schedule a removal
  // that deletes the user's file. The owned-entry migration owns these records.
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

test('splitMcpOwnership separates relocated and unknown surfaces from current ones', () => {
  // With MCP_TARGETS empty, NO record can be "current": every whole-file
  // ownership record that survives the reader belongs to an unregistered
  // surface and is orphaned cleanup. (The reader already excluded records for
  // live owned-entry surface ids before this split runs.)
  const { current, orphaned } = splitMcpOwnership([
    { targetId: 'ghost', artifactPath: 'ghost.json', contentHash: 'g' },
    {
      targetId: 'retiredA',
      artifactPath: 'retired-a.json',
      contentHash: 'ra',
    },
  ])

  expect(current).toEqual([])
  expect(orphaned).toEqual([
    { targetId: 'ghost', artifactPath: 'ghost.json', contentHash: 'g' },
    {
      targetId: 'retiredA',
      artifactPath: 'retired-a.json',
      contentHash: 'ra',
    },
  ])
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
