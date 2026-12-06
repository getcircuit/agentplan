import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { downloadReleaseAsset, githubApiHeaders } from './github-release.ts'
import type { FetchFn } from './github-release.ts'

// These drive the real downloadReleaseAsset through an injected fetch, so the
// response check, the streamed write and the progress count all run. Only the
// network is replaced.

const ASSET_URL =
  'https://api.github.com/repos/getcircuit/agentplan/releases/assets/1'

let destinationDir: string

beforeEach(() => {
  destinationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-dl-'))
  vi.stubEnv('GH_TOKEN', '')
  vi.stubEnv('GITHUB_TOKEN', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(destinationDir, { recursive: true, force: true })
})

/** A response whose body arrives in the given chunks. */
function chunkedResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })

  return new Response(body, { status: 200 })
}

test('streams the asset to disk and reports the running byte total', async () => {
  const sizes: number[] = []
  const fetchStub = vi.fn<FetchFn>(async () =>
    chunkedResponse(['release-', 'bytes']),
  )

  const { localPath } = await downloadReleaseAsset({
    url: ASSET_URL,
    assetName: 'asset.tgz',
    destinationDir,
    onProgress: (downloaded) => sizes.push(downloaded),
    fetch: fetchStub,
  })

  expect(localPath).toBe(path.join(destinationDir, 'asset.tgz'))
  expect(fs.readFileSync(localPath, 'utf8')).toBe('release-bytes')
  expect(sizes).toEqual([8, 13])
  expect(fetchStub).toHaveBeenCalledWith(ASSET_URL, {
    headers: expect.objectContaining({
      Accept: 'application/octet-stream',
    }) as unknown,
  })
})

test('downloads anonymously when no GitHub token is set', async () => {
  const fetchStub = vi.fn<FetchFn>(async () => chunkedResponse(['ok']))

  await downloadReleaseAsset({
    url: ASSET_URL,
    assetName: 'asset.tgz',
    destinationDir,
    fetch: fetchStub,
  })

  const init = fetchStub.mock.calls[0]?.[1]

  expect(init?.headers).not.toHaveProperty('Authorization')
})

test('sends GH_TOKEN, then GITHUB_TOKEN, as a bearer token', () => {
  vi.stubEnv('GITHUB_TOKEN', 'from-github-token')
  expect(githubApiHeaders('*/*').Authorization).toBe('Bearer from-github-token')

  vi.stubEnv('GH_TOKEN', 'from-gh-token')
  expect(githubApiHeaders('*/*').Authorization).toBe('Bearer from-gh-token')
})

test('rejects with the HTTP status and GitHub message when the asset is missing', async () => {
  const fetchStub: FetchFn = async () =>
    Response.json({ message: 'Not Found' }, { status: 404 })

  await expect(
    downloadReleaseAsset({
      url: ASSET_URL,
      assetName: 'asset.tgz',
      destinationDir,
      fetch: fetchStub,
    }),
  ).rejects.toThrow(
    'Could not download asset.tgz. GitHub responded with HTTP 404: Not Found',
  )
})

test('a network failure names its cause', async () => {
  const fetchStub: FetchFn = async () => {
    throw new TypeError('fetch failed', {
      cause: new Error('getaddrinfo ENOTFOUND api.github.com'),
    })
  }

  await expect(
    downloadReleaseAsset({
      url: ASSET_URL,
      assetName: 'asset.tgz',
      destinationDir,
      fetch: fetchStub,
    }),
  ).rejects.toThrow(
    'Could not reach GitHub: fetch failed (getaddrinfo ENOTFOUND api.github.com)',
  )
})

test('a body that fails mid-stream rejects the download', async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('partial'))
      controller.error(new Error('connection reset'))
    },
  })
  const fetchStub: FetchFn = async () => new Response(body, { status: 200 })

  await expect(
    downloadReleaseAsset({
      url: ASSET_URL,
      assetName: 'asset.tgz',
      destinationDir,
      fetch: fetchStub,
    }),
  ).rejects.toThrow('connection reset')
})
