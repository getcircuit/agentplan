import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { spawn as nodeSpawn } from 'node:child_process'

import {
  defaultSpawnCheck,
  getUpdateNotice,
  maybeStartBackgroundCheck,
  runUpdateCheck,
  UPDATE_CHECK_INTERVAL_MS,
} from './update-notifier.ts'

let dataHome: string

/** The cache path the notifier writes under the stubbed data home. */
function cacheFile(): string {
  return path.join(dataHome, 'agentplan', 'update-check.json')
}

function writeCacheFile(cache: {
  lastCheckAt: number
  latestVersion: string | null
}): void {
  fs.mkdirSync(path.dirname(cacheFile()), { recursive: true })
  fs.writeFileSync(cacheFile(), JSON.stringify(cache))
}

beforeEach(() => {
  dataHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-notifier-'))
  vi.stubEnv('AGENTPLAN_DATA_HOME', dataHome)
  // Clear the opt-out and CI envs so the default path is "enabled"; individual
  // tests re-stub them where they exercise the gates.
  vi.stubEnv('AGENTPLAN_NO_UPDATE_NOTIFIER', '')
  vi.stubEnv('NO_UPDATE_NOTIFIER', '')
  vi.stubEnv('CI', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(dataHome, { recursive: true, force: true })
})

test('maybeStartBackgroundCheck does not spawn when the cache is fresh', () => {
  writeCacheFile({ lastCheckAt: Date.now(), latestVersion: '1.0.0' })

  const spawnCheck = vi.fn()

  maybeStartBackgroundCheck(spawnCheck)

  expect(spawnCheck).not.toHaveBeenCalled()
})

test('maybeStartBackgroundCheck spawns when the cache is stale', () => {
  writeCacheFile({
    lastCheckAt: Date.now() - UPDATE_CHECK_INTERVAL_MS - 1,
    latestVersion: '1.0.0',
  })

  const spawnCheck = vi.fn()

  maybeStartBackgroundCheck(spawnCheck)

  expect(spawnCheck).toHaveBeenCalledTimes(1)
})

test('maybeStartBackgroundCheck spawns when the cache is absent', () => {
  const spawnCheck = vi.fn()

  maybeStartBackgroundCheck(spawnCheck)

  expect(spawnCheck).toHaveBeenCalledTimes(1)
})

test('an opt-out env disables the background check', () => {
  vi.stubEnv('AGENTPLAN_NO_UPDATE_NOTIFIER', '1')

  const spawnCheck = vi.fn()

  maybeStartBackgroundCheck(spawnCheck)

  expect(spawnCheck).not.toHaveBeenCalled()
})

test('CI disables the background check', () => {
  vi.stubEnv('CI', 'true')

  const spawnCheck = vi.fn()

  maybeStartBackgroundCheck(spawnCheck)

  expect(spawnCheck).not.toHaveBeenCalled()
})

test('getUpdateNotice returns a notice when latest is newer', () => {
  writeCacheFile({ lastCheckAt: Date.now(), latestVersion: '2.0.0' })

  const notice = getUpdateNotice('1.0.0')

  expect(notice).toContain('agentplan update')
  expect(notice).toContain('2.0.0')
})

test('getUpdateNotice qualifies the target with "(or newer)"', () => {
  writeCacheFile({ lastCheckAt: Date.now(), latestVersion: '2.0.0' })

  // The cached version is only what the last probe saw; `agentplan update`
  // fetches live and may install something newer, so the notice must not
  // promise 2.0.0 is THE latest.
  expect(getUpdateNotice('1.0.0')).toContain('1.0.0 → 2.0.0 (or newer)')
})

test('getUpdateNotice returns null when versions are equal', () => {
  writeCacheFile({ lastCheckAt: Date.now(), latestVersion: '1.0.0' })

  expect(getUpdateNotice('1.0.0')).toBeNull()
})

test('getUpdateNotice returns null when the current version is newer', () => {
  writeCacheFile({ lastCheckAt: Date.now(), latestVersion: '1.0.0' })

  expect(getUpdateNotice('2.0.0')).toBeNull()
})

test('getUpdateNotice returns null for an invalid cached version', () => {
  writeCacheFile({ lastCheckAt: Date.now(), latestVersion: 'not-a-version' })

  expect(getUpdateNotice('1.0.0')).toBeNull()
})

test('getUpdateNotice returns null when no cache exists', () => {
  expect(getUpdateNotice('1.0.0')).toBeNull()
})

test('runUpdateCheck writes the cache from the injected release reader', async () => {
  await runUpdateCheck(async () => ({
    tagName: 'agentplan@3.1.4',
    version: '3.1.4',
    url: null,
    assets: {},
  }))

  const cache = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')) as {
    lastCheckAt: number
    latestVersion: string
  }

  expect(cache.latestVersion).toBe('3.1.4')
  expect(cache.lastCheckAt).toBeGreaterThan(0)
})

test('runUpdateCheck swallows a release-reader error without writing a cache', async () => {
  await expect(
    runUpdateCheck(async () => {
      throw new Error('offline')
    }),
  ).resolves.toBeUndefined()

  expect(fs.existsSync(cacheFile())).toBe(false)
})

test('defaultSpawnCheck spawns a detached, unref-d probe of the entry', () => {
  const unref = vi.fn()
  const spawnFn = vi.fn(() => ({ unref })) as unknown as typeof nodeSpawn

  defaultSpawnCheck('/path/to/cli.mjs', spawnFn)

  expect(spawnFn).toHaveBeenCalledWith(
    process.execPath,
    ['/path/to/cli.mjs', '__update-check'],
    { detached: true, stdio: 'ignore' },
  )
  expect(unref).toHaveBeenCalledTimes(1)
})

test('the notice path writes nothing to stdout', () => {
  writeCacheFile({ lastCheckAt: Date.now(), latestVersion: '2.0.0' })

  const writes: string[] = []
  const original = process.stdout.write.bind(process.stdout)

  process.stdout.write = ((chunk: string | Uint8Array) => {
    writes.push(String(chunk))

    return true
  }) as typeof process.stdout.write

  try {
    getUpdateNotice('1.0.0')
  } finally {
    process.stdout.write = original
  }

  expect(writes).toEqual([])
})
