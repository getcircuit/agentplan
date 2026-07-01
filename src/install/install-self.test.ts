import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { createTui } from '../cli/tui/index.ts'
import { installSelf } from './install-self.ts'
import { uninstall } from './uninstall.ts'

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { force: true, recursive: true })
  }
})

const VERSION = '9.9.9'

/**
 * Build a minimal extracted package dir (package.json + a stub dist/cli.mjs) for
 * installSelf's `from`. The entry's bytes do not matter because tests inject
 * verifyEntry; the file just has to exist so staging copies a real tree.
 */
function makePackage(): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-install-src-'))

  tempRoots.push(base)
  const pkg = path.join(base, 'package')

  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
  fs.writeFileSync(
    path.join(pkg, 'package.json'),
    JSON.stringify({ name: 'agentplan', version: VERSION }),
  )
  fs.writeFileSync(path.join(pkg, 'dist', 'cli.mjs'), '#!/usr/bin/env node\n')

  return pkg
}

function makeDirs(): { installRoot: string; binDir: string; binPath: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-install-dst-'))

  tempRoots.push(base)
  const installRoot = path.join(base, 'root')
  const binDir = path.join(base, 'bin')

  return { installRoot, binDir, binPath: path.join(binDir, 'agentplan') }
}

/**
 * A verifyEntry seam that forces the launcher fallback.
 *
 * The installer verifies three times: the staged concrete `.mjs` (pre-publish,
 * must pass), then the bin entry as a symlink (must fail to trigger fallback),
 * then the bin entry as a launcher (must pass). A launcher carries `exec node`;
 * a bare symlink does not. The staged `.mjs` is a regular file, not a symlink,
 * so distinguishing a symlink (lstat) from everything else cleanly forces only
 * the symlinked bin entry to fail, mirroring the real Node-resolve quirk the
 * fallback exists for.
 */
function launcherForcingVerify(entryPath: string): string | null {
  let lstat: fs.Stats | null = null

  try {
    lstat = fs.lstatSync(entryPath)
  } catch {
    lstat = null
  }

  // A symlinked bin entry fails to report its version (the quirk we simulate).
  if (lstat?.isSymbolicLink()) return null
  // A launcher script reports the version.
  if (lstat?.isFile()) {
    const contents = fs.readFileSync(entryPath, 'utf8')

    if (contents.includes('exec node')) return VERSION
  }

  // The staged concrete .mjs entry (regular file, not a launcher): version.
  return VERSION
}

test('a launcher-based install records the launcher mechanism in install.json', async () => {
  const pkg = makePackage()
  const { installRoot, binDir, binPath } = makeDirs()

  const result = await installSelf({
    from: pkg,
    installRoot,
    binDir,
    verifyEntry: launcherForcingVerify,
    log: () => {},
  })

  expect(result.binMechanism).toBe('launcher')
  // The placed entry is a regular file launcher carrying the marker.
  expect(fs.lstatSync(binPath).isSymbolicLink()).toBe(false)
  const launcher = fs.readFileSync(binPath, 'utf8')

  expect(launcher).toContain('# agentplan-managed-launcher')

  const metadata = JSON.parse(
    fs.readFileSync(path.join(installRoot, 'install.json'), 'utf8'),
  )

  expect(metadata.binMechanism).toBe('launcher')
})

test('a launcher-based install can be reinstalled without --force', async () => {
  const pkg = makePackage()
  const { installRoot, binDir, binPath } = makeDirs()

  await installSelf({
    from: pkg,
    installRoot,
    binDir,
    verifyEntry: launcherForcingVerify,
    log: () => {},
  })

  // The second install must recognize its own launcher as managed and not
  // refuse to overwrite it. Before the fix this hard-failed as "foreign".
  await expect(
    installSelf({
      from: pkg,
      installRoot,
      binDir,
      verifyEntry: launcherForcingVerify,
      log: () => {},
    }),
  ).resolves.toMatchObject({ binMechanism: 'launcher' })

  expect(fs.readFileSync(binPath, 'utf8')).toContain(
    '# agentplan-managed-launcher',
  )
})

