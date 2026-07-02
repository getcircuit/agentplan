import { EventEmitter } from 'node:events'
import type { spawn as nodeSpawn } from 'node:child_process'
import { PassThrough } from 'node:stream'

import { expect, test, vi } from 'vitest'
import {
  normalizeReleaseTarget,
  readAgentplanRelease,
  stripReleaseTagPrefix,
} from './release.ts'

// The default lookup spawns `gh` asynchronously so the update spinner keeps
// animating during the network call; readAgentplanRelease is therefore async and
// its runGh seam may return synchronously or as a promise. These exercise both
// shapes through the injected seam without touching the network.

function ghJson(tagName: string, url: string) {
  return {
    status: 0,
    stdout: JSON.stringify({ tagName, url }),
    stderr: '',
  }
}

test('readAgentplanRelease returns a promise even for a synchronous runGh', () => {
  const result = readAgentplanRelease(undefined, {
    runGh: () => ghJson('agentplan@1.2.3', 'https://example.test/1.2.3'),
  })

  // A promise is the observable proof that the lookup is async: the default seam
  // spawns `gh` (not spawnSync), so a caller can await it without blocking the
  // event loop and freezing the spinner.
  expect(result).toBeInstanceOf(Promise)
})

test('awaits a runGh that resolves asynchronously and uses its result', async () => {
  let resolvedBeforeAwait = false

  const release = await readAgentplanRelease(undefined, {
    // Resolve on a later macrotask, mirroring a real spawned child that settles
    // on `close`. If the lookup did not await, it would read stdout too early.
    runGh: () =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolvedBeforeAwait = true
          resolve(ghJson('agentplan@2.5.0', 'https://example.test/2.5.0'))
        }, 5)
      }),
  })

  expect(resolvedBeforeAwait).toBe(true)
  expect(release).toEqual({
    tagName: 'agentplan@2.5.0',
    version: '2.5.0',
    url: 'https://example.test/2.5.0',
  })
})

test('surfaces an actionable error when gh exits non-zero', async () => {
  await expect(
    readAgentplanRelease(undefined, {
      runGh: async () => ({
        status: 1,
        stdout: '',
        stderr: 'gh: not authenticated',
      }),
    }),
  ).rejects.toThrow(/gh auth status.*gh: not authenticated/s)
})

// These exercise the REAL defaultRunGh through the public readAgentplanRelease
// by injecting a spawn seam (not runGh), so the actual child orchestration runs:
// stdout/stderr capture, the settle guard, and error/close resolution.

type FakeChild = EventEmitter & {
  stdout: PassThrough
  stderr: PassThrough
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild

  child.stdout = new PassThrough()
  child.stderr = new PassThrough()

  return child
}

function spawnReturning(child: FakeChild): typeof nodeSpawn {
  return (() => child) as unknown as typeof nodeSpawn
}

test('parses the release when the real gh spawn closes cleanly', async () => {
  const child = fakeChild()

  const promise = readAgentplanRelease(undefined, {
    spawn: spawnReturning(child),
  })

  child.stdout.write(
    JSON.stringify({
      tagName: 'agentplan@1.2.3',
      url: 'https://example.test/1.2.3',
    }),
  )
  child.emit('close', 0)

  await expect(promise).resolves.toEqual({
    tagName: 'agentplan@1.2.3',
    version: '1.2.3',
    url: 'https://example.test/1.2.3',
  })
})

test('a spawn error surfaces the actionable gh auth message', async () => {
  const child = fakeChild()

  const promise = readAgentplanRelease(undefined, {
    spawn: spawnReturning(child),
  })

  // A missing `gh` emits child 'error'; defaultRunGh resolves status:null, so
  // readAgentplanRelease throws the actionable auth guidance.
  child.emit('error', new Error('spawn gh ENOENT'))

  await expect(promise).rejects.toThrow(/gh auth status/)
})

test('a non-zero gh exit throws with the captured stderr', async () => {
  const child = fakeChild()

  const promise = readAgentplanRelease(undefined, {
    spawn: spawnReturning(child),
  })

  child.stderr.write('release not found')
  child.emit('close', 1)

  await expect(promise).rejects.toThrow(/release not found/)
})

test('a child error after close is a no-op single settle', async () => {
  const child = fakeChild()
  const unhandled = vi.fn()

  process.once('unhandledRejection', unhandled)

  const promise = readAgentplanRelease(undefined, {
    spawn: spawnReturning(child),
  })

  child.stdout.write(
    JSON.stringify({
      tagName: 'agentplan@4.5.6',
      url: 'https://example.test/4.5.6',
    }),
  )
  child.emit('close', 0)

  const release = await promise

  // A late error must not re-settle the underlying runGh promise.
  child.emit('error', new Error('late failure'))
  await Promise.resolve()

  expect(release.version).toBe('4.5.6')
  expect(unhandled).not.toHaveBeenCalled()

  process.removeListener('unhandledRejection', unhandled)
})

test('readAgentplanRelease strips the agentplan@ tag prefix so the version stays clean', async () => {
  const release = await readAgentplanRelease(undefined, {
    runGh: () => ghJson('agentplan@1.2.3', 'https://example.test/1.2.3'),
  })

  expect(release.version).toBe('1.2.3')
  expect(release.version).not.toContain('agentplan@')
  expect(release.tagName).toBe('agentplan@1.2.3')
})

test('stripReleaseTagPrefix strips the agentplan@ prefix', () => {
  expect(stripReleaseTagPrefix('agentplan@1.2.3')).toBe('1.2.3')
})

test('stripReleaseTagPrefix tolerates a tag missing the prefix instead of corrupting it', () => {
  expect(stripReleaseTagPrefix('1.2.3')).toBe('1.2.3')
  expect(stripReleaseTagPrefix('v1.2.3')).toBe('v1.2.3')
})

// Regression: an installed binary from before the `agentplan@<version>` tag
// format could not parse the new tags, so `agentplan update` failed with
// "invalid agentplan version: agentplan@0.4.1". normalizeReleaseTarget must
// accept every form a user or the release API can hand it.
test('normalizeReleaseTarget accepts bare, v-prefixed, and agentplan@ tag forms', () => {
  expect(normalizeReleaseTarget('1.2.3')).toEqual({
    tagName: 'agentplan@1.2.3',
    version: '1.2.3',
  })
  expect(normalizeReleaseTarget('v1.2.3')).toEqual({
    tagName: 'agentplan@1.2.3',
    version: '1.2.3',
  })
  expect(normalizeReleaseTarget('agentplan@1.2.3')).toEqual({
    tagName: 'agentplan@1.2.3',
    version: '1.2.3',
  })
})

test('normalizeReleaseTarget rejects a non-version target', () => {
  expect(() => normalizeReleaseTarget('agentplan@not-a-version')).toThrow(
    /invalid agentplan version/,
  )
})

// Regression: `agentplan update agentplan@1.2.3` (a user copying the tag they
// saw) must resolve, not throw. readAgentplanRelease(target) runs the target
// through normalizeReleaseTarget before touching the network.
test('readAgentplanRelease accepts an agentplan@ tag as the update target', async () => {
  const release = await readAgentplanRelease('agentplan@1.2.3', {
    runGh: () => ghJson('agentplan@1.2.3', 'https://example.test/1.2.3'),
  })

  expect(release.version).toBe('1.2.3')
  expect(release.tagName).toBe('agentplan@1.2.3')
})
