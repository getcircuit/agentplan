import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

import type { HarnessId } from '../agents/contract.ts'
import { listCustomAgents } from './list-custom-agents.ts'
import { emptyLayer } from '../declared-config.ts'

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

/** Writes one canonical agent file, with an optional `launchable` frontmatter line. */
function writeAgent(root: string, name: string, launchable?: boolean): void {
  const full = path.join(root, '.agents/agents', `${name}.md`)

  fs.mkdirSync(path.dirname(full), { recursive: true })
  const launchableLine =
    launchable === undefined ? '' : `launchable: ${launchable}\n`

  fs.writeFileSync(
    full,
    `---\nname: ${name}\ndescription: d\n${launchableLine}---\nBody.\n`,
  )
}

const enabled = new Set<HarnessId>(['claude-code'])

function launchableByName(root: string): Map<string, boolean> {
  const result = listCustomAgents({
    rootDir: root,
    inherited: emptyLayer(),
    sources: ['.agents/agents'],
    enabledHarnesses: enabled,
    previousArtifacts: [],
  })

  return new Map(
    result.resolvedAgents.map((agent) => [agent.name, agent.launchable]),
  )
}

test('each resolved agent row carries its declared launchable value', () => {
  const root = tempRoot()

  writeAgent(root, 'lead', true)
  writeAgent(root, 'helper', false)
  const launchable = launchableByName(root)

  expect(launchable.get('lead')).toBe(true)
  expect(launchable.get('helper')).toBe(false)
})

test('an agent that omits launchable lists as not launchable', () => {
  const root = tempRoot()

  writeAgent(root, 'plain')

  expect(launchableByName(root).get('plain')).toBe(false)
})
