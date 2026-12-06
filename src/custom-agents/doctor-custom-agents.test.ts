import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

import type { HarnessId } from '../agents/contract.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { hasErrors } from '../diagnostics.ts'
import { doctorCustomAgents } from './doctor-custom-agents.ts'
import { emptyLayer } from '../declared-config.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ca-doc-'))

  tempDirs.push(dir)

  return dir
}

function writeAgent(root: string, name: string): void {
  const full = path.join(root, '.agents/agents', `${name}.md`)

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, `---\nname: ${name}\ndescription: d\n---\nBody.\n`)
}

const enabled = new Set<HarnessId>(['claude-code'])

test('rejects a non-array sources.customAgents', () => {
  const root = tempRoot()
  const result = doctorCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: undefined,
    enabledHarnesses: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: 'not-an-array',
  })

  expect(result.diagnostics.map((d) => d.code)).toContain(
    'config-shape-sources-custom-agents',
  )
})

test('rejects the removed object sources.customAgents shape', () => {
  // Clean break: custom-agent sources are a flat string[], the same shape as
  // sources.instructions. The old `{ global: [...] }` object is no longer
  // accepted; it fails shape validation rather than silently working.
  const root = tempRoot()
  const result = doctorCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: { global: ['.agents/agents'] },
  })

  expect(result.diagnostics.map((d) => d.code)).toContain(
    'config-shape-sources-custom-agents',
  )
})

test('flags a desired agent file not yet in the lock as needing generate', () => {
  const root = tempRoot()

  writeAgent(root, 'scout')
  const result = doctorCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: ['.agents/agents'],
  })

  const drift = result.diagnostics.find(
    (d) => d.code === 'custom-agent-not-generated',
  )

  expect(drift?.summary).toContain('not yet generated')
})

test("an unclaimed file at an agent path is the user's: doctor warns and points at deleting it", () => {
  const root = tempRoot()

  writeAgent(root, 'scout')
  fs.mkdirSync(path.join(root, '.claude/agents'), { recursive: true })
  fs.writeFileSync(path.join(root, '.claude/agents/scout.md'), 'mine\n')

  const result = doctorCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: ['.agents/agents'],
  })

  expect(result.diagnostics.map((d) => d.code)).not.toContain(
    'custom-agent-not-generated',
  )
  expect(
    result.diagnostics.find((d) => d.code === 'custom-agent-file-unowned'),
  ).toMatchObject({
    severity: 'warning',
    source: '.claude/agents/scout.md',
  })
  expect(hasErrors(result.diagnostics)).toBe(false)
})

test('flags an orphaned lock record whose source no longer resolves', () => {
  const root = tempRoot()
  const stale: OwnedArtifact = {
    id: 'custom-agent:claude-code:gone',
    path: '.claude/agents/gone.md',
    kind: 'file',
    contentHash: 'abc',
  }

  const result = doctorCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [stale],
    rawCustomAgentsSource: ['.agents/agents'],
  })

  const orphaned = result.diagnostics.find(
    (d) =>
      d.code === 'custom-agent-orphaned-record' &&
      d.summary.includes('orphaned custom agent record'),
  )

  expect(orphaned).toBeDefined()
})

test('reports the source-output overlap diagnostic', () => {
  // doctor re-runs generate, so the same overlap guard fires there: a source dir
  // configured to a managed harness output dir surfaces as an error.
  const root = tempRoot()
  const result = doctorCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.claude/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: ['.claude/agents'],
  })

  const overlap = result.diagnostics.find(
    (d) => d.code === 'source-output-overlap',
  )

  expect(overlap?.severity).toBe('error')
})

test('a synced surface (lock matches desired) reports no drift', () => {
  const root = tempRoot()

  writeAgent(root, 'scout')
  const locked: OwnedArtifact = {
    id: 'custom-agent:claude-code:scout',
    path: '.claude/agents/scout.md',
    kind: 'file',
    contentHash: 'whatever',
  }

  const result = doctorCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [locked],
    rawCustomAgentsSource: ['.agents/agents'],
  })

  expect(
    result.diagnostics.filter(
      (d) =>
        d.code === 'custom-agent-not-generated' ||
        d.code === 'custom-agent-orphaned-record',
    ),
  ).toEqual([])
})

test('an agent declaring launchable: true surfaces the afford notice and doctor still exits 0', () => {
  // doctor re-runs generate, so the planner-level afford notice an invocation
  // harness (Claude Code) attaches for launchable: true must propagate here. The
  // synced lock entry keeps the re-plan free of drift errors, so the only
  // diagnostic is the notice, which is informational and never an error.
  const root = tempRoot()
  const full = path.join(root, '.agents/agents', 'scout.md')

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(
    full,
    '---\nname: scout\ndescription: d\nlaunchable: true\n---\nBody.\n',
  )
  const locked: OwnedArtifact = {
    id: 'custom-agent:claude-code:scout',
    path: '.claude/agents/scout.md',
    kind: 'file',
    contentHash: 'whatever',
  }

  const result = doctorCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [locked],
    rawCustomAgentsSource: ['.agents/agents'],
  })

  const afford = result.diagnostics.find(
    (d) => d.code === 'custom-agent-launchable-afford',
  )

  expect(afford?.severity).toBe('notice')
  expect(afford?.summary).toContain('claude --agent scout')
  // The notice is informational: doctor reports no error and exits 0.
  expect(hasErrors(result.diagnostics)).toBe(false)
})
