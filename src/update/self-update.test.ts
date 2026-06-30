import childProcess from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import type { AgentplanRelease } from './release.ts'
import { runSelfUpdate } from './self-update.ts'
import type { ResolvedInstallLocation } from '../install/locate-install.ts'

// These exercise the update orchestration through its injected seams: version
// gating (no-op / downgrade), location resolution, manifest verification, and
// the download -> verify -> extract -> install flow. The checksum verify and tar
// extract run for real against a fixture tarball; only the network download and
// the install itself are stubbed. The live gh-release path is covered separately
// once a real release exists.

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { force: true, recursive: true })
  }
})

function release(version: string): AgentplanRelease {
  return {
    tagName: `v${version}`,
    version,
    url: `https://example.test/${version}`,
  }
}

// A managed location seam so the update does not depend on the test runner's own
// module path. The install itself is stubbed, so the paths are nominal.
function managedLocation(): ResolvedInstallLocation {
  return {
    fromManaged: true,
    installRoot: '/managed/root',
    binDir: '/managed/bin',
    binMechanism: 'symlink',
  }
}

// Build a real npm-style tarball (contents under package/) plus its sha256, so
// the verify and extract steps run against genuine bytes.
function buildTarball(version: string): { tarball: string; sha256: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-su-src-'))

  tempRoots.push(dir)
  const pkg = path.join(dir, 'package')

  fs.mkdirSync(pkg, { recursive: true })
  fs.writeFileSync(
    path.join(pkg, 'package.json'),
    JSON.stringify({ name: 'agentplan', version }),
  )
  const tarball = path.join(dir, `agentplan-${version}.tgz`)
  const tar = childProcess.spawnSync(
    'tar',
    ['-czf', tarball, '-C', dir, 'package'],
    { encoding: 'utf8' },
  )

  expect(tar.status, tar.stderr).toBe(0)
  const sha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(tarball))
    .digest('hex')

  return { tarball, sha256 }
}

// Build a tarball whose listing contains an entry that escapes the extraction
// dir. Used to exercise the path-traversal guard. The sha is computed honestly
// so the guard (not the checksum) is what rejects it.
function buildEvilTarball(version: string): {
  tarball: string
  sha256: string
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-su-evil-'))

  tempRoots.push(dir)
  const pkg = path.join(dir, 'package')

  fs.mkdirSync(pkg, { recursive: true })
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version }))
  // A sibling file referenced through a parent-escaping member path.
  fs.writeFileSync(path.join(dir, 'escape'), 'pwned\n')
  const tarball = path.join(dir, `agentplan-${version}.tgz`)
  // Add the package tree, then add the escaping member spelled package/../escape.
  const tar = childProcess.spawnSync(
    'tar',
    ['-czf', tarball, '-C', dir, 'package', 'package/../escape'],
    { cwd: dir, encoding: 'utf8' },
  )

  expect(tar.status, tar.stderr).toBe(0)
  const sha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(tarball))
    .digest('hex')

  return { tarball, sha256 }
}

type DownloaderOptions = {
  /** Override the sidecar hash (defaults to the fixture's real sha). */
  sidecarSha?: string
  /** Override the manifest sha (defaults to the fixture's real sha). */
  manifestSha?: string
  /** Override the manifest asset name (defaults to the matching tarball name). */
  manifestAsset?: string
  /** Omit the manifest entirely (simulate an older release without one). */
  omitManifest?: boolean
}

