import childProcess from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AgentplanRelease } from './release.ts'
import { runSelfUpdate } from './self-update.ts'
import { createTui } from '../cli/tui/index.ts'
import type { ResolvedInstallLocation } from '../install/locate-install.ts'

// These exercise the update orchestration through its injected seams: version
// gating (no-op / downgrade), location resolution, manifest verification, and
// the download -> verify -> extract -> install flow. The checksum verify and tar
// extract run for real against a fixture tarball; only the network download and
// the install itself are stubbed. The real download is covered in
// github-release.test.ts.

const tempRoots: string[] = []

// A successful update now refreshes the notifier cache under the agentplan data
// root. Redirect that root at a temp dir for every test so the write lands in an
// isolated location instead of the real user cache.
let dataHome: string

/** The notifier cache path under the stubbed data home. */
function cacheFile(): string {
  return path.join(dataHome, 'agentplan', 'update-check.json')
}

beforeEach(() => {
  dataHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-su-data-'))
  tempRoots.push(dataHome)
  vi.stubEnv('AGENTPLAN_DATA_HOME', dataHome)
})

afterEach(() => {
  vi.unstubAllEnvs()

  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { force: true, recursive: true })
  }
})

function release(version: string): AgentplanRelease {
  return {
    tagName: `agentplan@${version}`,
    version,
    url: `https://example.test/${version}`,
    assets: Object.fromEntries(
      [
        `agentplan-${version}.tgz`,
        `agentplan-${version}.tgz.sha256`,
        `agentplan-${version}.release.json`,
      ].map((name) => [name, `https://example.test/assets/${name}`]),
    ),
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
          tag: `agentplan@${version}`,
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

test('awaits an asynchronous readRelease before proceeding', async () => {
  const fixture = buildTarball('1.3.0')
  let resolvedRelease = false

  const result = await runSelfUpdate({
    currentVersion: '1.2.0',
    // Resolve on a later macrotask, mirroring the async default that fetches
    // from GitHub. The flow must await this before comparing versions
    // and downloading; if it did not, the release would be undefined here.
    readRelease: () =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolvedRelease = true
          resolve(release('1.3.0'))
        }, 5)
      }),
    resolveLocation: managedLocation,
    downloadAsset: fakeDownloader('1.3.0', fixture),
    runInstall: succeedingInstall,
    log: () => {},
  })

  expect(resolvedRelease).toBe(true)
  expect(result.updated).toBe(true)
  expect(result.targetVersion).toBe('1.3.0')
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

type FakeStream = NodeJS.WriteStream & { written: string[] }

// A write stream whose interactivity is configurable, so a test can drive the
// TUI down the interactive (progress bar) or non-interactive (plain line) path.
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

// A downloadAsset seam that also reports tarball progress (so the bar wiring is
// exercised) and ships a manifest carrying cli.size as the bar's total.
function progressDownloader(
  version: string,
  fixture: { tarball: string; sha256: string },
  ticks: number[],
) {
  const tarballName = `agentplan-${version}.tgz`
  const { size } = fs.statSync(fixture.tarball)

  return (options: {
    assetName: string
    destinationDir: string
    onProgress?: (downloaded: number) => void
  }) => {
    const dest = path.join(options.destinationDir, options.assetName)

    if (options.assetName.endsWith('.sha256')) {
      fs.writeFileSync(dest, `${fixture.sha256}  ${tarballName}\n`)
    } else if (options.assetName.endsWith('.release.json')) {
      fs.writeFileSync(
        dest,
        JSON.stringify({
          version,
          tag: `agentplan@${version}`,
          cli: { asset: tarballName, sha256: fixture.sha256, size },
        }),
      )
    } else if (options.assetName.endsWith('.tgz')) {
      for (const downloaded of ticks) options.onProgress?.(downloaded)

      fs.copyFileSync(fixture.tarball, dest)
    } else {
      throw new Error(`unexpected asset request: ${options.assetName}`)
    }

    return { localPath: dest }
  }
}

async function succeedingInstall() {
  return {
    version: '1.3.0',
    binPath: '/managed/bin/agentplan',
    binMechanism: 'symlink' as const,
    onPath: true,
  }
}

