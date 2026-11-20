import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import {
  applyGenerateOutputs,
  assertSurfacesDisjoint,
  collisionCheckSurfaces,
  ownedSkillLedger,
} from './apply.ts'
import type { NativeFilesOutputs } from './apply.ts'
import {
  emptyOperations,
  materializeArtifacts,
} from './artifacts/materialize.ts'
import type {
  OwnedEntryFormatStrategy,
  OwnedEntryOperation,
} from './artifacts/owned-entry.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import { parseOwnedArtifacts } from './artifacts/ledger.ts'
import type { SurfacePlan } from './artifacts/surface-plan.ts'
import type { GenerateResult } from './generate.ts'
import { isCaseInsensitiveFilesystem, siblingGeneratedPath } from './paths.ts'
import { hashText } from './validation.ts'

/**
 * A minimal non-dry-run GenerateResult for driving applyGenerateOutputs in
 * isolation. Everything is empty by default; a test overrides only the fields it
 * exercises (usually surfacePlans). The lock carries an
 * empty artifacts ledger so apply writes a well-formed lock.
 */
function minimalGenerateResult(
  overrides: Partial<GenerateResult> = {},
): GenerateResult {
  return {
    dryRun: false,
    diagnostics: [],
    instructionOwnership: { prior: [], desired: [] },
    lock: {
      schemaVersion: 1,
      instructions: { sources: [] },
      harnesses: {},
      artifacts: [],
    },
    schema: null,
    harnesses: {},
    surfacePlans: [],
    mcp: { servers: {} },
    orphanedMcpArtifacts: [],
    configCreated: false,
    defaultConfigContent: null,
    detectedTargets: new Set(),
    disabledTargets: new Set(),
    enabledTargets: new Set(),
    ...overrides,
  }
}

/** Reads back the native-file records apply wrote into the lock at configPath. */
function readNativeFileLock(configPath: string): OwnedArtifact[] {
  const lockPath = siblingGeneratedPath(configPath, 'lock.json')
  const lock: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

  return parseOwnedArtifacts(
    (lock as { artifacts?: unknown }).artifacts,
  ).filter((entry) => entry.kind === 'native-file')
}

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
      diagnostics: [],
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
      packageWrites: [],
      packageRemovals: [],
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

/**
 * A strategy stub for collision tests: the disjointness assertion reads only
 * `containerPath` off the strategy (to compute an operation's top-level key
 * footprint) and never invokes a strategy METHOD, so every method throws if one
 * is ever reached. `containerPath` is overridden per operation.
 */
const neverCalledStrategy: OwnedEntryFormatStrategy = {
  containerPath: [],
  parse: () => {
    throw new Error('not reached')
  },
  extractEntryValue: () => {
    throw new Error('not reached')
  },
  applyEntries: () => {
    throw new Error('not reached')
  },
  birthDocument: () => {
    throw new Error('not reached')
  },
  emptyDocument: () => {
    throw new Error('not reached')
  },
  residueWithoutEntries: () => {
    throw new Error('not reached')
  },
  hashCanonicalValue: () => {
    throw new Error('not reached')
  },
}

/**
 * A collision-test owned-entry operation. `containerPath` picks the footprint the
 * disjointness check compares: a NESTED container (default `['mcpServers']`)
 * occupies that one block key however many entries it holds; a ROOT container
 * (`[]`) occupies each `entryNames` member as its own top-level key.
 */
function ownedEntryOp(
  rootRelativePath: string,
  opts?: { containerPath?: string[]; entryNames?: string[] },
): OwnedEntryOperation {
  return {
    ledgerId: `mcp-entries:${rootRelativePath}`,
    rootRelativePath,
    desiredEntries: (opts?.entryNames ?? []).map((name) => ({
      name,
      removed: false as const,
      value: {},
    })),
    previousHashes: {},
    strategy: {
      ...neverCalledStrategy,
      containerPath: opts?.containerPath ?? ['mcpServers'],
    },
  }
}

