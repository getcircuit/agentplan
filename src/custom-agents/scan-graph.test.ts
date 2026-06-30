import { expect, test } from 'vitest'

import { customAgentsSurfaces } from '../agents/index.ts'
import type { CustomAgentsSurface } from '../agents/index.ts'
import {
  CROSS_READ_DIRS,
  checkSingleDefinition,
  enabledReadersOfDir,
  readerCapabilityConflicts,
  scanForSurface,
  scanGraph,
} from './scan-graph.ts'

function surface(surfaceId: string) {
  const found = customAgentsSurfaces().find(
    ({ surface }) => surface.surfaceId === surfaceId,
  )

  if (!found) throw new Error(`no surface ${surfaceId}`)
  return found.surface
}

/**
 * A synthetic owner surface that writes into a real harness dir while declaring
 * its own allowlist. The reader-conflict mechanism derives the incapable readers
 * from the REAL cross-read graph, so a synthetic owner that allowlists the
 * portable restriction (`readonly`) and writes into a dir an incapable real
 * harness cross-reads is the smallest way to exercise the conflict path now that
 * `readonly` (Cursor-only) is the sole restricting field and no real owner of a
 * cross-read dir documents it.
 */
function syntheticOwner(dir: string): CustomAgentsSurface {
  return {
    kind: 'customAgents',
    surfaceId: 'synthetic-owner',
    targetId: 'claudeCode',
    dir,
    fileSuffix: '.md',
    renderFormat: 'markdown',
    identity: 'frontmatter',
    allowedFields: ['name', 'description', 'readonly'],
    defaultFrontmatter: {},
    // Irrelevant to the scan-graph reader-conflict path this fixture exercises;
    // `none` is the neutral value.
    primarySupport: { kind: 'none' },
    crossReadsSurfaceIds: [],
    extensionSignal: null,
    ownDirWins: true,
  }
}

test('every harness scan lists its own native dir first', () => {
  for (const scan of scanGraph()) {
    const own = surface(scan.surfaceId).dir

    expect(scan.scannedDirs[0]).toBe(own)
  }
})

test('cursor cross-reads .claude/agents and .codex/agents with own-dir precedence', () => {
  const scan = scanForSurface(surface('cursor'))

  expect(scan.scannedDirs).toEqual([
    '.cursor/agents',
    '.claude/agents',
    '.codex/agents',
  ])
  expect(scan.ownDirWins).toBe(true)
})

test('junie is not modeled as a cross-reader (its sibling-dir handling is offer-to-import, not auto-load)', () => {
  // junie.md section 4: Junie SUGGESTS importing `.cursor/.claude/.codex/agents`
  // into its own dir rather than auto-loading them. A user-gated import is not an
  // automatic read, so it creates no double-load edge. The canonical source now
  // lives at `.agents/agents`, which no harness scans (Junie's subagent glob is
  // top-level `.agents/*.md`, so the `.agents/agents/` subdir is not read), so
  // there is no overlap to model.
  expect(CROSS_READ_DIRS.junie).toBeUndefined()
})

test('CROSS_READ_DIRS identifiers are all registered custom-agent surfaceIds and dirs', () => {
  // The map's keys and values are derived from the registry, not string
  // literals. This invariant fails the moment a CROSS_READ_DIRS key stops being
  // a real surfaceId or a value stops being a real registered dir, so a registry
  // rename can never silently disable the capability-safety cross-read check.
  const surfaceIds = new Set(
    customAgentsSurfaces().map(({ surface }) => surface.surfaceId),
  )

  const dirs = new Set(customAgentsSurfaces().map(({ surface }) => surface.dir))

  for (const [key, crossReadDirs] of Object.entries(CROSS_READ_DIRS)) {
    expect(surfaceIds.has(key)).toBe(true)
    for (const dir of crossReadDirs) {
      expect(dirs.has(dir)).toBe(true)
    }
  }
})

