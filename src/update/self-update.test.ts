import childProcess from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { type AgentplanRelease } from './release.ts'
import { runSelfUpdate } from './self-update.ts'

// These exercise the update orchestration through its injected seams: version
// gating (no-op / downgrade), and the download -> verify -> extract -> install
// flow. The checksum verify and tar extract run for real against a fixture
// tarball; only the network download and the install itself are stubbed. The
// live gh-release path is covered separately once a real release exists.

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

// A downloadAsset seam that serves a prepared tarball and a sha256 sidecar from a
// fixture, and reports the manifest as absent (the best-effort path).
function fakeDownloader(fixture: { tarball: string; sha256: string }) {
  return (options: { assetName: string; destinationDir: string }) => {
    const dest = path.join(options.destinationDir, options.assetName)
    if (options.assetName.endsWith('.sha256')) {
      const tarballName = options.assetName.replace(/\.sha256$/, '')
      fs.writeFileSync(dest, `${fixture.sha256}  ${tarballName}\n`)
    } else if (options.assetName.endsWith('.tgz')) {
      fs.copyFileSync(fixture.tarball, dest)
    } else {
      throw new Error('no manifest for this release')
    }
    return { localPath: dest }
  }
}

test('reports no update when the installed version already matches', async () => {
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
  let installedFrom = ''
  const result = await runSelfUpdate({
    currentVersion: '1.2.0',
    readRelease: () => release('1.3.0'),
    downloadAsset: fakeDownloader(fixture),
    runInstall: async ({ from }) => {
      installedFrom = from
      // install-self receives the extracted package root (contents under package/).
      expect(fs.existsSync(path.join(from, 'package.json'))).toBe(true)
      return {
        version: '1.3.0',
        binPath: '/x/agentplan',
        binMechanism: 'symlink',
        onPath: true,
      }
    },
    log: () => {},
  })
  expect(result.updated).toBe(true)
  expect(result.installedVersion).toBe('1.3.0')
  expect(installedFrom).toMatch(/package$/)
})

test('aborts without installing when the downloaded checksum does not match', async () => {
  const fixture = buildTarball('1.3.0')
  let installed = false
  await expect(
    runSelfUpdate({
      currentVersion: '1.2.0',
      readRelease: () => release('1.3.0'),
      downloadAsset: fakeDownloader({
        tarball: fixture.tarball,
        sha256: 'd'.repeat(64),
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
