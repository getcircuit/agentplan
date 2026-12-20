import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, onTestFinished, expect, test, vi } from 'vitest'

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

function discoveryWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-discovery-'))
  const home = path.join(root, 'home')
  const project = path.join(home, 'project')
  const nested = path.join(project, 'nested')
  fs.mkdirSync(nested, { recursive: true })
  fs.writeFileSync(path.join(home, 'agentplan.jsonc'), '{}')
  vi.stubEnv('HOME', home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
    fs.rmSync(root, { force: true, recursive: true })
  })
  return { root, home, project, nested }
}

test('does not climb into HOME from an unconfigured Git repo under HOME', () => {
  const { project } = discoveryWorkspace()
  fs.mkdirSync(path.join(project, '.git'))
  expect(findWorkspaceConfig(project)).toBeNull()
})

test('does not climb into HOME from a non-Git folder under HOME', () => {
  const { nested } = discoveryWorkspace()
  expect(findWorkspaceConfig(nested)).toBeNull()
})

test.each(['directory', 'file'])(
  'stops at a .git %s and ignores an enclosing config',
  (kind) => {
    const { project, nested } = discoveryWorkspace()
    fs.writeFileSync(path.join(project, 'agentplan.jsonc'), '{}')
    const marker = path.join(nested, '.git')
    if (kind === 'directory') fs.mkdirSync(marker)
    else fs.writeFileSync(marker, 'gitdir: ../metadata')
    expect(findWorkspaceConfig(nested)).toBeNull()
  },
)

test('finds the Git root config from a nested monorepo subfolder', () => {
  const { project, nested } = discoveryWorkspace()
  fs.mkdirSync(path.join(project, '.git'))
  const config = path.join(project, 'agentplan.jsonc')
  fs.writeFileSync(config, '{}')
  expect(findWorkspaceConfig(nested)).toBe(config)
})

test('finds the home config when run in HOME itself, including a Git HOME', () => {
  const { home } = discoveryWorkspace()
  const config = path.join(home, 'agentplan.jsonc')
  expect(findWorkspaceConfig(home)).toBe(config)
  fs.mkdirSync(path.join(home, '.git'))
  expect(findWorkspaceConfig(home)).toBe(config)
})

test('finds a project config from a nested non-Git subfolder', () => {
  const { project, nested } = discoveryWorkspace()
  const config = path.join(project, 'agentplan.json')
  fs.writeFileSync(config, '{}')
  expect(findWorkspaceConfig(nested)).toBe(config)
})

test('treats a symlinked HOME as the boundary and preserves caller spelling', () => {
  const { root, home, nested } = discoveryWorkspace()
  const alias = path.join(root, 'alias')
  fs.symlinkSync(home, alias, 'dir')
  vi.stubEnv('HOME', alias)
  expect(findWorkspaceConfig(nested)).toBeNull()
  expect(findWorkspaceConfig(alias)).toBe(path.join(alias, 'agentplan.jsonc'))
})