// Force the interactive path regardless of the runner's environment: a TTY
// stream plus color on and CI off is what detectCapabilities needs.
function withInteractiveEnv<T>(fn: () => T): T {
  const keys = ['FORCE_COLOR', 'NO_COLOR', 'CI'] as const
  const saved: Record<string, string | undefined> = {}

  for (const key of keys) saved[key] = process.env[key]
  process.env.FORCE_COLOR = '1'
  delete process.env.NO_COLOR
  delete process.env.CI

  try {
    return fn()
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
}

test('renders a determinate download bar from reported progress on a TTY', async () => {
  const fixture = buildTarball('1.3.0')
  const stream = fakeStream(true)
  const { size } = fs.statSync(fixture.tarball)
  const tui = withInteractiveEnv(() => createTui(stream))

  expect(tui.caps.interactive).toBe(true)

  await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.3.0'),
    resolveLocation: managedLocation,
    downloadAsset: progressDownloader('1.3.0', fixture, [
      Math.floor(size / 2),
      size,
    ]),
    runInstall: succeedingInstall,
    tui,
    log: () => {},
  })

  const output = stream.written.join('')

  // The bar reflects the reported progress against the manifest's cli.size: the
  // half-way tick renders 50% and the final tick renders 100%.
  expect(output).toContain('50%')
  expect(output).toContain('100%')
  expect(output).toContain('Downloaded')
})

test('downloads with plain lines and no bar on a non-TTY stream', async () => {
  const fixture = buildTarball('1.3.0')
  const stream = fakeStream(false)

  await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.3.0'),
    resolveLocation: managedLocation,
    downloadAsset: progressDownloader('1.3.0', fixture, [10, 20]),
    runInstall: succeedingInstall,
    tui: createTui(stream),
    log: () => {},
  })

  const lines = stream.written.join('')

  // One plain line per phase, the download a Downloading…/Downloaded pair, and no
  // percentage bar.
  expect(lines).toContain('Downloading…\n')
  expect(lines).toContain('Downloaded\n')
  expect(lines).toContain('Checking archive entries\n')
  expect(lines).not.toContain('%')
})

test('frames a Checking archive entries step', async () => {
  const fixture = buildTarball('1.3.0')
  const stream = fakeStream(false)

  await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.3.0'),
    resolveLocation: managedLocation,
    downloadAsset: progressDownloader('1.3.0', fixture, [5]),
    runInstall: succeedingInstall,
    tui: createTui(stream),
    log: () => {},
  })
  // The archive-safety check is now a visible step, closing the silent gap.
  expect(stream.written.join('')).toContain('Checking archive entries')
})

test('a successful update refreshes the notifier cache with the installed version', async () => {
  const fixture = buildTarball('1.3.0')
  const before = Date.now()

  const result = await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.3.0'),
    resolveLocation: managedLocation,
    downloadAsset: fakeDownloader('1.3.0', fixture),
    runInstall: succeedingInstall,
    log: () => {},
  })

  expect(result.updated).toBe(true)

  const cache = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')) as {
    lastCheckAt: number
    latestVersion: string
  }

  // The next run builds its notice from this cache, so the recorded version is
  // the one the installer reported, and the timestamp is fresh.
  expect(cache.latestVersion).toBe(result.installedVersion)
  expect(cache.latestVersion).toBe('1.3.0')
  expect(cache.lastCheckAt).toBeGreaterThanOrEqual(before)
})

test('a failed update leaves the notifier cache untouched', async () => {
  const fixture = buildTarball('1.3.0')

  await expect(
    runSelfUpdate({
      currentVersion: '1.2.0',
      readRelease: () => release('1.3.0'),
      resolveLocation: managedLocation,
      // Sidecar and manifest agree with each other but not with the real bytes,
      // so verification aborts before anything is installed.
      downloadAsset: fakeDownloader('1.3.0', fixture, {
        sidecarSha: 'd'.repeat(64),
        manifestSha: 'd'.repeat(64),
      }),
      runInstall: succeedingInstall,
      log: () => {},
    }),
  ).rejects.toMatchObject({ code: 'checksum_mismatch' })

  // No install happened, so no version should have been recorded.
  expect(fs.existsSync(cacheFile())).toBe(false)
})

test('a cache-write failure does not fail the update', async () => {
  const fixture = buildTarball('1.3.0')
  // Point the data home under a regular file so the cache write's mkdir throws
  // ENOTDIR. recordInstalledVersion must swallow it and leave the update intact.
  const blocker = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-su-block-'))

  tempRoots.push(blocker)
  const filePath = path.join(blocker, 'not-a-dir')

  fs.writeFileSync(filePath, 'x')
  vi.stubEnv('AGENTPLAN_DATA_HOME', path.join(filePath, 'nested'))

  const result = await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.3.0'),
    resolveLocation: managedLocation,
    downloadAsset: fakeDownloader('1.3.0', fixture),
    runInstall: succeedingInstall,
    log: () => {},
  })

  expect(result.updated).toBe(true)
  expect(result.installedVersion).toBe('1.3.0')
})
