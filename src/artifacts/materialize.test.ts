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
