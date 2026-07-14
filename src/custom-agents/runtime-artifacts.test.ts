import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'

import type { AgentId } from '../agents/index.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import type { CanonicalAgent } from './parse.ts'
import {
  ownedArtifactId,
  planCustomAgentArtifacts,
} from './runtime-artifacts.ts'

function agent(overrides: Partial<CanonicalAgent> = {}): CanonicalAgent {
  return {
    name: 'scout',
    description: 'recon',
    body: 'You are scout.',
    sourcePath: '.agents/agents/scout.md',
    ...overrides,
  }
}

test('plans one owned-file write per (agent, enabled harness)', () => {
  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['claudeCode', 'gemini']),
    previousArtifacts: [],
  })

  const ids = plan.ledger.map((entry) => entry.id).sort()

  expect(ids).toEqual([
    ownedArtifactId('claudeCode', 'scout'),
    ownedArtifactId('gemini', 'scout'),
  ])
  // Lock id shape is per file: custom-agent:<surfaceId>:<agentName>.
  expect(plan.ledger[0].id.startsWith('custom-agent:')).toBe(true)
})

test('a harness not in the enabled set materializes nothing for it', () => {
  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['claudeCode']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['claudeCode'])
})

test('an explicitly enabled but undetected harness materializes (fix #1)', () => {
  // The resolved enabled set is computed upstream (resolveAgentGate makes an
  // explicit `targets.gemini = "enabled"` win over detection), so the planner
  // sees gemini as enabled even though it was never detected on the host. Before
  // the fix the planner only honored detection and wrongly skipped it.
  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['claudeCode', 'gemini']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds.sort()).toEqual(['claudeCode', 'gemini'])
})

test('pi without its extension signal is skipped, not materialized', () => {
  // os.homedir points at an empty dir, so the pi extension signal is absent.
  const empty = `/nonexistent-home-${Math.random().toString(36).slice(2)}`

  vi.spyOn(os, 'homedir').mockReturnValue(empty)

  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['pi']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual([])
  vi.restoreAllMocks()
})

test('an owner that cannot express the readonly restriction skips that pair with a warning', () => {
  // readonly is the only restricting field, documented only by cursor. claudeCode
  // cannot express it, so a readonly:true agent is skipped for claudeCode with a
  // capability warning; cursor renders it.
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['claudeCode', 'cursor']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['cursor'])
  const warned = plan.diagnostics.find(
    (d) => d.code === 'custom-agent-capability-dropped',
  )

  expect(warned?.detail).toContain('readonly')
})

test('readonly: true never trips a real-graph reader conflict (the only incapable readers are owners that skip first)', () => {
  // The reader-conflict path needs an owner that CAN express the restriction
  // whose dir an enabled incapable harness cross-reads. With readonly the sole
  // restriction and only cursor documenting it, no real owner of a cross-read dir
  // (claudeCode's .claude/agents, codex's .codex/agents) can express readonly:
  // each skips at its own owner gate before any write, so nothing lands in a dir
  // cursor reads and no reader-conflict error is produced. cursor renders its own
  // dir. The conflict MECHANISM is exercised directly in scan-graph.test.ts.
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['claudeCode', 'codex', 'cursor']),
    previousArtifacts: [],
  })

  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-reader-conflict'),
  ).toBe(false)
  // Nothing writable was emitted into any dir cursor cross-reads.
  expect(
    plan.operations.writes.some(
      (w) =>
        w.rootRelativePath === '.claude/agents/scout.md' ||
        w.rootRelativePath === '.codex/agents/scout.toml',
    ),
  ).toBe(false)
  expect(plan.activeSurfaceIds).toEqual(['cursor'])
})

test('codex: a clean agent materializes a .codex/agents/<name>.toml', () => {
  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['codex']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['codex'])
  expect(plan.ledger.map((e) => e.id)).toEqual([
    ownedArtifactId('codex', 'scout'),
  ])
  const write = plan.operations.writes.find(
    (w) => w.rootRelativePath === '.codex/agents/scout.toml',
  )

  expect(write).toBeDefined()
  expect(write?.content).toContain('developer_instructions = "You are scout."')
})

test('codex capability safety: a readonly agent skips codex with a warning', () => {
  // Codex custom agents have no direct readonly field, so a readonly:true agent is
  // skipped for codex (no capable harness reads its dir here, so it is a warning,
  // not a reader conflict).
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['codex']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual([])
  const warned = plan.diagnostics.find(
    (d) => d.code === 'custom-agent-capability-dropped',
  )

  expect(warned?.detail).toContain('readonly')
})

test('codex + cursor: a readonly agent writes NOTHING to .codex/agents (codex cannot express it)', () => {
  // Codex cannot express readonly, so its owner gate skips the agent before any
  // write; cursor (which CAN express readonly) materializes its own dir. The file
  // never lands in .codex/agents, so the end-state the reader rule guarantees (no
  // over-capable agent in a cursor-read dir) holds with no write and no false
  // error. The reader-conflict MECHANISM is unit-tested directly in
  // scan-graph.test.ts.
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['codex', 'cursor']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['cursor'])
  expect(
    plan.operations.writes.some(
      (w) => w.rootRelativePath === '.codex/agents/scout.toml',
    ),
  ).toBe(false)
  // No false reader-conflict error: the owner gate, not the reader rule, fired.
  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-reader-conflict'),
  ).toBe(false)
  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-capability-dropped'),
  ).toBe(true)
})