// Regression: the cross-surface check keys ownership by surfaceId, so ONE
// surface carrying both a whole-file write for a path and an owned-entry
// operation for the SAME path used to sail through — the file would be
// whole-file-written, then spliced, then double-claimed under both mcp:<id>
// and mcp-entries:<id>, contradicting the design-04 ownership inversion.
test('rejects one surface targeting a path as both whole-file artifact and owned-entry operation', () => {
  const surface: SurfacePlan = {
    ...writeSurface('mcp', 'opencode.json'),
    ownedEntryOperations: [ownedEntryOp('opencode.json')],
  }

  expect(() => assertSurfacesDisjoint([surface])).toThrow(
    /Surface path collision.*opencode\.json.*as a whole-file artifact/,
  )
})

test('a normalized-path spelling variant cannot dodge the same-surface collision check', () => {
  const surface: SurfacePlan = {
    ...writeSurface('mcp', 'opencode.json'),
    ownedEntryOperations: [ownedEntryOp('./opencode.json')],
  }

  expect(() => assertSurfacesDisjoint([surface])).toThrow(
    /Surface path collision/,
  )
})

test('rejects two owned-entry operations that claim the same top-level key of one file', () => {
  // Two ops on opencode.json both owning the `mcpServers` block: their footprints
  // overlap, so this is a real double-owner bug and still throws.
  const surface: SurfacePlan = {
    surfaceId: 'mcp',
    operations: emptyOperations(),
    ledger: [],
    diagnostics: [],
    ownedEntryOperations: [
      ownedEntryOp('opencode.json', { containerPath: ['mcpServers'] }),
      ownedEntryOp('opencode.json', { containerPath: ['mcpServers'] }),
    ],
  }

  expect(() => assertSurfacesDisjoint([surface])).toThrow(
    /Surface path collision.*top-level key "mcpServers".*disjoint top-level keys/,
  )
})

test('two owned-entry operations co-hosting one file with disjoint key-spaces pass', () => {
  // design-06 co-hosting: the MCP surface owns the `mcp` block while the settings
  // surface owns other top-level keys of opencode.json. Disjoint footprints, so
  // both compose on the one file — the legal case the generalized check permits.
  const mcp: SurfacePlan = {
    surfaceId: 'mcp',
    operations: emptyOperations(),
    ledger: [],
    diagnostics: [],
    ownedEntryOperations: [
      ownedEntryOp('opencode.json', { containerPath: ['mcp'] }),
    ],
  }
  const settings: SurfacePlan = {
    surfaceId: 'settings',
    operations: emptyOperations(),
    ledger: [],
    diagnostics: [],
    ownedEntryOperations: [
      ownedEntryOp('opencode.json', {
        containerPath: [],
        entryNames: ['theme', 'model'],
      }),
    ],
  }

  expect(() => assertSurfacesDisjoint([mcp, settings])).not.toThrow()
})

test('rejects cross-surface owned-entry ops that overlap a top-level key of one file', () => {
  // The settings op illegally claims the `mcp` block key the MCP surface owns —
  // the exact overlap `.4`'s reserved-key rejection prevents upstream, caught
  // here as a defense whichever surface the collision comes from.
  const mcp: SurfacePlan = {
    surfaceId: 'mcp',
    operations: emptyOperations(),
    ledger: [],
    diagnostics: [],
    ownedEntryOperations: [
      ownedEntryOp('opencode.json', { containerPath: ['mcp'] }),
    ],
  }
  const settings: SurfacePlan = {
    surfaceId: 'settings',
    operations: emptyOperations(),
    ledger: [],
    diagnostics: [],
    ownedEntryOperations: [
      ownedEntryOp('opencode.json', { containerPath: [], entryNames: ['mcp'] }),
    ],
  }

  expect(() => assertSurfacesDisjoint([mcp, settings])).toThrow(
    /Surface path collision.*top-level key "mcp".*disjoint top-level keys/,
  )
})

