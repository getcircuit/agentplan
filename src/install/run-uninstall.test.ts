import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, test, vi } from 'vitest'
import { createTui } from '../cli/tui/index.ts'
import { confirmRemoval, runUninstall } from './run-uninstall.ts'

// These exercise the uninstall flow's framing and safety affordances: the
// dry-run report, the confirm prompt (proceed/abort), the non-interactive
// skip-prompt path, and that JSON output stays a single machine-readable object.

const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true })
  }

  vi.restoreAllMocks()
})

/**
 * Force `process.stdin.isTTY` for one test and restore it afterward, so the
 * prompt path is exercised deterministically regardless of how the suite is run
 * (a piped CI runner leaves stdin non-TTY; a local terminal leaves it TTY). The
 * confirm gate now reads the real stdin TTY state, so the tests must pin it.
 */
function withStdinTty<T>(isTty: boolean, fn: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')

  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: isTty,
  })

  return fn().finally(() => {
    if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor)
    else delete (process.stdin as { isTTY?: boolean }).isTTY
  })
}

/** Stand up an install root that looks like a real install. */
function makeInstall() {
  const base = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-run-uninstall-'),
  )

  tempRoots.push(base)
  const installRoot = path.join(base, 'root')
  const binDir = path.join(base, 'bin')
  const pkgDir = path.join(installRoot, 'pkg')
  const entry = path.join(pkgDir, 'dist', 'cli.mjs')

  fs.mkdirSync(path.dirname(entry), { recursive: true })
  fs.writeFileSync(entry, '#!/usr/bin/env node\n')
  fs.mkdirSync(binDir, { recursive: true })
  const binPath = path.join(binDir, 'agentplan')

  fs.symlinkSync(entry, binPath)
  fs.writeFileSync(
    path.join(installRoot, 'install.json'),
    `${JSON.stringify({ version: '0.1.0', binDir, binPath }, null, 2)}\n`,
  )

  return { installRoot, binPath, pkgDir }
}

type FakeStream = NodeJS.WriteStream & { written: string[] }

/** A write stream whose interactivity is configurable, like the install tests use. */
function fakeStream(isTTY: boolean): FakeStream {
  const written: string[] = []
  const stream = {
    written,
    isTTY,
    columns: 200,
    write(chunk: string) {
      written.push(chunk)

      return true
    },
  }

  return stream as unknown as FakeStream
}

/** Capture everything written to stdout via console.log during `fn`. */
async function captureStdout(fn: () => Promise<void>): Promise<string> {
  const lines: string[] = []
  const spy = vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => {
    lines.push(String(msg))
  })

  try {
    await fn()
  } finally {
    spy.mockRestore()
  }

  return lines.join('\n')
}

test('--dry-run reports the plan and mutates nothing', async () => {
  const { installRoot, binPath, pkgDir } = makeInstall()

  const out = await captureStdout(async () => {
    const code = await runUninstall({ installRoot, dryRun: true })

    expect(code).toBe(0)
  })

  expect(out).toContain('Would remove the self-hosted agentplan install:')
  // Nothing was touched.
  expect(fs.existsSync(pkgDir)).toBe(true)
  expect(fs.existsSync(path.join(installRoot, 'install.json'))).toBe(true)
  expect(fs.existsSync(binPath)).toBe(true)
})

test('a non-interactive run proceeds without prompting', async () => {
  const { installRoot, pkgDir } = makeInstall()
  const tui = createTui(fakeStream(false))
  const confirm = vi.fn()

  await withStdinTty(false, () =>
    captureStdout(async () => {
      const code = await runUninstall({ installRoot, tui, confirm })

      expect(code).toBe(0)
    }),
  )

  // The prompt was skipped and the install really was removed.
  expect(confirm).not.toHaveBeenCalled()
  expect(fs.existsSync(pkgDir)).toBe(false)
})