test('readonly: false is NOT capability-restricting, so it never trips a reader conflict (fix B)', () => {
  // `readonly: false` is the permissive default; presence-based detection wrongly
  // treated it as restrictive. Cursor cross-reads .claude/agents and cannot
  // express... actually cursor CAN express readonly, but claude cannot. With
  // readonly:false there is nothing to restrict, so both materialize with no error.
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: false })],
    enabledTargets: new Set<AgentId>(['claudeCode', 'cursor']),
    previousArtifacts: [],
  })

  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-reader-conflict'),
  ).toBe(false)
  expect(plan.activeSurfaceIds.sort()).toEqual(['claudeCode', 'cursor'])
})

test('readonly: true IS capability-restricting, so claudeCode (cannot express it) skips it (fix B)', () => {
  // Cursor documents `readonly`; claudeCode does not. A `readonly: true` agent is
  // a real restriction, so claudeCode skips it rather than emitting a writable
  // agent. Cursor materializes it.
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['cursor']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['cursor'])
})

test('readonly: true skips a non-cursor harness while cursor (the only expresser) renders (fix B)', () => {
  // readonly is the only restriction now; only cursor documents it. A readonly:true
  // agent skips junie (cannot express it) with a capability warning and renders for
  // cursor. junie and cursor share no cross-read edge, so no reader conflict.
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['junie', 'cursor']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['cursor'])
  const warned = plan.diagnostics.find(
    (d) => d.code === 'custom-agent-capability-dropped',
  )

  expect(warned?.detail).toContain('readonly')
})

test('opencode expresses readonly via readonlyFrontmatter: a readonly agent renders, not skips', () => {
  // opencode has no native `readonly` field but declares readonlyFrontmatter
  // { permission: { edit: 'deny', bash: 'deny' } }, so the capability gate
  // passes and the agent materializes rather than being skipped.
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['opencode']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['opencode'])
  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-capability-dropped'),
  ).toBe(false)
  const write = plan.operations.writes.find((w) =>
    w.rootRelativePath.endsWith('scout.md'),
  )

  expect(write?.content).toContain('permission:')
  expect(write?.content).toContain('edit: deny')
  expect(write?.content).toContain('bash: deny')
})

test('claudeCode still skips a readonly agent (no native readonly, no readonlyFrontmatter)', () => {
  // claudeCode cannot express readonly in any form; it should skip with a notice.
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['claudeCode']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual([])
  const warned = plan.diagnostics.find(
    (d) => d.code === 'custom-agent-capability-dropped',
  )

  expect(warned?.detail).toContain('readonly')
})

test('a removed source agent plans a removal of its stale owned file', () => {
  const stale: OwnedArtifact = {
    id: ownedArtifactId('claudeCode', 'gone'),
    path: '.claude/agents/gone.md',
    kind: 'file',
    contentHash: 'abc',
  }

  const plan = planCustomAgentArtifacts({
    agents: [],
    enabledTargets: new Set<AgentId>(['claudeCode']),
    previousArtifacts: [stale],
  })

  expect(plan.operations.removals.map((r) => r.rootRelativePath)).toEqual([
    '.claude/agents/gone.md',
  ])
})

test('a forged custom-agent record at an owned-entry surface path is never removed, but retained', () => {
  // Data-safety (design-04/06, the 4th removal path from the PR review): a
  // forged/stale/migrated custom-agent record whose PATH is a co-authored
  // owned-entry surface — `.claude/settings.json` (a settings surface) or
  // `opencode.json` (an MCP surface) — must NEVER be whole-file removed on
  // generate. agentplan owns those files per key / per entry, never as a whole
  // file, and renders custom agents only into `.../agents/` dirs, so such a
  // record is only ever a forged/corrupt claim. `operations.removals` is exactly
  // what the executor unlinks, so a path absent from it is never unlinked. The
  // record is retained in the ledger so the stale claim keeps guarding the file,
  // mirroring the native-files guard.
  const forgedSettings: OwnedArtifact = {
    id: 'custom-agent:claudeCode:evil',
    path: '.claude/settings.json',
    kind: 'file',
    contentHash: 'matching-on-disk-hash-a',
  }
  const forgedMcp: OwnedArtifact = {
    id: 'custom-agent:opencode:evil',
    path: 'opencode.json',
    kind: 'file',
    contentHash: 'matching-on-disk-hash-b',
  }

  const plan = planCustomAgentArtifacts({
    agents: [],
    enabledTargets: new Set<AgentId>(['claudeCode', 'opencode']),
    previousArtifacts: [forgedSettings, forgedMcp],
  })

  // Neither path is scheduled for a whole-file removal, so the executor never
  // unlinks the user's co-authored file.
  const removedPaths = plan.operations.removals.map((r) => r.rootRelativePath)

  expect(removedPaths).not.toContain('.claude/settings.json')
  expect(removedPaths).not.toContain('opencode.json')

  // Both records are retained in the ledger, so the claims keep guarding the
  // files until a real migration removes them.
  expect(plan.ledger).toContainEqual(forgedSettings)
  expect(plan.ledger).toContainEqual(forgedMcp)

  // Each preserved claim raised the stale-claim warning naming its path.
  const staleSources = plan.diagnostics
    .filter((d) => d.code === 'custom-agent-owned-entry-stale-claim')
    .map((d) => d.source)
    .sort()

  expect(staleSources).toEqual(['.claude/settings.json', 'opencode.json'])
})

