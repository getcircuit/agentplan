// The source-vs-output overlap guard. A configured custom-agent SOURCE dir must
// never overlap a managed harness OUTPUT dir, because agentplan reads sources
// and writes/removes outputs: an overlap risks clobbering the user's source
// files. These tests prove the relation detection (same/contains/contained),
// the realpath and case-insensitive robustness, and that a guarded generate
// performs ZERO writes and ZERO removals even when a prior lock entry exists.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

import { customAgentsSurfaces } from '../agents/index.ts'
import type { HarnessId } from '../agents/contract.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { materializeArtifacts } from '../artifacts/materialize.ts'
import { hashText } from '../validation.ts'
import { generateCustomAgents } from './generate.ts'
import { detectSourceOutputOverlaps } from './overlap-guard.ts'
import { emptyLayer } from '../declared-config.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ca-overlap-'))

  tempDirs.push(dir)

  return dir
}

function overlapCodes(root: string, sources: string[]): string[] {
  return detectSourceOutputOverlaps({ rootDir: root, sources }).map(
    (d) => d.code,
  )
}

test('source exactly a harness output dir is an overlap error', () => {
  const root = tempRoot()
  const diagnostics = detectSourceOutputOverlaps({
    rootDir: root,
    sources: ['.claude/agents'],
  })

  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0].code).toBe('source-output-overlap')
  expect(diagnostics[0].severity).toBe('error')
  expect(diagnostics[0].detail).toContain('same directory')
})

test('a file-glob source into a harness output dir is an overlap error', () => {
  // Regression: this standalone guard (hit by `doctor` via generateCustomAgents)
  // was directory-only and missed file-glob overlaps. It now shares the resolver
  // with agent resolution, so a file glob reaching INTO a managed output dir is
  // caught here too, not only at the top-level gate.
  const root = tempRoot()

  expect(overlapCodes(root, ['.claude/agents/*.md'])).toContain(
    'source-output-overlap',
  )
})

