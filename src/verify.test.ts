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
import { verify } from './verify.ts'
import {
  createAgentplanWorkspace,
  executeGenerateResult,
} from '#test/utils/agentplan-fixtures.ts'

function runVerify(configPath: string) {
  const result = verify({ configPath })
  const status = result.errors.length > 0 ? 1 : 0
  const messages = [...result.errors, ...result.warnings]
  return { status, messages }
}

function generateToFs(configPath: string): void {
  executeGenerateResult(configPath, generate({ configPath }))
}

test('verify passes after a clean generate', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: ['doc.md'] },
    },
    sourceFiles: { 'doc.md': '# Doc' },
  })

  generateToFs(configPath)

  const { status } = runVerify(configPath)
  expect(status).toBe(0)
})

test('verify fails when AGENTS.md is missing', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.unlinkSync('/workspace/AGENTS.md')

  const { status } = runVerify(configPath)
  expect(status).toBe(1)
})

test('verify fails when config has unknown keys', () => {
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      unknownKey: true,
    } as Record<string, unknown>,
  })

  generateToFs(configPath)

  const { status, messages } = runVerify(configPath)
  expect(status).toBe(1)
  expect(messages.join('\n')).toContain('unknown key')
})

test('verify accepts the forward-compat mcp config key', () => {
  // Newer agentplan versions declare MCP servers under 'mcp' in the shared,
  // per-checkout agentplan.jsonc. Switching back to this version must not
  // hard-fail verify on a key the user cannot regenerate away.
  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      mcp: { servers: {} },
    } as Record<string, unknown>,
  })

  generateToFs(configPath)

  const { status, messages } = runVerify(configPath)
  expect(status).toBe(0)
  expect(messages.join('\n')).not.toContain('unknown key')
})

test('verify warns when lock is missing', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.unlinkSync('/workspace/agentplan.lock.json')

  const { messages } = runVerify(configPath)
  expect(messages.join('\n')).toContain('lock')
})

test('verify fails when AGENTS.md has wrong header', () => {
  const { configPath } = createAgentplanWorkspace()

  generateToFs(configPath)
  fs.writeFileSync('/workspace/AGENTS.md', '# Not generated\nCustom content')

  const { status, messages } = runVerify(configPath)
  expect(status).toBe(1)
  expect(messages.join('\n')).toContain('not a generated file')
})