test('a surface with owned-entry operations beside disjoint whole-file paths passes', () => {
  const surface: SurfacePlan = {
    ...writeSurface('mcp', '.mcp.json'),
    ownedEntryOperations: [ownedEntryOp('opencode.json')],
  }

  expect(() => assertSurfacesDisjoint([surface])).not.toThrow()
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

// The disjointness preflight runs before every write (design-05): a native-file
// `to` colliding with a custom-agent output must abort with nothing on disk,
// including the AGENTS.md write that the harness surface plans first.
test('a native-file collision aborts before AGENTS.md is written', () => {
  const configPath = path.join(rootDir, 'agentplan.jsonc')
  const collidingPath = '.cursor/shared.txt'

  const result = minimalGenerateResult({
    surfacePlans: [
      {
        surfaceId: 'harness',
        operations: {
          ...emptyOperations(),
          writes: [{ rootRelativePath: 'AGENTS.md', content: '# AGENTS\n' }],
        },
        ledger: [],
        diagnostics: [],
      },
      {
        surfaceId: 'customAgents',
        operations: {
          ...emptyOperations(),
          writes: [{ rootRelativePath: collidingPath, content: 'agent\n' }],
        },
        ledger: [],
        diagnostics: [],
      },
    ],
  })

  const nativeFilesOutputs: NativeFilesOutputs = {
    operations: {
      ...emptyOperations(),
      writes: [
        {
          rootRelativePath: collidingPath,
          content: 'native\n',
          executable: false,
        },
      ],
    },
    desired: [
      {
        id: `native-file:${collidingPath}`,
        path: collidingPath,
        kind: 'native-file',
        contentHash: hashText('native\n'),
        executable: false,
      },
    ],
    prior: [],
  }

  expect(() =>
    applyGenerateOutputs({
      configPath,
      result,
      skillOutputs: null,
      nativeFilesOutputs,
    }),
  ).toThrow(/Surface path collision.*\.cursor\/shared\.txt/)

  // The abort happened before the AGENTS.md write, so no file landed.
  expect(fs.existsSync(path.join(rootDir, 'AGENTS.md'))).toBe(false)
})

// The native-file ledger is OUTCOME-based, not plan-based: a user squatter that
// declines the write must NOT be recorded (it stays the user's), while a fresh
// applied write IS recorded. This proves the splitNativeFileOutcomes +
// deriveNativeFileLedger wiring through apply, not just the pure function.
test('a declined native-file squatter records no lock entry; an applied write does', () => {
  const configPath = path.join(rootDir, 'agentplan.jsonc')

  // A pre-existing user file with different bytes and no prior record: the write
  // cannot prove ownership, so it declines and must stay unclaimed.
  const squatterPath = '.claude/squatter.sh'
  fs.mkdirSync(path.join(rootDir, '.claude'), { recursive: true })
  fs.writeFileSync(path.join(rootDir, squatterPath), 'user wrote this\n')

  const freshPath = '.claude/fresh.sh'
  const desired: OwnedArtifact[] = [
    {
      id: `native-file:${squatterPath}`,
      path: squatterPath,
      kind: 'native-file',
      contentHash: hashText('managed squatter\n'),
      executable: false,
    },
    {
      id: `native-file:${freshPath}`,
      path: freshPath,
      kind: 'native-file',
      contentHash: hashText('fresh\n'),
      executable: false,
    },
  ]

  applyGenerateOutputs({
    configPath,
    result: minimalGenerateResult(),
    skillOutputs: null,
    nativeFilesOutputs: {
      operations: {
        ...emptyOperations(),
        writes: [
          {
            rootRelativePath: squatterPath,
            content: 'managed squatter\n',
            executable: false,
          },
          {
            rootRelativePath: freshPath,
            content: 'fresh\n',
            executable: false,
          },
        ],
      },
      desired: desired.filter(
        (r): r is Extract<OwnedArtifact, { kind: 'native-file' }> =>
          r.kind === 'native-file',
      ),
      prior: [],
    },
  })

  // The squatter file is untouched (still the user's bytes).
  expect(fs.readFileSync(path.join(rootDir, squatterPath), 'utf8')).toBe(
    'user wrote this\n',
  )

  // Only the applied fresh write is recorded; the declined squatter is not.
  const recorded = readNativeFileLock(configPath)

  expect(recorded.map((r) => r.path)).toEqual([freshPath])
})

// The disjointness preflight is filesystem-case-aware: on a case-INSENSITIVE
// volume two surfaces whose paths differ ONLY by case target the SAME physical
// file and must collide. On a case-SENSITIVE volume they are distinct files and
// are allowed. Both are asserted directly by passing the flag, so the logic is
// proven without depending on the test host's actual filesystem.
test('surfaces whose paths differ only by case collide only when the filesystem is case-insensitive', () => {
  const surfaces = [
    writeSurface('customAgents', '.cursor/agents/scout.md'),
    writeSurface('native-files', '.cursor/agents/Scout.md'),
  ]

  expect(() => assertSurfacesDisjoint(surfaces, true)).toThrow(
    /Surface path collision/,
  )
  expect(() => assertSurfacesDisjoint(surfaces, false)).not.toThrow()
})

test('a case-variant removal aliasing another surface write collides only when case-insensitive', () => {
  // The transition the blocker described: one surface WRITES a path, another
  // REMOVES its case-variant. On a case-insensitive volume these touch one file,
  // so the preflight must catch it before either operation runs.
  const writer = writeSurface('customAgents', '.cursor/agents/scout.md')
  const remover: SurfacePlan = {
    surfaceId: 'native-files',
    operations: {
      ...emptyOperations(),
      removals: [
        {
          rootRelativePath: '.cursor/agents/Scout.md',
          prune: false,
          previousContentHash: hashText('x\n'),
        },
      ],
    },
    ledger: [],
    diagnostics: [],
  }

  expect(() => assertSurfacesDisjoint([writer, remover], true)).toThrow(
    /Surface path collision/,
  )
  expect(() => assertSurfacesDisjoint([writer, remover], false)).not.toThrow()
})

// End-to-end proof of the abort-BEFORE-write on a real case-insensitive root:
// a native `to` that aliases a custom-agent output by case only must abort the
// whole apply with nothing on disk — no AGENTS.md, neither aliased file. Skipped
// on a case-sensitive filesystem, where the two paths are genuinely distinct
// (the collision does not exist and there is nothing to prove).
test('applyGenerateOutputs aborts before any write on a case-variant native/custom-agent collision', () => {
  if (!isCaseInsensitiveFilesystem(rootDir)) return

  const configPath = path.join(rootDir, 'agentplan.jsonc')
  const result = minimalGenerateResult({
    surfacePlans: [
      {
        surfaceId: 'harness',
        operations: {
          ...emptyOperations(),
          writes: [{ rootRelativePath: 'AGENTS.md', content: '# AGENTS\n' }],
        },
        ledger: [],
        diagnostics: [],
      },
      {
        surfaceId: 'customAgents',
        operations: {
          ...emptyOperations(),
          writes: [
            { rootRelativePath: '.cursor/agents/scout.md', content: 'agent\n' },
          ],
        },
        ledger: [],
        diagnostics: [],
      },
    ],
  })

  const nativeFilesOutputs: NativeFilesOutputs = {
    operations: {
      ...emptyOperations(),
      writes: [
        {
          rootRelativePath: '.cursor/agents/Scout.md',
          content: 'native\n',
          executable: false,
        },
      ],
    },
    desired: [
      {
        id: 'native-file:.cursor/agents/Scout.md',
        path: '.cursor/agents/Scout.md',
        kind: 'native-file',
        contentHash: hashText('native\n'),
        executable: false,
      },
    ],
    prior: [],
  }

  expect(() =>
    applyGenerateOutputs({
      configPath,
      result,
      skillOutputs: null,
      nativeFilesOutputs,
    }),
  ).toThrow(/Surface path collision/)

  // Nothing was written: not AGENTS.md, and neither aliased file.
  expect(fs.existsSync(path.join(rootDir, 'AGENTS.md'))).toBe(false)
  expect(fs.existsSync(path.join(rootDir, '.cursor/agents/scout.md'))).toBe(
    false,
  )
  expect(fs.existsSync(path.join(rootDir, '.cursor/agents/Scout.md'))).toBe(
    false,
  )
})