test('enabledReadersOfDir returns the owner plus enabled cross-readers', () => {
  // .claude/agents is owned by claudeCode and cross-read by cursor.
  const bothEnabled = new Set(['claudeCode', 'cursor'])
  const readerIds = enabledReadersOfDir('.claude/agents', bothEnabled)
    .map((s) => s.surfaceId)
    .sort()

  expect(readerIds).toEqual(['claudeCode', 'cursor'])

  // With cursor disabled, only the owner reads it.
  const ownerOnly = new Set(['claudeCode'])

  expect(
    enabledReadersOfDir('.claude/agents', ownerOnly).map((s) => s.surfaceId),
  ).toEqual(['claudeCode'])
})

test('readerCapabilityConflicts flags a readonly agent in .claude/agents when an incapable harness cross-reads it', () => {
  // The synthetic owner can express `readonly` and writes into .claude/agents,
  // which claudeCode (enabled, cannot express readonly) reads. Writing the
  // readonly agent there would let claudeCode run it writable. The incapable
  // reader is claudeCode.
  const conflicts = readerCapabilityConflicts({
    surface: syntheticOwner('.claude/agents'),
    agentName: 'restricted',
    restrictingFields: ['readonly'],
    enabledSurfaceIds: new Set(['synthetic-owner', 'claudeCode', 'cursor']),
  })

  expect(conflicts).toHaveLength(1)
  expect(conflicts[0].readerSurfaceId).toBe('claudeCode')
  expect(conflicts[0].field).toBe('readonly')
})

test('the reader-aware rule covers .codex/agents: codex is an incapable cross-reader of that dir', () => {
  // The synthetic owner writes into .codex/agents, read by codex (cannot express
  // readonly) and cursor (can). A `readonly` agent written there would be read by
  // codex without the restriction. This proves the reader graph encodes the
  // edges into .codex/agents for the reader-aware safety net.
  const readers = enabledReadersOfDir(
    '.codex/agents',
    new Set(['codex', 'cursor']),
  )
    .map((s) => s.surfaceId)
    .sort()

  expect(readers).toEqual(['codex', 'cursor'])

  const conflicts = readerCapabilityConflicts({
    surface: syntheticOwner('.codex/agents'),
    agentName: 'restricted',
    restrictingFields: ['readonly'],
    enabledSurfaceIds: new Set(['synthetic-owner', 'codex', 'cursor']),
  })

  // codex cannot express readonly; cursor can. So exactly the codex edge fires.
  expect(conflicts.map((c) => c.readerSurfaceId)).toEqual(['codex'])
  expect(conflicts[0].field).toBe('readonly')
})

test('readerCapabilityConflicts is empty when the incapable cross-reader is disabled', () => {
  // Only cursor (which CAN express readonly) is enabled alongside the owner, so
  // there is no incapable reader of .claude/agents.
  const conflicts = readerCapabilityConflicts({
    surface: syntheticOwner('.claude/agents'),
    agentName: 'restricted',
    restrictingFields: ['readonly'],
    enabledSurfaceIds: new Set(['synthetic-owner', 'cursor']),
  })

  expect(conflicts).toEqual([])
})

test('writing every enabled harness own dir yields single-definition conformance', () => {
  // Claude and Cursor both enabled, both own-dir files written for `foo`.
  // Cursor cross-reads .claude/agents, but its own .cursor/agents/foo wins, so
  // there is no un-deduped duplicate and no foreign-only definition.
  const enabled = new Set(['claudeCode', 'cursor'])
  const writesByDir = new Map([
    ['.claude/agents', new Set(['foo'])],
    ['.cursor/agents', new Set(['foo'])],
  ])

  expect(checkSingleDefinition(enabled, writesByDir)).toEqual([])
})

test('every enabled harness owns a file in its own dir for each agent it materializes', () => {
  // Conformance holds for the realistic plan shape: each enabled harness writes
  // its own dir for the agent, so own-dir precedence makes that the single
  // effective definition.
  const enabled = new Set(
    customAgentsSurfaces().map(({ surface }) => surface.surfaceId),
  )

  const writesByDir = new Map<string, Set<string>>()

  for (const { surface } of customAgentsSurfaces()) {
    writesByDir.set(surface.dir, new Set(['agentx']))
  }

  expect(checkSingleDefinition(enabled, writesByDir)).toEqual([])
})

