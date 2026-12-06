import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { buildContext, findWorkspaceConfig } from './context.ts'

const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = ['NO_COLOR', 'FORCE_COLOR', 'CI'] as const

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  vi.restoreAllMocks()

  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = savedEnv[key]
    }
  }
})

test('buildContext attaches a tui facade', () => {
  const ctx = buildContext({ flags: {}, positionals: [], format: undefined })

  expect(typeof ctx.tui.withSpinner).toBe('function')
  expect(typeof ctx.tui.task).toBe('function')
  expect(typeof ctx.tui.log).toBe('function')
  expect(typeof ctx.tui.style).toBe('function')
})

test('a non-TTY stderr yields a non-interactive facade', () => {
  // The tui is bound to process.stderr, which under the test runner (and in CI
  // and pipes) is not a real TTY, so the facade must report it cannot draw
  // spinners or redraws and primitives degrade to plain lines.
  expect(process.stderr.isTTY).not.toBe(true)

  const ctx = buildContext({ flags: {}, positionals: [], format: undefined })

  expect(ctx.tui.caps.interactive).toBe(false)
  expect(ctx.tui.stream).toBe(process.stderr)
})

test('building a context writes nothing to stdout', () => {
  const writeStdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)

  buildContext({ flags: {}, positionals: [], format: undefined })

  expect(writeStdout).not.toHaveBeenCalled()
})

test('config discovery finds an agentplan.json, and prefers agentplan.jsonc in the same folder', () => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-discovery-'))
  const inner = path.join(outer, 'inner')

  try {
    fs.mkdirSync(inner)
    fs.writeFileSync(path.join(inner, 'agentplan.json'), '{}\n')
    fs.writeFileSync(path.join(outer, 'agentplan.jsonc'), '{}\n')

    expect(findWorkspaceConfig(inner)).toBe(path.join(inner, 'agentplan.json'))

    fs.writeFileSync(path.join(inner, 'agentplan.jsonc'), '{}\n')

    expect(findWorkspaceConfig(inner)).toBe(path.join(inner, 'agentplan.jsonc'))
  } finally {
    fs.rmSync(outer, { recursive: true, force: true })
  }
})