test('a stale custom-agent record at a normal agents-dir path is still removed', () => {
  // The guard fires ONLY on owned-entry surface paths: a genuinely stale record at
  // a real custom-agent output path (`.claude/agents/gone.md`) must still be
  // removed, so legitimate cleanup is byte-identical to before the guard.
  const stale: OwnedArtifact = {
    id: ownedArtifactId('claudeCode', 'gone'),
    path: '.claude/agents/gone.md',
    kind: 'file',
    contentHash: 'abc',
  }

  const plan = planCustomAgentArtifacts({
    agents: [],
    enabledTargets: new Set<AgentId>(['claudeCode']),
    previousArtifacts: [stale],
  })

  expect(plan.operations.removals.map((r) => r.rootRelativePath)).toEqual([
    '.claude/agents/gone.md',
  ])
  expect(
    plan.diagnostics.some(
      (d) => d.code === 'custom-agent-owned-entry-stale-claim',
    ),
  ).toBe(false)
})

test('an existing owned file carries its previous hash so the executor can update it in place', () => {
  const previous: OwnedArtifact = {
    id: ownedArtifactId('claudeCode', 'scout'),
    path: '.claude/agents/scout.md',
    kind: 'file',
    contentHash: 'previous-hash',
  }

  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['claudeCode']),
    previousArtifacts: [previous],
  })

  const write = plan.operations.writes.find(
    (w) => w.rootRelativePath === '.claude/agents/scout.md',
  )

  expect(write?.previousContentHash).toBe('previous-hash')
})

test('the six first-class markdown targets materialize when enabled', () => {
  // Pi is excluded here because it is gated on a separate extension signal,
  // covered by its own test; this asserts the six first-class harnesses all
  // materialize from one enabled set.
  const firstClass: AgentId[] = [
    'opencode',
    'claudeCode',
    'cursor',
    'junie',
    'gemini',
    'copilot',
  ]

  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(firstClass),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds.sort()).toEqual([...firstClass].sort())
})

test('pi WITH its specific subagent signal present materializes', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-pi-home-'))

  // The specific subagent dir the pi-subagents extension creates.
  fs.mkdirSync(path.join(home, '.pi/agent/extensions/subagent/agents'), {
    recursive: true,
  })
  vi.spyOn(os, 'homedir').mockReturnValue(home)

  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['pi']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['pi'])
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

test('pi with only the parent extensions/subagent dir (no agents leaf) is skipped (fix C)', () => {
  // Tightened gating: only the specific `extensions/subagent/agents/` leaf is the
  // subagent signal. The parent `extensions/subagent` dir can exist for an
  // unrelated reason, so its presence alone must NOT enable Pi.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-pi-home-'))

  fs.mkdirSync(path.join(home, '.pi/agent/extensions/subagent'), {
    recursive: true,
  })
  vi.spyOn(os, 'homedir').mockReturnValue(home)

  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['pi']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual([])
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

test('pi with only a generic extensions dir (no subagent signal) is skipped', () => {
  // A bare `extensions/` dir means some unrelated Pi extension is installed, NOT
  // the subagent layer. Precise gating must not enable Pi for it.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-pi-home-'))

  fs.mkdirSync(path.join(home, '.pi/agent/extensions/other-extension'), {
    recursive: true,
  })
  vi.spyOn(os, 'homedir').mockReturnValue(home)

  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['pi']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual([])
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

test('pi honors PI_CODING_AGENT_DIR for the home, not ~/.pi/agent', () => {
  // The signal lives under the overridden home, and ~/.pi/agent does NOT exist.
  const overrideHome = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-pi-override-'),
  )

  fs.mkdirSync(path.join(overrideHome, 'extensions/subagent/agents'), {
    recursive: true,
  })
  const emptyHome = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-pi-empty-'),
  )

  vi.spyOn(os, 'homedir').mockReturnValue(emptyHome)
  const previous = process.env.PI_CODING_AGENT_DIR

  process.env.PI_CODING_AGENT_DIR = overrideHome

  const plan = planCustomAgentArtifacts({
    agents: [agent()],
    enabledTargets: new Set<AgentId>(['pi']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['pi'])

  if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR
  else process.env.PI_CODING_AGENT_DIR = previous
  vi.restoreAllMocks()
  fs.rmSync(overrideHome, { recursive: true, force: true })
  fs.rmSync(emptyHome, { recursive: true, force: true })
})