// A downloadAsset seam that serves a prepared tarball, a sha256 sidecar, and a
// release manifest from a fixture. Overrides let a test introduce a mismatch or
// drop the manifest.
function fakeDownloader(
  version: string,
  fixture: { tarball: string; sha256: string },
  opts: DownloaderOptions = {},
) {
  const tarballName = `agentplan-${version}.tgz`

  return (options: { assetName: string; destinationDir: string }) => {
    const dest = path.join(options.destinationDir, options.assetName)

    if (options.assetName.endsWith('.sha256')) {
      fs.writeFileSync(
        dest,
        `${opts.sidecarSha ?? fixture.sha256}  ${tarballName}\n`,
      )
    } else if (options.assetName.endsWith('.release.json')) {
      if (opts.omitManifest) {
        throw new Error('no manifest for this release')
      }

      fs.writeFileSync(
        dest,
        JSON.stringify({
          version,
          tag: `v${version}`,
          cli: {
            asset: opts.manifestAsset ?? tarballName,
            sha256: opts.manifestSha ?? fixture.sha256,
          },
        }),
      )
    } else if (options.assetName.endsWith('.tgz')) {
      fs.copyFileSync(fixture.tarball, dest)
    } else {
      throw new Error(`unexpected asset request: ${options.assetName}`)
    }

    return { localPath: dest }
  }
}

test('reports no update with null bin fields when already current', async () => {
  let installed = false
  const result = await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.2.0'),
    downloadAsset: () => {
      throw new Error('must not download when already current')
    },
    runInstall: async () => {
      installed = true

      return {
        version: '1.2.0',
        binPath: '/x',
        binMechanism: 'symlink',
        onPath: true,
      }
    },
    log: () => {},
  })

  expect(result.updated).toBe(false)
  expect(installed).toBe(false)
  // The bin fields do not apply when nothing was installed; they are null, not
  // fabricated.
  expect(result.binPath).toBeNull()
  expect(result.binMechanism).toBeNull()
  expect(result.onPath).toBeNull()
})

test('rejects a downgrade unless forced', async () => {
  await expect(
    runSelfUpdate({
      currentVersion: '2.0.0',
      readRelease: () => release('1.0.0'),
      downloadAsset: () => {
        throw new Error('must not download on a rejected downgrade')
      },
      log: () => {},
    }),
  ).rejects.toMatchObject({ code: 'downgrade_rejected' })
})

test('downloads, verifies, extracts, and installs a newer release', async () => {
  const fixture = buildTarball('1.3.0')
  let installArgs: { from: string; installRoot?: string; binDir?: string } = {
    from: '',
  }

  const result = await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.3.0'),
    resolveLocation: managedLocation,
    downloadAsset: fakeDownloader('1.3.0', fixture),
    runInstall: async ({ from, installRoot, binDir }) => {
      installArgs = { from, installRoot, binDir }
      // install-self receives the extracted package root (contents under package/).
      expect(fs.existsSync(path.join(from, 'package.json'))).toBe(true)

      return {
        version: '1.3.0',
        binPath: '/managed/bin/agentplan',
        binMechanism: 'symlink',
        onPath: true,
      }
    },
    log: () => {},
  })

  expect(result.updated).toBe(true)
  expect(result.installedVersion).toBe('1.3.0')
  expect(installArgs.from).toMatch(/package$/)
})

test('threads the recorded install location into the install', async () => {
  const fixture = buildTarball('1.3.0')
  let seen: { installRoot?: string; binDir?: string } = {}

  await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.3.0'),
    resolveLocation: () => ({
      fromManaged: true,
      installRoot: '/custom/install/root',
      binDir: '/home/me/bin',
      binMechanism: 'launcher',
    }),
    downloadAsset: fakeDownloader('1.3.0', fixture),
    runInstall: async ({ installRoot, binDir }) => {
      seen = { installRoot, binDir }

      return {
        version: '1.3.0',
        binPath: '/home/me/bin/agentplan',
        binMechanism: 'launcher',
        onPath: true,
      }
    },
    log: () => {},
  })
  // The custom root and bin dir recorded in install.json must reach the install,
  // not the default location.
  expect(seen.installRoot).toBe('/custom/install/root')
  expect(seen.binDir).toBe('/home/me/bin')
})