test('a launcher-based install is uninstalled cleanly', async () => {
  const pkg = makePackage()
  const { installRoot, binDir, binPath } = makeDirs()

  await installSelf({
    from: pkg,
    installRoot,
    binDir,
    verifyEntry: launcherForcingVerify,
    log: () => {},
  })

  const result = uninstall({ installRoot })

  expect(result.removed).toBe(true)
  // The launcher was recognized as ours and removed, not orphaned as foreign.
  expect(result.binRemoved).toBe(true)
  expect(result.foreignBin).toBe(false)
  expect(fs.existsSync(binPath)).toBe(false)
  expect(fs.existsSync(path.join(installRoot, 'pkg'))).toBe(false)
})

test('a symlink-based install still records and recognizes the symlink mechanism', async () => {
  const pkg = makePackage()
  const { installRoot, binDir, binPath } = makeDirs()

  // Default verify path: symlink to the staged/published .mjs reports the
  // version, so the symlink mechanism is used.
  const result = await installSelf({
    from: pkg,
    installRoot,
    binDir,
    verifyEntry: () => VERSION,
    log: () => {},
  })

  expect(result.binMechanism).toBe('symlink')
  expect(fs.lstatSync(binPath).isSymbolicLink()).toBe(true)

  const metadata = JSON.parse(
    fs.readFileSync(path.join(installRoot, 'install.json'), 'utf8'),
  )

  expect(metadata.binMechanism).toBe('symlink')

  // Reinstall is accepted (the symlink is recognized as managed).
  await expect(
    installSelf({
      from: pkg,
      installRoot,
      binDir,
      verifyEntry: () => VERSION,
      log: () => {},
    }),
  ).resolves.toMatchObject({ binMechanism: 'symlink' })

  expect(uninstall({ installRoot }).binRemoved).toBe(true)
})

test('refuses a foreign regular file at the bin path without --force', async () => {
  const pkg = makePackage()
  const { installRoot, binDir, binPath } = makeDirs()

  fs.mkdirSync(binDir, { recursive: true })
  // A user's own script (no managed marker) must be protected.
  fs.writeFileSync(binPath, '#!/bin/sh\necho mine\n', { mode: 0o755 })

  await expect(
    installSelf({
      from: pkg,
      installRoot,
      binDir,
      verifyEntry: () => VERSION,
      log: () => {},
    }),
  ).rejects.toThrow(/refusing to overwrite/)

  // Untouched.
  expect(fs.readFileSync(binPath, 'utf8')).toContain('echo mine')
})

test('an unmarked launcher pointing into the root is treated as foreign', async () => {
  const pkg = makePackage()
  const { installRoot, binDir, binPath } = makeDirs()

  fs.mkdirSync(binDir, { recursive: true })
  // A script that references the install root but lacks the managed marker is
  // NOT ours: the marker is what distinguishes a managed launcher.
  fs.writeFileSync(
    binPath,
    `#!/bin/sh\nexec node '${path.join(installRoot, 'pkg', 'dist', 'cli.mjs')}' "$@"\n`,
    { mode: 0o755 },
  )

  await expect(
    installSelf({
      from: pkg,
      installRoot,
      binDir,
      verifyEntry: () => VERSION,
      log: () => {},
    }),
  ).rejects.toThrow(/refusing to overwrite/)
})

type FakeStream = NodeJS.WriteStream & { written: string[] }

// A write stream whose interactivity is configurable, so a test can drive the
// TUI down the non-interactive (plain line) path. install-self renders status to
// stderr through such a stream; stdout stays the command's payload.
function fakeStream(isTTY: boolean, columns = 200): FakeStream {
  const written: string[] = []
  const stream = {
    written,
    isTTY,
    columns,
    write(chunk: string) {
      written.push(chunk)

      return true
    },
  }

  return stream as unknown as FakeStream
}

