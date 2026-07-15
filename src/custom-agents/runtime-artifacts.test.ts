import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'

import type { AgentId } from '../agents/contract.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import type { CanonicalAgent } from './parse.ts'
import {
  ownedArtifactId,
  planCustomAgentArtifacts,
  readerConflictDetail,
} from './runtime-artifacts.ts'

test('reader-conflict remediation distinguishes the harness target from its surface', () => {
  const detail = readerConflictDetail({
    agentName: 'scout',
    dir: '.reader/agents',
    field: 'readonly',
    ownerSurfaceId: 'owner-surface',
    readerSurfaceId: 'reader-surface',
    readerAgentId: 'reader-agent',
  })

  expect(detail).toContain(
    '"reader-agent" harness through its "reader-surface" custom-agent surface',
  )
  expect(detail).toContain('targets.reader-agent = "disabled"')
  expect(detail).not.toContain('targets.reader-surface = "disabled"')
})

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
  // Junie has no safe read-only representation. It must skip while Cursor renders
  // the restricted agent rather than emitting a more-capable version.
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

test('readonly: true materializes safely across real cross-reading owners', () => {
  // Claude and Cursor express the restriction. Codex cannot guarantee it
  // against parent permission overrides, so that pair is skipped safely.
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['claudeCode', 'codex', 'cursor']),
    previousArtifacts: [],
  })

  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-reader-conflict'),
  ).toBe(false)
  expect(plan.activeSurfaceIds.sort()).toEqual(['claudeCode', 'cursor'])
  expect(
    plan.operations.writes.find(
      (w) => w.rootRelativePath === '.claude/agents/scout.md',
    )?.content,
  ).toContain('tools: Read, Grep, Glob')
  expect(
    plan.operations.writes.some(
      (w) => w.rootRelativePath === '.codex/agents/scout.toml',
    ),
  ).toBe(false)
  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-capability-dropped'),
  ).toBe(true)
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

test('codex capability safety: a readonly agent is skipped', () => {
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['codex']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual([])
  expect(
    plan.operations.writes.some(
      (w) => w.rootRelativePath === '.codex/agents/scout.toml',
    ),
  ).toBe(false)
  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-capability-dropped'),
  ).toBe(true)
})

test('codex + cursor: a readonly agent materializes only for Cursor', () => {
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
  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-reader-conflict'),
  ).toBe(false)
  expect(
    plan.diagnostics.some((d) => d.code === 'custom-agent-capability-dropped'),
  ).toBe(true)
})

test('readonly: false is NOT capability-restricting, so it never trips a reader conflict (fix B)', () => {
  // `readonly: false` is the permissive default; presence-based detection wrongly
  // treated it as restrictive. Both harnesses can emit the ordinary writable
  // agent, so both materialize with no error.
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

test('readonly: true remains capability-restricting when Cursor renders it (fix B)', () => {
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['cursor']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['cursor'])
})

test('readonly: true skips a non-cursor harness while cursor (the only expresser) renders (fix B)', () => {
  // Junie cannot express the only restriction, so a readonly:true agent skips it
  // with a capability warning and renders for Cursor. Junie and Cursor share no
  // cross-read edge, so no reader conflict occurs.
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

test('opencode expresses readonly through its permission binding: a readonly agent renders, not skips', () => {
  // opencode has no native `readonly` field but declares an active field binding
  // with a default deny and explicit read/search allows, so delegation and
  // provider-specific tools cannot bypass the portable restriction.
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

  expect(write?.content).toContain('  "*": deny')
  expect(write?.content).toContain('  read: allow')
  expect(write?.content).toContain('  grep: allow')
  expect(write?.content).not.toContain('  task: allow')
})

test('claudeCode expresses a readonly agent through its read-only tool allowlist', () => {
  const plan = planCustomAgentArtifacts({
    agents: [agent({ readonly: true })],
    enabledTargets: new Set<AgentId>(['claudeCode']),
    previousArtifacts: [],
  })

  expect(plan.activeSurfaceIds).toEqual(['claudeCode'])
  expect(plan.operations.writes[0]?.content).toContain(
    'tools: Read, Grep, Glob',
  )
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
