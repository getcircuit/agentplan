import fs from 'node:fs'
import { vol } from 'memfs'
import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('node:fs', async () => {
  const { fs: memfs } = await import('memfs')
  return {
    default: memfs,
    ...memfs,
  }
})

vi.mock('node:os', () => ({
  default: { homedir: () => '/home/agent' },
  homedir: () => '/home/agent',
}))

beforeEach(() => {
  vol.reset()
  fs.mkdirSync('/workspace', { recursive: true })
  fs.mkdirSync('/home/agent', { recursive: true })
})

import { generate } from './generate.ts'
import { list } from './list.ts'
import {
  createAgentplanWorkspace,
  executeGenerateResult,
} from '#test/utils/agentplan-fixtures.ts'

test('list returns null when lock is missing', () => {
  const { configPath } = createAgentplanWorkspace()

  expect(list({ configPath })).toBeNull()
})

test('list returns sources and harnesses from disk', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
      harnesses: { claude: true },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  executeGenerateResult(configPath, generate({ configPath }))

  const result = list({ configPath })

  expect(result).not.toBeNull()
  expect(result?.sources).toEqual([
    {
      origin: 'user',
      path: 'doc.md',
    },
  ])
  expect(result?.harnesses.claude).toMatchObject({ active: true })
})

test('list returns null when explicit lock is null', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  expect(list({ configPath, lock: null })).toBeNull()
})
