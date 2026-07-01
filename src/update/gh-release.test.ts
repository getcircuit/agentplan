import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { downloadGhReleaseAsset } from './gh-release.ts'
import type { SpawnFn } from './gh-release.ts'

// These drive the REAL downloadGhReleaseAsset through an injected spawn seam so
// the actual orchestration runs: the stdout->WriteStream pipe, the progress
// poll, the settle guard, kill, and close/flush. A fake child stands in for the
// spawned `gh`: an EventEmitter with PassThrough stdout/stderr and a kill spy.

type FakeChild = EventEmitter & {
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild

  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = vi.fn()

  return child
}

/** A spawn seam that hands back a caller-controlled fake child. */
function spawnReturning(child: FakeChild): SpawnFn {
  return (() => child) as unknown as SpawnFn
}

let destinationDir: string

beforeEach(() => {
  destinationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ghdl-'))
})

afterEach(() => {
  fs.rmSync(destinationDir, { recursive: true, force: true })
})

test('streams the asset to disk and resolves with the local path on a clean close', async () => {
  const child = fakeChild()
  const sizes: number[] = []

  const promise = downloadGhReleaseAsset({
    repo: 'getcircuit/agentplan',
    assetName: 'asset.tgz',
    destinationDir,
    onProgress: (downloaded) => sizes.push(downloaded),
    spawn: spawnReturning(child),
  })

  const payload = Buffer.from('release-bytes-payload')

  child.stdout.write(payload)
  child.stdout.end()
  child.emit('close', 0)

  const { localPath } = await promise

  expect(localPath).toBe(path.join(destinationDir, 'asset.tgz'))
  expect(fs.readFileSync(localPath)).toEqual(payload)
  // The final on-close progress read reflects the fully flushed size.
  expect(sizes.at(-1)).toBe(payload.length)
})

test('a child error after a successful resolve is a no-op, leaving the result settled', async () => {
  const child = fakeChild()

  const promise = downloadGhReleaseAsset({
    repo: 'getcircuit/agentplan',
    assetName: 'asset.tgz',
    destinationDir,
    spawn: spawnReturning(child),
  })

  const payload = Buffer.from('ok')

  child.stdout.write(payload)
  child.stdout.end()
  child.emit('close', 0)

  const result = await promise

  // A late error must not re-settle the promise nor throw as unhandled.
  child.emit('error', new Error('late failure'))
  await Promise.resolve()

  expect(result.localPath).toBe(path.join(destinationDir, 'asset.tgz'))
  expect(fs.readFileSync(result.localPath)).toEqual(payload)
})

test('rejects with the captured stderr when gh exits non-zero', async () => {
  const child = fakeChild()

  const promise = downloadGhReleaseAsset({
    repo: 'getcircuit/agentplan',
    assetName: 'asset.tgz',
    destinationDir,
    spawn: spawnReturning(child),
  })

  child.stderr.write('release not found\n')
  child.emit('close', 1)

  await expect(promise).rejects.toThrow('release not found')
})

test('a spawn error rejects, kills the child, and clears the progress timer', async () => {
  const child = fakeChild()
  const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

  const promise = downloadGhReleaseAsset({
    repo: 'getcircuit/agentplan',
    assetName: 'asset.tgz',
    destinationDir,
    spawn: spawnReturning(child),
  })

  child.emit('error', new Error('spawn gh ENOENT'))

  await expect(promise).rejects.toThrow('spawn gh ENOENT')
  expect(child.kill).toHaveBeenCalledTimes(1)
  expect(clearIntervalSpy).toHaveBeenCalled()

  clearIntervalSpy.mockRestore()
})
