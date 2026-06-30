import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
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