test('frames each install block as a plain step line on a non-TTY stream', async () => {
  const pkg = makePackage()
  const { installRoot } = makeDirs()
  const { binDir } = makeDirs()
  const stream = fakeStream(false)

  await installSelf({
    from: pkg,
    installRoot,
    binDir,
    verifyEntry: () => VERSION,
    tui: createTui(stream),
    log: () => {},
  })

  const output = stream.written.join('')

  // The previously-silent blocks are now named steps, so a mid-install failure
  // is attributed to the step instead of a bare throw after silence.
  expect(output).toContain('Staging package\n')
  expect(output).toContain('Verifying staged build\n')
  expect(output).toContain('Publishing\n')
  expect(output).toContain('Wiring bin entry\n')
  // Non-interactive: plain lines, no spinner frames or percentages.
  expect(output).not.toContain('%')
})

test('notes the launcher fallback with a contextual line', async () => {
  const pkg = makePackage()
  const { installRoot } = makeDirs()
  const { binDir } = makeDirs()
  const stream = fakeStream(false)

  await installSelf({
    from: pkg,
    installRoot,
    binDir,
    verifyEntry: launcherForcingVerify,
    tui: createTui(stream),
    log: () => {},
  })

  // When the symlink does not resolve agentplan's version, the switch to a
  // launcher is explained rather than silent.
  expect(stream.written.join('')).toMatch(/launcher script instead/i)
})

test('without a Tui the steps stay silent (the self-update and test path)', async () => {
  const pkg = makePackage()
  const { installRoot } = makeDirs()
  const { binDir } = makeDirs()
  const guidance: string[] = []

  await installSelf({
    from: pkg,
    installRoot,
    binDir,
    verifyEntry: () => VERSION,
    log: (message) => guidance.push(message),
  })

  // The buffered guidance is unchanged: the step framing is a Tui-only surface,
  // so callers that wrap installSelf (self-update) are not double-framed.
  const buffered = guidance.join('\n')

  expect(buffered).not.toContain('Staging package')
  expect(buffered).not.toContain('Publishing')
  expect(buffered).toContain(`agentplan ${VERSION} installed`)
})

/** Restore an env var to a captured value, deleting it when it was unset. */
function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}

// The tests below omit `binDir` on purpose, so the real selectBinDir() runs
// against a controlled HOME. This exercises end to end the case a user hits on a
// fresh machine: no ~/.local/bin, nothing on PATH. selectBinDir resolves home via
// os.homedir(), which honors $HOME, so setting HOME to a temp dir keeps the probe
// off the real home directory.
test('with no user bin on PATH, the default install creates ~/.local/bin and configures PATH in the shell rc', async () => {
  const pkg = makePackage()
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-install-home-'))

  tempRoots.push(home)
  const installRoot = path.join(home, 'install-root')
  const guidance: string[] = []

  const savedHome = process.env.HOME
  const savedPath = process.env.PATH
  const savedShell = process.env.SHELL
  const savedZdotdir = process.env.ZDOTDIR

  try {
    // A fresh home with no ~/.local/bin or ~/bin, and a PATH that contains
    // neither: the exact "user has no local bin" starting point. A zsh SHELL so
    // configurePath targets ~/.zshrc; clear ZDOTDIR so it resolves under HOME.
    process.env.HOME = home
    process.env.PATH = '/usr/bin'
    process.env.SHELL = '/bin/zsh'
    delete process.env.ZDOTDIR

    const result = await installSelf({
      from: pkg,
      installRoot,
      verifyEntry: () => VERSION,
      log: (message) => guidance.push(message),
    })

    const expectedBinDir = path.join(home, '.local', 'bin')
    const zshrc = path.join(home, '.zshrc')

    // The fallback created ~/.local/bin and wired the entry into it.
    expect(result.binDir).toBe(expectedBinDir)
    expect(result.onPath).toBe(false)
    expect(fs.existsSync(expectedBinDir)).toBe(true)
    expect(fs.existsSync(path.join(expectedBinDir, 'agentplan'))).toBe(true)

    // Auto-config default-on: the installer wrote the managed block into ~/.zshrc
    // and recorded the rc in the result so uninstall can undo it.
    expect(result.pathConfig).toEqual({ file: zshrc })
    const rc = fs.readFileSync(zshrc, 'utf8')

    expect(rc).toContain('# >>> agentplan PATH (managed) >>>')
    expect(rc).toContain(`export PATH="${expectedBinDir}:$PATH"`)

    // install.json also records the pathConfig for uninstall.
    const metadata = JSON.parse(
      fs.readFileSync(path.join(installRoot, 'install.json'), 'utf8'),
    )

    expect(metadata.pathConfig).toEqual({ file: zshrc })

    // The guidance says it added PATH and how to pick it up now.
    const buffered = guidance.join('\n')

    expect(buffered).toContain(
      `Added ${expectedBinDir} to your PATH in ${zshrc}.`,
    )
    expect(buffered).toContain('Open a new terminal')
    expect(buffered).not.toContain('is not on your PATH')
  } finally {
    restoreEnv('HOME', savedHome)
    restoreEnv('PATH', savedPath)
    restoreEnv('SHELL', savedShell)
    restoreEnv('ZDOTDIR', savedZdotdir)
  }
})

