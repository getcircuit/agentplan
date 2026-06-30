import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

import type { AgentId } from '../agents/index.ts'
import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { hasErrors } from '../diagnostics.ts'
import { doctorCustomAgents } from './doctor-custom-agents.ts'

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

const enabled = new Set<AgentId>(['claudeCode'])

test('rejects a non-array sources.customAgents', () => {
  const root = tempRoot()
  const result = doctorCustomAgents({
    rootDir: root,
    sources: undefined,
    enabledTargets: enabled,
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
    sources: ['.agents/agents'],
    enabledTargets: enabled,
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
    sources: ['.agents/agents'],
    enabledTargets: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: ['.agents/agents'],
  })

  const drift = result.diagnostics.find(
    (d) => d.code === 'custom-agent-target-skipped',
  )

  expect(drift?.summary).toContain('not yet generated')
})

test('flags a stale lock entry whose source no longer resolves', () => {
  const root = tempRoot()
  const stale: OwnedArtifact = {
    id: 'custom-agent:claudeCode:gone',
    path: '.claude/agents/gone.md',
    kind: 'file',
    contentHash: 'abc',
  }

  const result = doctorCustomAgents({
    rootDir: root,
    sources: ['.agents/agents'],
    enabledTargets: enabled,
    previousArtifacts: [stale],
    rawCustomAgentsSource: ['.agents/agents'],
  })

  const stalediag = result.diagnostics.find(
    (d) =>
      d.code === 'custom-agent-target-skipped' &&
      d.summary.includes('stale custom agent ownership'),
  )

  expect(stalediag).toBeDefined()
})

test('reports the source-output overlap diagnostic', () => {
  // doctor re-runs generate, so the same overlap guard fires there: a source dir
  // configured to a managed harness output dir surfaces as an error.
  const root = tempRoot()
  const result = doctorCustomAgents({
    rootDir: root,
    sources: ['.claude/agents'],
    enabledTargets: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: ['.claude/agents'],
  })

  const overlap = result.diagnostics.find(
    (d) => d.code === 'custom-agent-source-output-overlap',
  )

  expect(overlap?.severity).toBe('error')
})

test('a synced surface (lock matches desired) reports no drift', () => {
  const root = tempRoot()

  writeAgent(root, 'scout')
  const locked: OwnedArtifact = {
    id: 'custom-agent:claudeCode:scout',
    path: '.claude/agents/scout.md',
    kind: 'file',
    contentHash: 'whatever',
  }

  const result = doctorCustomAgents({
    rootDir: root,
    sources: ['.agents/agents'],
    enabledTargets: enabled,
    previousArtifacts: [locked],
    rawCustomAgentsSource: ['.agents/agents'],
  })

  expect(
    result.diagnostics.filter((d) => d.code === 'custom-agent-target-skipped'),
  ).toEqual([])
})

test('an agent declaring surface: primary surfaces the afford notice and doctor still exits 0', () => {
  // doctor re-runs generate, so the planner-level afford notice an invocation
  // harness (Claude Code) attaches for surface: primary must propagate here. The
  // synced lock entry keeps the re-plan free of drift errors, so the only
  // diagnostic is the notice, which is informational and never an error.
  const root = tempRoot()
  const full = path.join(root, '.agents/agents', 'scout.md')

  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(
    full,
    '---\nname: scout\ndescription: d\nsurface: primary\n---\nBody.\n',
  )
  const locked: OwnedArtifact = {
    id: 'custom-agent:claudeCode:scout',
    path: '.claude/agents/scout.md',
    kind: 'file',
    contentHash: 'whatever',
  }

  const result = doctorCustomAgents({
    rootDir: root,
    sources: ['.agents/agents'],
    enabledTargets: enabled,
    previousArtifacts: [locked],
    rawCustomAgentsSource: ['.agents/agents'],
  })

  const afford = result.diagnostics.find(
    (d) => d.code === 'custom-agent-surface-afford',
  )

  expect(afford?.severity).toBe('notice')
  expect(afford?.summary).toContain('claude --agent scout')
  // The notice is informational: doctor reports no error and exits 0.
  expect(hasErrors(result.diagnostics)).toBe(false)
})
