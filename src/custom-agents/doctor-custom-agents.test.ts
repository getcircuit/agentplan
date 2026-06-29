import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

import { type AgentId } from '../agents/index.ts'
import { type OwnedArtifact } from '../artifacts/ledger.ts'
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

test('rejects a non-object sources.customAgents', () => {
  const root = tempRoot()
  const result = doctorCustomAgents({
    rootDir: root,
    sources: undefined,
    enabledTargets: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: 'not-an-object',
  })
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-config-unknown-key',
  )
})

test('rejects a removed sources.customAgents.scoped key as unknown', () => {
  // Clean break: custom-agent sources are global-only. A leftover `scoped` key
  // is an unknown-key error, not a silently accepted compat path.
  const root = tempRoot()
  const result = doctorCustomAgents({
    rootDir: root,
    sources: { global: ['.agents/agents'] },
    enabledTargets: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: {
      global: ['.agents/agents'],
      scoped: ['*/.agents/agents'],
    },
  })
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-config-unknown-key',
  )
})

test('flags a desired agent file not yet in the lock as needing generate', () => {
  const root = tempRoot()
  writeAgent(root, 'scout')
  const result = doctorCustomAgents({
    rootDir: root,
    sources: { global: ['.agents/agents'] },
    enabledTargets: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: { global: ['.agents/agents'] },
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
    sources: { global: ['.agents/agents'] },
    enabledTargets: enabled,
    previousArtifacts: [stale],
    rawCustomAgentsSource: { global: ['.agents/agents'] },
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
    sources: { global: ['.claude/agents'] },
    enabledTargets: enabled,
    previousArtifacts: [],
    rawCustomAgentsSource: { global: ['.claude/agents'] },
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
    sources: { global: ['.agents/agents'] },
    enabledTargets: enabled,
    previousArtifacts: [locked],
    rawCustomAgentsSource: { global: ['.agents/agents'] },
  })
  expect(
    result.diagnostics.filter((d) => d.code === 'custom-agent-target-skipped'),
  ).toEqual([])
})
