import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { emptyOperations, materializeArtifacts } from './materialize.ts'
import { hashText } from '../validation.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-artifacts-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

test('reports a byte-identical file write as unchanged and leaves its mtime alone', () => {
  const content = 'managed instructions\n'
  const filePath = path.join(rootDir, '.junie/guidelines.md')
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
  const originalMtime = fs.statSync(filePath).mtimeMs

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: '.junie/guidelines.md',
    content,
    previousContentHash: hashText(content),
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.junie/guidelines.md',
      operation: 'write',
      result: 'unchanged',
    },
  ])
  // The skipped write preserves the file's mtime, proving nothing was written.
  expect(fs.statSync(filePath).mtimeMs).toBe(originalMtime)
})

test('declines an operation whose path escapes the root, leaving the outside file untouched', () => {
  // Defense in depth: artifacts are parsed with a containment guard, but if an
  // escaping path ever reaches the executor (a regressed caller, a hand-edited
  // or corrupt lock), it must never write or unlink outside the workspace root.
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-outside-'),
  )
  const victimPath = path.join(outsideDir, 'victim.txt')
  const victimContent = 'do not touch\n'
  fs.writeFileSync(victimPath, victimContent)
  const escape = path.join('..', path.basename(outsideDir), 'victim.txt')

  try {
    const operations = emptyOperations()
    operations.removals.push({
      rootRelativePath: escape,
      previousContentHash: hashText(victimContent),
      prune: false,
    })
    operations.writes.push({
      rootRelativePath: escape,
      content: 'overwritten\n',
      previousContentHash: hashText(victimContent),
    })

    const outcomes = materializeArtifacts({ operations, rootDir })

    expect(outcomes.every((o) => o.result === 'declined')).toBe(true)
    // The file outside the root survives both the removal and the write.
    expect(fs.existsSync(victimPath)).toBe(true)
    expect(fs.readFileSync(victimPath, 'utf8')).toBe(victimContent)
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('writes a file whose content drifted from the desired bytes', () => {
  const previousContent = 'old instructions\n'
  const desiredContent = 'new instructions\n'
  const filePath = path.join(rootDir, 'AGENTS-copy.md')
  fs.writeFileSync(filePath, previousContent)

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: 'AGENTS-copy.md',
    content: desiredContent,
    previousContentHash: hashText(previousContent),
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: 'AGENTS-copy.md',
      operation: 'write',
      result: 'applied',
    },
  ])
  expect(fs.readFileSync(filePath, 'utf8')).toBe(desiredContent)
})

test('an applied write leaves no temp file behind', () => {
  // executeWrite goes through writeAtomic (temp file + rename). After a
  // successful write the temp sibling must be gone: a leftover .tmp-* file
  // would mean the rename never ran, i.e. the write was not atomic.
  const filePath = path.join(rootDir, 'managed.json')
  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: 'managed.json',
    content: '{"ok":true}\n',
  })

  materializeArtifacts({ operations, rootDir })

  expect(fs.readFileSync(filePath, 'utf8')).toBe('{"ok":true}\n')
  const leftovers = fs
    .readdirSync(rootDir)
    .filter((name) => name.startsWith('managed.json.tmp-'))
  expect(leftovers).toEqual([])
})

test('reports a symlink already pointing at the desired target as unchanged', () => {
  const linkPath = path.join(rootDir, '.claude/skills/example')
  fs.mkdirSync(path.dirname(linkPath), { recursive: true })
  fs.symlinkSync('../../sources/example', linkPath)

  const operations = emptyOperations()
  operations.linkWrites.push({
    rootRelativePath: '.claude/skills/example',
    target: '../../sources/example',
    acceptedTargets: [],
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.claude/skills/example',
      operation: 'link',
      result: 'unchanged',
    },
  ])
  expect(fs.readlinkSync(linkPath)).toBe('../../sources/example')
})

test('declines a write whose file drifted from the proof since planning', () => {
  // The proof captured at plan time no longer matches the on-disk content (a
  // user edit landed between planning and materialization). The executor
  // leaves the file untouched and reports the decline, which the generate
  // report renders as a 'preserved' row.
  const plannedProof = hashText('content the planner saw\n')
  const driftedContent = 'content the user wrote afterward\n'
  const filePath = path.join(rootDir, 'CLAUDE.md')
  fs.writeFileSync(filePath, driftedContent)

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: 'CLAUDE.md',
    content: 'content the generator wants\n',
    previousContentHash: plannedProof,
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: 'CLAUDE.md',
      operation: 'write',
      result: 'declined',
    },
  ])
  expect(fs.readFileSync(filePath, 'utf8')).toBe(driftedContent)
})

test('retargets a managed symlink and reports it applied', () => {
  const linkPath = path.join(rootDir, '.claude/skills/example')
  fs.mkdirSync(path.dirname(linkPath), { recursive: true })
  fs.symlinkSync('../../old-sources/example', linkPath)

  const operations = emptyOperations()
  operations.linkWrites.push({
    rootRelativePath: '.claude/skills/example',
    target: '../../sources/example',
    acceptedTargets: ['../../old-sources/example'],
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.claude/skills/example',
      operation: 'link',
      result: 'applied',
    },
  ])
  expect(fs.readlinkSync(linkPath)).toBe('../../sources/example')
})