test('warns and uses the default root when not from a managed install', async () => {
  const fixture = buildTarball('1.3.0')
  const messages: string[] = []
  let seenRoot: string | undefined

  await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.3.0'),
    resolveLocation: () => ({
      fromManaged: false,
      installRoot: '/default/root',
    }),
    downloadAsset: fakeDownloader('1.3.0', fixture),
    runInstall: async ({ installRoot, binDir }) => {
      seenRoot = installRoot
      // No recorded bin dir for a non-managed origin; installer picks the default.
      expect(binDir).toBeUndefined()

      return {
        version: '1.3.0',
        binPath: '/default/root/agentplan',
        binMechanism: 'symlink',
        onPath: true,
      }
    },
    log: (m) => messages.push(m),
  })
  expect(seenRoot).toBe('/default/root')
  expect(messages.join('\n')).toMatch(/not from a managed/i)
})

test('aborts without installing when the downloaded checksum does not match', async () => {
  const fixture = buildTarball('1.3.0')
  let installed = false

  await expect(
    runSelfUpdate({
      currentVersion: '1.2.0',
      readRelease: () => release('1.3.0'),
      resolveLocation: managedLocation,
      // Sidecar and manifest agree with each other but not with the real bytes.
      downloadAsset: fakeDownloader('1.3.0', fixture, {
        sidecarSha: 'd'.repeat(64),
        manifestSha: 'd'.repeat(64),
      }),
      runInstall: async () => {
        installed = true

        return {
          version: '1.3.0',
          binPath: '/x',
          binMechanism: 'symlink',
          onPath: true,
        }
      },
      log: () => {},
    }),
  ).rejects.toMatchObject({ code: 'checksum_mismatch' })
  expect(installed).toBe(false)
})

test('aborts when the release manifest is missing', async () => {
  const fixture = buildTarball('1.3.0')
  let installed = false

  await expect(
    runSelfUpdate({
      currentVersion: '1.2.0',
      readRelease: () => release('1.3.0'),
      resolveLocation: managedLocation,
      downloadAsset: fakeDownloader('1.3.0', fixture, { omitManifest: true }),
      runInstall: async () => {
        installed = true

        return {
          version: '1.3.0',
          binPath: '/x',
          binMechanism: 'symlink',
          onPath: true,
        }
      },
      log: () => {},
    }),
  ).rejects.toMatchObject({ code: 'missing_manifest' })
  expect(installed).toBe(false)
})

test('aborts when the manifest sha disagrees with the sidecar', async () => {
  const fixture = buildTarball('1.3.0')

  await expect(
    runSelfUpdate({
      currentVersion: '1.2.0',
      readRelease: () => release('1.3.0'),
      resolveLocation: managedLocation,
      // Sidecar matches the real bytes, but the manifest names a different sha.
      downloadAsset: fakeDownloader('1.3.0', fixture, {
        manifestSha: 'e'.repeat(64),
      }),
      log: () => {},
    }),
  ).rejects.toMatchObject({ code: 'manifest_sidecar_mismatch' })
})

test('aborts when the manifest asset name does not match the tarball', async () => {
  const fixture = buildTarball('1.3.0')

  await expect(
    runSelfUpdate({
      currentVersion: '1.2.0',
      readRelease: () => release('1.3.0'),
      resolveLocation: managedLocation,
      downloadAsset: fakeDownloader('1.3.0', fixture, {
        manifestAsset: 'agentplan-9.9.9.tgz',
      }),
      log: () => {},
    }),
  ).rejects.toMatchObject({ code: 'manifest_asset_mismatch' })
})

test('rejects a tarball whose entries escape the extraction dir', async () => {
  const evil = buildEvilTarball('1.3.0')
  let installed = false

  await expect(
    runSelfUpdate({
      currentVersion: '1.2.0',
      readRelease: () => release('1.3.0'),
      resolveLocation: managedLocation,
      downloadAsset: fakeDownloader('1.3.0', evil),
      runInstall: async () => {
        installed = true

        return {
          version: '1.3.0',
          binPath: '/x',
          binMechanism: 'symlink',
          onPath: true,
        }
      },
      log: () => {},
    }),
  ).rejects.toMatchObject({ code: 'unsafe_tarball' })
  expect(installed).toBe(false)
})
