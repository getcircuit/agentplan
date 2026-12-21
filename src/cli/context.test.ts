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

/**
 * Builds a fake home folder in a temp dir, points `os.homedir()` at it, runs
 * the scenario, then removes the folder.
 */
function withFakeHome(run: (home: string) => void) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-home-')),
  )
  const home = path.join(root, 'home')

  fs.mkdirSync(home)
  vi.spyOn(os, 'homedir').mockReturnValue(home)

  try {
    run(home)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('a command run in a Git repo inside a workspace folder finds the workspace config', () => {
  withFakeHome((home) => {
    const workspace = path.join(home, 'projects', 'workspace')
    const childRepo = path.join(workspace, 'web-app', 'src')

    fs.mkdirSync(path.join(workspace, 'web-app', '.git'), { recursive: true })
    fs.mkdirSync(childRepo, { recursive: true })
    fs.writeFileSync(path.join(workspace, 'agentplan.jsonc'), '{}\n')

    expect(findWorkspaceConfig(childRepo)).toBe(
      path.join(workspace, 'agentplan.jsonc'),
    )
  })
})

test('a command run in an unconfigured project under home never finds the home config', () => {
  withFakeHome((home) => {
    const project = path.join(home, 'projects', 'app')

    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(home, 'agentplan.jsonc'), '{}\n')

    expect(findWorkspaceConfig(project)).toBeNull()
  })
})

test('a command run in the home folder finds the home config', () => {
  withFakeHome((home) => {
    fs.writeFileSync(path.join(home, 'agentplan.jsonc'), '{}\n')

    expect(findWorkspaceConfig(home)).toBe(path.join(home, 'agentplan.jsonc'))
  })
})

test('a home folder reached through a symlink still stops the search', () => {
  withFakeHome((home) => {
    const linkedHome = path.join(path.dirname(home), 'linked-home')
    const project = path.join(home, 'app')

    fs.symlinkSync(home, linkedHome)
    fs.mkdirSync(project)
    fs.writeFileSync(path.join(home, 'agentplan.jsonc'), '{}\n')
    vi.spyOn(os, 'homedir').mockReturnValue(linkedHome)

    expect(findWorkspaceConfig(project)).toBeNull()
  })
})
