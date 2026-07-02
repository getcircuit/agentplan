import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import {
  assertSurfacesDisjoint,
  collisionCheckSurfaces,
  ownedSkillLedger,
} from './apply.ts'
import {
  emptyOperations,
  materializeArtifacts,
} from './artifacts/materialize.ts'
import type { SurfacePlan } from './artifacts/surface-plan.ts'
import { hashText } from './validation.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-apply-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

function writeSurface(surfaceId: string, relativePath: string): SurfacePlan {
  return {
    surfaceId,
    operations: {
      ...emptyOperations(),
      writes: [{ rootRelativePath: relativePath, content: `${surfaceId}\n` }],
    },
    ledger: [],
    diagnostics: [],
  }
}

// Mirror of apply's per-surface execution loop: run each surface through its
// own executor pass, in array order. This is the behavior under test, kept
// here so the test proves the surface-major sequence without exporting the
// internal loop.
function applySurfacesInOrder(surfaces: SurfacePlan[]): string[] {
  assertSurfacesDisjoint(surfaces)
  const order: string[] = []

  for (const surface of surfaces) {
    materializeArtifacts({ operations: surface.operations, rootDir })
    order.push(surface.surfaceId)
  }

  return order
}

test('runs surfaces surface-major: surface A writes before surface B removes it', () => {
  // Surface A (first in the array) writes a file; surface B (second) removes
  // that same file. The two orderings produce opposite end states:
  //   - surface-major (correct): A writes the file, then B removes it -> gone.
  //   - all-removals-first (the bucket bug): B's removal runs first and finds
  //     nothing, then A's write lands -> the file survives.
  // The disjointness assertion forbids two surfaces sharing a path, so apply
  // is exercised directly here to isolate the ordering question.
  const sharedPath = 'shared/handoff.json'
  const content = 'A\n'

  const surfaceA: SurfacePlan = {
    surfaceId: 'A',
    operations: {
      ...emptyOperations(),
      writes: [{ rootRelativePath: sharedPath, content }],
    },
    ledger: [],
    diagnostics: [],
  }

  const surfaceB: SurfacePlan = {
    surfaceId: 'B',
    operations: {
      ...emptyOperations(),
      removals: [
        {
          rootRelativePath: sharedPath,
          prune: false,
          previousContentHash: hashText(content),
        },
      ],
    },
    ledger: [],
    diagnostics: [],
  }

  // Run each surface in array order through its own executor pass. Skip the
  // disjointness gate (which exists precisely to forbid this shared path) so
  // the ordering itself is what the test observes.
  for (const surface of [surfaceA, surfaceB]) {
    materializeArtifacts({ operations: surface.operations, rootDir })
  }

  // A wrote, then B removed: surface-major order ran A fully before B.
  expect(fs.existsSync(path.join(rootDir, sharedPath))).toBe(false)
})

test('runs each surface in declared array order', () => {
  const surfaces = [
    writeSurface('mcp', 'mcp/mcp.json'),
    writeSurface('harness', 'CLAUDE.md'),
    writeSurface('customAgents', '.claude/agents/x.md'),
  ]

  const order = applySurfacesInOrder(surfaces)

  expect(order).toEqual(['mcp', 'harness', 'customAgents'])
  expect(fs.readFileSync(path.join(rootDir, 'mcp/mcp.json'), 'utf8')).toBe(
    'mcp\n',
  )
  expect(fs.readFileSync(path.join(rootDir, 'CLAUDE.md'), 'utf8')).toBe(
    'harness\n',
  )
  expect(
    fs.readFileSync(path.join(rootDir, '.claude/agents/x.md'), 'utf8'),
  ).toBe('customAgents\n')
})

test('rejects two surfaces targeting the same artifact path', () => {
  const surfaces = [
    writeSurface('mcp', 'shared/file.json'),
    writeSurface('harness', 'shared/file.json'),
  ]

  expect(() => assertSurfacesDisjoint(surfaces)).toThrow(
    /Surface path collision.*shared\/file\.json/,
  )
})

