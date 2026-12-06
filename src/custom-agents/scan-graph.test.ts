import { expect, test } from 'vitest'

import { customAgentsSurfaces } from '../agents/index.ts'
import type { CustomAgentsSurface } from '../agents/contract.ts'
import { markdownCustomAgentRenderer } from './renderers/markdown.ts'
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
 * its own trait bindings. The reader-conflict mechanism derives the incapable readers
 * from the REAL cross-read graph, so a synthetic owner that expresses the
 * portable restriction (`readonly`) and writes into a dir an incapable real
 * harness cross-reads is the smallest way to exercise the conflict path now that
 * `readonly` (Cursor-only) is the sole restricting field and no real owner of a
 * cross-read dir documents it.
 */
function syntheticOwner(dir: string): CustomAgentsSurface {
  return {
    kind: 'customAgents',
    surfaceId: 'synthetic-owner',
    dir,
    fileSuffix: '.md',
    renderer: markdownCustomAgentRenderer,
    traits: {
      name: { kind: 'field', key: 'name' },
      description: { kind: 'field', key: 'description' },
      readonly: { kind: 'field', key: 'readonly' },
      launchable: { kind: 'unsupported' },
    },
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
  // .claude/agents is owned by claude-code and cross-read by cursor.
  const bothEnabled = new Set(['claude-code', 'cursor'])
  const readerIds = enabledReadersOfDir('.claude/agents', bothEnabled)
    .map(({ surface }) => surface.surfaceId)
    .sort()

  expect(readerIds).toEqual(['claude-code', 'cursor'])

  // With cursor disabled, only the owner reads it.
  const ownerOnly = new Set(['claude-code'])

  expect(
    enabledReadersOfDir('.claude/agents', ownerOnly).map(
      ({ surface }) => surface.surfaceId,
    ),
  ).toEqual(['claude-code'])
})

test('readerCapabilityConflicts stays empty for .claude/agents when every reader can enforce readonly', () => {
  // Claude and Cursor can both enforce readonly: Claude through its tools
  // binding and Cursor through native readonly. A generated file in the
  // Claude directory therefore cannot broaden capability for either reader.
  const conflicts = readerCapabilityConflicts({
    surface: syntheticOwner('.claude/agents'),
    agentName: 'restricted',
    restrictingFields: ['readonly'],
    enabledSurfaceIds: new Set(['synthetic-owner', 'claude-code', 'cursor']),
  })

  expect(conflicts).toEqual([])
})

test('the reader-aware rule rejects readonly content exposed to Codex', () => {
  // Cursor can express readonly, but Codex cannot guarantee it against parent
  // permission overrides, so no other owner may expose a readonly file there.
  const readers = enabledReadersOfDir(
    '.codex/agents',
    new Set(['codex', 'cursor']),
  )
    .map(({ surface }) => surface.surfaceId)
    .sort()

  expect(readers).toEqual(['codex', 'cursor'])

  const conflicts = readerCapabilityConflicts({
    surface: syntheticOwner('.codex/agents'),
    agentName: 'restricted',
    restrictingFields: ['readonly'],
    enabledSurfaceIds: new Set(['synthetic-owner', 'codex', 'cursor']),
  })

  expect(conflicts).toEqual([
    expect.objectContaining({
      field: 'readonly',
      readerSurfaceId: 'codex',
    }),
  ])
})

test('readerCapabilityConflicts is empty when the incapable cross-reader is disabled', () => {
  // Cursor, an enabled capable reader, is the only cross-reader alongside the
  // owner, so there is no incapable reader of .claude/agents.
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
  const enabled = new Set(['claude-code', 'cursor'])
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
    dir: '.synthetic/agents',
    fileSuffix: '.md',
    renderer: markdownCustomAgentRenderer,
    traits: {
      name: { kind: 'field', key: 'name' },
      description: { kind: 'field', key: 'description' },
      readonly: { kind: 'unsupported' },
      launchable: { kind: 'unsupported' },
    },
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
