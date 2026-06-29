import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

import { resolveCustomAgents } from './sources.ts'

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ca-'))
}

function writeAgent(
  root: string,
  rel: string,
  frontmatter: string,
  body = 'Body.',
): void {
  const full = path.join(root, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, `---\n${frontmatter}\n---\n${body}\n`)
}

test('resolves agents from a configured global dir, sorted by name', () => {
  const root = tempRoot()
  writeAgent(root, '.agents/agents/zed.md', 'name: zed\ndescription: z')
  writeAgent(root, '.agents/agents/alpha.md', 'name: alpha\ndescription: a')

  const result = resolveCustomAgents({
    rootDir: root,
    sources: { global: ['.agents/agents'] },
  })
  expect(result.diagnostics).toEqual([])
  expect(result.agents.map((a) => a.name)).toEqual(['alpha', 'zed'])
})

test('a duplicate canonical name across files is an error', () => {
  // Two source dirs each carry a `dup.md` whose frontmatter name is `dup`, so
  // the filename stem matches the name in both (no name/filename mismatch) yet
  // the canonical identity collides across files. A single global glob source
  // fans out across both repo dirs.
  const root = tempRoot()
  writeAgent(
    root,
    'frontend/.agents/agents/dup.md',
    'name: dup\ndescription: a',
  )
  writeAgent(root, 'domain/.agents/agents/dup.md', 'name: dup\ndescription: b')

  const result = resolveCustomAgents({
    rootDir: root,
    sources: { global: ['*/.agents/agents'] },
  })
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-duplicate-name',
  )
  // The first wins; the duplicate is dropped.
  expect(result.agents).toHaveLength(1)
})

test('an agent file named like an ambient instruction file is rejected', () => {
  const root = tempRoot()
  writeAgent(root, '.agents/agents/CLAUDE.md', 'name: x\ndescription: d')

  const result = resolveCustomAgents({
    rootDir: root,
    sources: { global: ['.agents/agents'] },
  })
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-reserved-file',
  )
  expect(result.agents).toHaveLength(0)
})

test('a malformed agent file yields a parse diagnostic and is skipped', () => {
  const root = tempRoot()
  writeAgent(root, '.agents/agents/good.md', 'name: good\ndescription: d')
  fs.writeFileSync(
    path.join(root, '.agents/agents/bad.md'),
    'no frontmatter here',
  )

  const result = resolveCustomAgents({
    rootDir: root,
    sources: { global: ['.agents/agents'] },
  })
  expect(result.agents.map((a) => a.name)).toEqual(['good'])
  expect(result.diagnostics.map((d) => d.code)).toContain(
    'custom-agent-invalid-frontmatter',
  )
})

test('a global glob source resolves agents from each matched repo', () => {
  const root = tempRoot()
  writeAgent(root, 'frontend/.agents/agents/a.md', 'name: a\ndescription: d')
  writeAgent(root, 'domain/.agents/agents/b.md', 'name: b\ndescription: d')

  const result = resolveCustomAgents({
    rootDir: root,
    sources: { global: ['*/.agents/agents'] },
  })
  expect(result.agents.map((a) => a.name).sort()).toEqual(['a', 'b'])
})

test('no source configured resolves to no agents', () => {
  const root = tempRoot()
  const result = resolveCustomAgents({ rootDir: root, sources: undefined })
  expect(result.agents).toEqual([])
})