test('modifyPath: false skips editing the shell rc and prints manual PATH guidance', async () => {
  const pkg = makePackage()
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-install-home-'))

  tempRoots.push(home)
  const installRoot = path.join(home, 'install-root')
  const guidance: string[] = []

  const savedHome = process.env.HOME
  const savedPath = process.env.PATH
  const savedShell = process.env.SHELL

  try {
    process.env.HOME = home
    process.env.PATH = '/usr/bin'
    process.env.SHELL = '/bin/zsh'

    const result = await installSelf({
      from: pkg,
      installRoot,
      modifyPath: false,
      verifyEntry: () => VERSION,
      log: (message) => guidance.push(message),
    })

    const expectedBinDir = path.join(home, '.local', 'bin')

    // Opt-out: no rc was written, nothing was recorded.
    expect(result.pathConfig).toBeUndefined()
    expect(fs.existsSync(path.join(home, '.zshrc'))).toBe(false)

    // It falls back to the printed manual guidance.
    const buffered = guidance.join('\n')

    expect(buffered).toContain(`${expectedBinDir} is not on your PATH.`)
    expect(buffered).toContain('This session:')
    expect(buffered).toContain('Make it permanent:')
  } finally {
    restoreEnv('HOME', savedHome)
    restoreEnv('PATH', savedPath)
    restoreEnv('SHELL', savedShell)
  }
})

test('with ~/.local/bin already on PATH, the default install uses it and prints no PATH guidance', async () => {
  const pkg = makePackage()
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-install-home-'))

  tempRoots.push(home)
  const localBin = path.join(home, '.local', 'bin')

  fs.mkdirSync(localBin, { recursive: true })
  const installRoot = path.join(home, 'install-root')
  const guidance: string[] = []

  const savedHome = process.env.HOME
  const savedPath = process.env.PATH

  try {
    process.env.HOME = home
    process.env.PATH = `${localBin}${path.delimiter}/usr/bin`

    const result = await installSelf({
      from: pkg,
      installRoot,
      verifyEntry: () => VERSION,
      log: (message) => guidance.push(message),
    })

    expect(result.binDir).toBe(localBin)
    expect(result.onPath).toBe(true)
    // Already on PATH: no rc was edited and nothing was recorded.
    expect(result.pathConfig).toBeUndefined()
    expect(fs.existsSync(path.join(home, '.zshrc'))).toBe(false)

    const buffered = guidance.join('\n')

    expect(buffered).toContain(`agentplan ${VERSION} installed`)
    expect(buffered).not.toContain('is not on your PATH')
    expect(buffered).not.toContain('Added')
  } finally {
    restoreEnv('HOME', savedHome)
    restoreEnv('PATH', savedPath)
  }
})