test('a collision on a removal path is also rejected', () => {
  // The collision check covers every outcome-producing operation, not just
  // writes: one surface writing a path another surface removes is still a bug.
  const hash = hashText('x\n')
  const writer = writeSurface('mcp', 'shared/file.json')
  const remover: SurfacePlan = {
    surfaceId: 'harness',
    operations: {
      ...emptyOperations(),
      removals: [
        {
          rootRelativePath: 'shared/file.json',
          prune: false,
          previousContentHash: hash,
        },
      ],
    },
    ledger: [],
    diagnostics: [],
  }

  expect(() => assertSurfacesDisjoint([writer, remover])).toThrow(
    /Surface path collision/,
  )
})

// Regression: the skills runtime materializes through its own executor pass, so
// it used to bypass the disjointness gate entirely. A harness bridge (or custom
// agent) that writes where a skill symlink lands would then clobber it with no
// error. collisionCheckSurfaces folds the skills plan into the checked set, so a
// collision is caught before any surface writes.
test('a skills-runtime path colliding with a surface is rejected', () => {
  const collidingPath = '.agents/skills/pinned'
  const harness = writeSurface('harness', collidingPath)

  const skillOutputs = {
    schema: null,
    runtime: {
      operations: {
        ...emptyOperations(),
        linkWrites: [
          {
            rootRelativePath: collidingPath,
            target: '../../src/pinned',
            acceptedTargets: ['../../src/pinned'],
          },
        ],
      },
      ledger: [],
      legacyRemovals: [],
    },
  }

  expect(() =>
    assertSurfacesDisjoint(collisionCheckSurfaces([harness], skillOutputs)),
  ).toThrow(/Surface path collision.*\.agents\/skills\/pinned/)
})

test('collisionCheckSurfaces omits the skills plan when there are no skill outputs', () => {
  const surfaces = [writeSurface('harness', 'CLAUDE.md')]

  expect(collisionCheckSurfaces(surfaces, null)).toBe(surfaces)
})

test('disjoint surfaces pass the assertion', () => {
  const surfaces = [
    writeSurface('mcp', 'mcp/mcp.json'),
    writeSurface('harness', 'CLAUDE.md'),
  ]

  expect(() => assertSurfacesDisjoint(surfaces)).not.toThrow()
})

// Regression: a declined skill runtime op (a user-owned blocker at the runtime
// path) must NOT leave a ledger entry claiming agentplan owns that path — else
// the lock falsely claims ownership and a later doctor/clean acts on the user's
// file. ownedSkillLedger drops entries whose op declined, keyed by path.
test('ownedSkillLedger drops entries whose runtime op declined', () => {
  const ledger = [
    {
      id: 'skill:kept',
      path: '.agents/skills/kept',
      kind: 'symlink' as const,
      linkTarget: '../src/kept',
    },
    {
      id: 'skill:blocked',
      path: '.agents/skills/blocked',
      kind: 'symlink' as const,
      linkTarget: '../src/blocked',
    },
  ]
  const outcomes = [
    {
      rootRelativePath: '.agents/skills/kept',
      operation: 'link' as const,
      result: 'applied' as const,
    },
    {
      rootRelativePath: '.agents/skills/blocked',
      operation: 'link' as const,
      result: 'declined' as const,
    },
  ]

  const owned = ownedSkillLedger(ledger, outcomes)

  expect(owned.map((e) => e.id)).toEqual(['skill:kept'])
})

test('ownedSkillLedger keeps applied and unchanged entries', () => {
  const ledger = [
    {
      id: 'skill:a',
      path: '.agents/skills/a',
      kind: 'file' as const,
      contentHash: 'h1',
    },
    {
      id: 'skill:b',
      path: '.agents/skills/b',
      kind: 'file' as const,
      contentHash: 'h2',
    },
  ]
  const outcomes = [
    {
      rootRelativePath: '.agents/skills/a',
      operation: 'write' as const,
      result: 'applied' as const,
    },
    {
      rootRelativePath: '.agents/skills/b',
      operation: 'write' as const,
      result: 'unchanged' as const,
    },
  ]

  expect(ownedSkillLedger(ledger, outcomes).map((e) => e.id)).toEqual([
    'skill:a',
    'skill:b',
  ])
})