test('checkSingleDefinition CAN FAIL when a cross-reader lacks own-dir copy and own-dir precedence', () => {
  // A genuine assertion, not a tautology: feed a synthetic graph whose harness
  // cross-reads .claude/agents WITHOUT own-dir precedence. The agent `foo` is
  // written only into .claude/agents, so the cross-reader would load that foreign
  // definition with no own copy to shadow it and no precedence to dedupe it.
  const syntheticGraph = [
    {
      surfaceId: 'precedenceless',
      scannedDirs: ['.precedenceless/agents', '.claude/agents'],
      ownDirWins: false,
    },
  ]

  const enabled = new Set(['precedenceless'])
  const writesByDir = new Map([['.claude/agents', new Set(['foo'])]])
  const problems = checkSingleDefinition(enabled, writesByDir, syntheticGraph)

  expect(problems).toHaveLength(1)
  expect(problems[0].surfaceId).toBe('precedenceless')
  expect(problems[0].agentName).toBe('foo')
  expect(problems[0].reason).toContain('.claude/agents')
})

test('checkSingleDefinition flags a foreign-only definition EVEN with own-dir precedence', () => {
  // The tightened rule (fix D): own-dir precedence only dedupes a same-name
  // COLLISION, which needs an own-dir file to take precedence. With NO own copy,
  // `ownDirWins: true` must NOT suppress the failure, because the harness still
  // resolves the foreign definition (rendered for another harness). The old code
  // wrongly treated `ownDirWins` alone as sufficient and missed this.
  const syntheticGraph = [
    {
      surfaceId: 'precedent',
      scannedDirs: ['.precedent/agents', '.claude/agents'],
      ownDirWins: true,
    },
  ]

  const enabled = new Set(['precedent'])
  // `foo` written only into the foreign .claude/agents, never the own dir.
  const writesByDir = new Map([['.claude/agents', new Set(['foo'])]])
  const problems = checkSingleDefinition(enabled, writesByDir, syntheticGraph)

  expect(problems).toHaveLength(1)
  expect(problems[0].surfaceId).toBe('precedent')
  expect(problems[0].agentName).toBe('foo')
  expect(problems[0].reason).toContain('foreign-only')
})

test('every real harness has own-dir precedence, so the real graph never trips single-definition', () => {
  // The safety baseline that makes the real graph conformant: every supported
  // harness documents own-dir-first precedence. A future harness without it
  // would be caught by the failing case above.
  for (const scan of scanGraph()) {
    expect(scan.ownDirWins).toBe(true)
  }
})

test('scanForSurface reads ownDirWins from the registry surface, not a hardcoded literal', () => {
  // A synthetic registry surface with ownDirWins: false. scanForSurface must
  // propagate the field value rather than hardcoding true. checkSingleDefinition
  // is then injected with the derived scan to prove the false path is reachable
  // through the real scanForSurface -> checkSingleDefinition pipeline.
  const precedencelessSurface: CustomAgentsSurface = {
    kind: 'customAgents',
    surfaceId: 'synthetic-precedenceless',
    targetId: 'claudeCode',
    dir: '.synthetic/agents',
    fileSuffix: '.md',
    renderFormat: 'markdown',
    identity: 'frontmatter',
    allowedFields: ['name', 'description'],
    defaultFrontmatter: {},
    // Irrelevant to the single-definition precedence path this fixture exercises.
    primarySupport: { kind: 'none' },
    crossReadsSurfaceIds: [],
    extensionSignal: null,
    ownDirWins: false,
  }

  const scan = scanForSurface(precedencelessSurface)

  expect(scan.ownDirWins).toBe(false)

  // Feed the derived scan into checkSingleDefinition with a foreign-dir agent
  // and an own-dir copy. With ownDirWins false, the duplicate is flagged.
  const enabled = new Set(['synthetic-precedenceless'])
  const writesByDir = new Map([
    ['.synthetic/agents', new Set(['foo'])],
    ['.foreign/agents', new Set(['foo'])],
  ])

  const graphWithDerivedScan = [
    {
      ...scan,
      scannedDirs: ['.synthetic/agents', '.foreign/agents'],
    },
  ]

  const problems = checkSingleDefinition(
    enabled,
    writesByDir,
    graphWithDerivedScan,
  )

  expect(problems).toHaveLength(1)
  expect(problems[0].reason).toContain('no own-dir precedence')
})
