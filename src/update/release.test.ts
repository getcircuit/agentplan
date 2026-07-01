import { expect, test } from 'vitest'
import { readAgentplanRelease } from './release.ts'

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
    runGh: () => ghJson('v1.2.3', 'https://example.test/1.2.3'),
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
          resolve(ghJson('v2.5.0', 'https://example.test/2.5.0'))
        }, 5)
      }),
  })

  expect(resolvedBeforeAwait).toBe(true)
  expect(release).toEqual({
    tagName: 'v2.5.0',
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