test('a file-glob into an output dir reports one overlap per config entry, not one per resolved file plus the literal', () => {
  // Regression: the literal candidate is only added when nothing concrete
  // resolves, so a file glob with real matches reports just its resolved file(s),
  // not also its literal pattern — one finding for the one config entry.
  const root = tempRoot()

  fs.mkdirSync(path.join(root, '.claude/agents'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.claude/agents/reviewer.md'),
    '---\nname: reviewer\ndescription: d\n---\nb\n',
  )

  const overlaps = overlapCodes(root, ['.claude/agents/*.md']).filter(
    (code) => code === 'source-output-overlap',
  )

  expect(overlaps).toHaveLength(1)
})

test('source parent dir that contains a harness output dir is an error', () => {
  const root = tempRoot()
  const diagnostics = detectSourceOutputOverlaps({
    rootDir: root,
    sources: ['.claude'],
  })

  const overlap = diagnostics.find((d) => d.code === 'source-output-overlap')

  expect(overlap).toBeDefined()
  expect(overlap?.detail).toContain('source contains the output directory')
})

test('source nested under a harness output dir is an error', () => {
  const root = tempRoot()
  const diagnostics = detectSourceOutputOverlaps({
    rootDir: root,
    sources: ['.claude/agents/mine'],
  })

  const overlap = diagnostics.find((d) => d.code === 'source-output-overlap')

  expect(overlap).toBeDefined()
  expect(overlap?.detail).toContain('output contains the source directory')
})

test('the default .agents/agents source does not overlap any output', () => {
  const root = tempRoot()

  expect(overlapCodes(root, ['.agents/agents'])).toEqual([])
})

test('a global glob validates each concrete match: a colliding match errors', () => {
  // A glob source is validated against its CONCRETE resolved dirs. The glob
  // `.github/*` resolves `.github/agents`, which is the Copilot harness output
  // dir, so that concrete match is flagged as an overlap.
  const root = tempRoot()

  fs.mkdirSync(path.join(root, '.github/agents'), { recursive: true })

  const diagnostics = detectSourceOutputOverlaps({
    rootDir: root,
    sources: ['.github/*'],
  })

  const overlaps = diagnostics.filter((d) => d.code === 'source-output-overlap')

  expect(overlaps).toHaveLength(1)
  expect(overlaps[0].source).toContain('.github/agents')
})

test('a symlinked ancestor pointing at an output dir is caught via realpath', () => {
  // `linked` is a symlink to `.claude`, so `linked/agents` physically resolves
  // to `.claude/agents`, a harness output dir. The lexical path alone would not
  // catch it; the physical (realpath) comparison must.
  const root = tempRoot()

  fs.mkdirSync(path.join(root, '.claude/agents'), { recursive: true })
  fs.symlinkSync(path.join(root, '.claude'), path.join(root, 'linked'))

  const diagnostics = detectSourceOutputOverlaps({
    rootDir: root,
    sources: ['linked/agents'],
  })

  const overlap = diagnostics.find((d) => d.code === 'source-output-overlap')

  expect(overlap).toBeDefined()
})

test('a case-variant of an output dir overlaps under case-insensitive compare', () => {
  const root = tempRoot()
  const diagnostics = detectSourceOutputOverlaps({
    rootDir: root,
    sources: ['.Claude/Agents'],
  })

  const overlap = diagnostics.find((d) => d.code === 'source-output-overlap')

  expect(overlap).toBeDefined()
})

test('every registered output dir is covered by the registry surface list', () => {
  // Registry invariant: the default source must stay disjoint from EVERY
  // registered custom-agent output dir, not just the harnesses enabled today.
  const root = tempRoot()
  const outputs = customAgentsSurfaces().map(({ surface }) => surface.dir)

  expect(outputs.length).toBeGreaterThan(0)
  for (const output of outputs) {
    expect(output).not.toBe('.agents/agents')
    expect(overlapCodes(root, ['.agents/agents'])).toEqual([])
  }
})

test('a guarded generate writes nothing and removes nothing even with a prior lock entry', () => {
  // Prove the early return skips stale-removal: a prior custom-agent lock entry
  // exists for a file that the overlapping config would otherwise plan to remove
  // (its source is gone). The guard must NOT plan that removal, or it would
  // delete a user file living in the overlapped (source==output) directory.
  const root = tempRoot()

  // The user keeps their hand-authored agent directly in .claude/agents and
  // (mis)configures it as the source. A stale lock entry references a file the
  // unguarded planner would want to remove.
  const userAgentRel = '.claude/agents/keeper.md'
  const userAgentAbs = path.join(root, userAgentRel)

  fs.mkdirSync(path.dirname(userAgentAbs), { recursive: true })
  const userContent =
    '---\nname: keeper\ndescription: mine\n---\nHand written.\n'

  fs.writeFileSync(userAgentAbs, userContent)

  const staleLock: OwnedArtifact[] = [
    {
      id: 'custom-agent:claude-code:ghost',
      path: '.claude/agents/ghost.md',
      kind: 'file',
      contentHash: hashText('whatever'),
    },
  ]

  const result = generateCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.claude/agents'],
    enabledHarnesses: new Set<HarnessId>(['claude-code', 'gemini']),
    previousArtifacts: staleLock,
  })

  // The guard fired: empty plan, an overlap error, nothing owned.
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'source-output-overlap',
  )
  expect(result.operations.writes).toEqual([])
  expect(result.operations.removals).toEqual([])
  expect(result.ledger).toEqual([])
  expect(result.agentCount).toBe(0)
  expect(result.activeSurfaceIds).toEqual([])
  expect(result.targetStatuses).toEqual([])

  // Materializing the empty plan touches nothing: the user's file survives.
  const outcomes = materializeArtifacts({
    operations: result.operations,
    rootDir: root,
  })

  expect(outcomes).toEqual([])
  expect(fs.readFileSync(userAgentAbs, 'utf8')).toBe(userContent)
})