test('--yes skips the prompt even in an interactive TTY', async () => {
  const { installRoot, pkgDir } = makeInstall()
  const tui = createTui(fakeStream(true))
  const confirm = vi.fn()

  await captureStdout(async () => {
    await runUninstall({ installRoot, yes: true, tui, confirm })
  })

  expect(confirm).not.toHaveBeenCalled()
  expect(fs.existsSync(pkgDir)).toBe(false)
})

test('an interactive TTY prompts and aborts on a declined confirmation', async () => {
  const { installRoot, pkgDir } = makeInstall()
  const tui = createTui(fakeStream(true))
  const confirm = vi.fn().mockResolvedValue(false)

  // stdin must be a TTY too: the confirm gate reads readline's input stream.
  const out = await withStdinTty(true, () =>
    captureStdout(async () => {
      const code = await runUninstall({ installRoot, tui, confirm })

      expect(code).toBe(0)
    }),
  )

  expect(confirm).toHaveBeenCalledWith(installRoot)
  expect(out).toContain('Aborted. Nothing was removed.')
  // The abort left the install in place.
  expect(fs.existsSync(pkgDir)).toBe(true)
})

test('an interactive TTY removes when the confirmation is accepted', async () => {
  const { installRoot, pkgDir } = makeInstall()
  const tui = createTui(fakeStream(true))
  const confirm = vi.fn().mockResolvedValue(true)

  await withStdinTty(true, () =>
    captureStdout(async () => {
      await runUninstall({ installRoot, tui, confirm })
    }),
  )

  expect(confirm).toHaveBeenCalledOnce()
  expect(fs.existsSync(pkgDir)).toBe(false)
})

test('--json emits a single machine-readable object and never prompts', async () => {
  const { installRoot, pkgDir } = makeInstall()
  const tui = createTui(fakeStream(true))
  const confirm = vi.fn()

  const out = await captureStdout(async () => {
    await runUninstall({ installRoot, json: true, tui, confirm })
  })

  const parsed = JSON.parse(out)

  expect(parsed.removed).toBe(true)
  expect(confirm).not.toHaveBeenCalled()
  expect(fs.existsSync(pkgDir)).toBe(false)
})

test('reports nothing to remove and exits 0 when not installed', async () => {
  const base = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-run-uninstall-'),
  )

  tempRoots.push(base)
  const installRoot = path.join(base, 'root')

  fs.mkdirSync(installRoot, { recursive: true })

  const out = await captureStdout(async () => {
    const code = await runUninstall({ installRoot })

    expect(code).toBe(0)
  })

  expect(out).toContain('agentplan is not installed via the self-hosted')
})

// The real readline-backed prompt (the default confirm seam) drives its answer
// and abort paths through injected streams. Before the answered-guard fix, a
// typed `y` resolved false because rl.close() fired the close handler's abort
// before the answer callback resolved.
function drivePrompt(typed: string | null): Promise<boolean> {
  const input = new PassThrough()
  const output = new PassThrough()
  const answer = confirmRemoval('/tmp/agentplan/install', { input, output })

  if (typed === null) input.end()
  else input.write(typed)

  return answer
}

test('confirmRemoval resolves true when the user types y', async () => {
  expect(await drivePrompt('y\n')).toBe(true)
})

test('confirmRemoval resolves true for yes', async () => {
  expect(await drivePrompt('yes\n')).toBe(true)
})

test('confirmRemoval aborts (false) on n', async () => {
  expect(await drivePrompt('n\n')).toBe(false)
})

test('confirmRemoval aborts (false) on a bare newline, the default No', async () => {
  expect(await drivePrompt('\n')).toBe(false)
})

test('confirmRemoval aborts (false) on EOF rather than hanging', async () => {
  expect(await drivePrompt(null)).toBe(false)
})

test('confirmRemoval writes a prompt naming the install path', async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  let written = ''

  output.on('data', (chunk) => {
    written += chunk.toString()
  })
  const answer = confirmRemoval('/tmp/agentplan/install', { input, output })

  input.write('y\n')
  await answer
  expect(written).toContain(
    'Remove the agentplan install at /tmp/agentplan/install?',
  )
})
