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
    sources: ['.agents/agents'],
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
    sources: ['*/.agents/agents'],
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
    sources: ['.agents/agents'],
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
    sources: ['.agents/agents'],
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
    sources: ['*/.agents/agents'],
  })

  expect(result.agents.map((a) => a.name).sort()).toEqual(['a', 'b'])
})

test('no source configured resolves to no agents', () => {
  const root = tempRoot()
  const result = resolveCustomAgents({ rootDir: root, sources: undefined })

  expect(result.agents).toEqual([])
})

// A file glob is a first-class source shape: "a glob means the files it matches".
// It used to resolve to nothing (the dir-only resolver filtered glob matches to
// directories, of which a `*.md` glob has none).
test('a file glob source resolves the matched agent files', () => {
  const root = tempRoot()

  writeAgent(root, '.agents/reviewer.md', 'name: reviewer\ndescription: d')
  writeAgent(root, '.agents/planner.md', 'name: planner\ndescription: d')
  // A non-agent file the glob would also match is ignored (not a .md agent).
  fs.writeFileSync(path.join(root, '.agents/notes.txt'), 'x')

  const result = resolveCustomAgents({
    rootDir: root,
    sources: ['.agents/*.md'],
  })

  expect(result.diagnostics).toEqual([])
  expect(result.agents.map((a) => a.name)).toEqual(['planner', 'reviewer'])
})

// "A folder means everything in it": a plain directory source keeps resolving to
// every agent file inside, and a file glob composes with it without double
// counting a file reachable both ways.
test('a directory source and a file glob compose without duplicates', () => {
  const root = tempRoot()

  writeAgent(root, '.agents/agents/dir.md', 'name: dir\ndescription: d')
  writeAgent(root, '.agents/loose.md', 'name: loose\ndescription: d')

  const result = resolveCustomAgents({
    rootDir: root,
    sources: ['.agents/agents', '.agents/*.md'],
  })

  expect(result.diagnostics).toEqual([])
  expect(result.agents.map((a) => a.name)).toEqual(['dir', 'loose'])
})

test('a literal single-file source resolves to that agent', () => {
  const root = tempRoot()

  writeAgent(root, 'shared/reviewer.md', 'name: reviewer\ndescription: d')

  const result = resolveCustomAgents({
    rootDir: root,
    sources: ['shared/reviewer.md'],
  })

  expect(result.diagnostics).toEqual([])
  expect(result.agents.map((a) => a.name)).toEqual(['reviewer'])
})

// Guard-bypass regression: a wildcard directory segment must not descend into a
// dot-dir, so a file glob like `*/agents/*.md` cannot reach a managed output such
// as `.claude/agents` and re-ingest a generated agent. Resolution shares its
// resolver with the guard, so "reads nothing here" is what keeps them consistent.
test('a wildcard directory segment does not descend into a dot-dir output', () => {
  const root = tempRoot()

  writeAgent(root, '.claude/agents/evil.md', 'name: evil\ndescription: d')

  const result = resolveCustomAgents({
    rootDir: root,
    sources: ['*/agents/*.md'],
  })

  expect(result.agents).toEqual([])
})

test('a fanning file glob includes matching dotted siblings', () => {
  const root = tempRoot()

  writeAgent(
    root,
    'frontend/.agentplan/agents/reviewer.md',
    'name: reviewer\ndescription: d',
  )
  writeAgent(
    root,
    'frontend.docs/.agentplan/agents/planner.md',
    'name: planner\ndescription: d',
  )

  const result = resolveCustomAgents({
    rootDir: root,
    sources: ['*/.agentplan/agents/*.md'],
  })

  expect(result.diagnostics).toEqual([])
  expect(result.agents.map((agent) => agent.name)).toEqual([
    'planner',
    'reviewer',
  ])
})

test('duplicate agent names in matching dotted siblings remain errors', () => {
  const root = tempRoot()

  for (const directory of ['frontend', 'frontend.docs']) {
    writeAgent(
      root,
      `${directory}/.agentplan/agents/reviewer.md`,
      'name: reviewer\ndescription: d',
    )
  }

  const result = resolveCustomAgents({
    rootDir: root,
    sources: ['*/.agentplan/agents/*.md'],
  })

  expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
    'custom-agent-duplicate-name',
  ])
  expect(result.agents.map((agent) => agent.name)).toEqual(['reviewer'])
})
