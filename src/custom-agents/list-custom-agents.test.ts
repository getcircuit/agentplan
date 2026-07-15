import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

import type { AgentId } from '../agents/contract.ts'
import { listCustomAgents } from './list-custom-agents.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ca-list-'))

  tempDirs.push(dir)

  return dir
}

/** Writes one canonical agent file, with an optional `surface` frontmatter line. */
function writeAgent(
  root: string,
  name: string,
  surface?: 'delegate' | 'primary',
): void {
  const full = path.join(root, '.agents/agents', `${name}.md`)

  fs.mkdirSync(path.dirname(full), { recursive: true })
  const surfaceLine = surface ? `surface: ${surface}\n` : ''

  fs.writeFileSync(
    full,
    `---\nname: ${name}\ndescription: d\n${surfaceLine}---\nBody.\n`,
  )
}

const enabled = new Set<AgentId>(['claudeCode'])

function surfaceByName(root: string): Map<string, 'delegate' | 'primary'> {
  const result = listCustomAgents({
    rootDir: root,
    sources: ['.agents/agents'],
    enabledTargets: enabled,
    previousArtifacts: [],
  })

  return new Map(
    result.resolvedAgents.map((agent) => [agent.name, agent.surface]),
  )
}

test('each resolved agent row carries its declared surface value', () => {
  const root = tempRoot()

  writeAgent(root, 'lead', 'primary')
  writeAgent(root, 'helper', 'delegate')
  const surfaces = surfaceByName(root)

  expect(surfaces.get('lead')).toBe('primary')
  expect(surfaces.get('helper')).toBe('delegate')
})

test('an agent that omits surface resolves to delegate in the list output', () => {
  // Absence renders identically to `delegate` downstream, so the projected row
  // shows the effective value rather than leaving it undefined.
  const root = tempRoot()

  writeAgent(root, 'plain')
  const surfaces = surfaceByName(root)

  expect(surfaces.get('plain')).toBe('delegate')
})
