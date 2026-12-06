import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

/** The global `fetch` signature, injectable at the network edge for tests. */
type FetchFn = typeof fetch

/** Base URL of the GitHub REST API. */
const GITHUB_API_URL = 'https://api.github.com'

/**
 * Build the headers for a GitHub REST API request.
 *
 * Requests are anonymous by default, which is enough for a public repository.
 * When `GH_TOKEN` or `GITHUB_TOKEN` is set, its value is sent as a bearer token,
 * which raises the API rate limit and lets a private fork's releases resolve.
 *
 * @param accept - The `Accept` header: JSON metadata or raw asset bytes.
 */
function githubApiHeaders(accept: string): Record<string, string> {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN

  return {
    Accept: accept,
    'User-Agent': 'agentplan',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token && { Authorization: `Bearer ${token}` }),
  }
}

/**
 * Describe a failed GitHub API response in one line, including GitHub's own
 * `message` field when the body carries one (eg. a rate-limit notice).
 */
async function describeGithubFailure(response: Response): Promise<string> {
  let detail = ''

  try {
    const body: unknown = await response.json()

    if (
      typeof body === 'object' &&
      body !== null &&
      'message' in body &&
      typeof body.message === 'string'
    ) {
      detail = `: ${body.message}`
    }
  } catch {
    // A non-JSON body adds nothing beyond the status.
  }

  return `GitHub responded with HTTP ${response.status}${detail}`
}

/**
 * Call `fetch` and turn a network failure into an error that names its cause.
 * Node's fetch rejects with a bare "fetch failed" and hides the reason (DNS,
 * refused connection, TLS) in `cause`.
 */
async function fetchOrExplain(
  fetchFn: FetchFn,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetchFn(url, init)
  } catch (error) {
    const cause =
      error instanceof Error && error.cause instanceof Error
        ? ` (${error.cause.message})`
        : ''
    const message = error instanceof Error ? error.message : String(error)

    throw new Error(`Could not reach GitHub: ${message}${cause}`)
  }
}

/**
 * Download a GitHub release asset through its REST API URL, streaming the bytes
 * to disk so a determinate progress bar can follow it.
 *
 * `url` is the asset's API URL (`assets[].url` in a release response). Asking it
 * for `application/octet-stream` redirects to the file itself; this works
 * anonymously for a public repository and with a token for a private one. fetch
 * drops the `Authorization` header when that redirect leaves api.github.com.
 * `onProgress` receives the running byte total after each chunk is read.
 * Returns the local path the asset was written to.
 */
async function downloadReleaseAsset(options: {
  url: string
  assetName: string
  destinationDir: string
  /** Reports the bytes read so far. Defaults to a no-op. */
  onProgress?: (downloaded: number) => void
  /** Network seam; defaults to the global `fetch`. */
  fetch?: FetchFn
}): Promise<{ localPath: string }> {
  const localPath = path.join(options.destinationDir, options.assetName)
  const onProgress = options.onProgress ?? (() => {})
  const response = await fetchOrExplain(options.fetch ?? fetch, options.url, {
    headers: githubApiHeaders('application/octet-stream'),
  })

  if (!response.ok || !response.body) {
    const reason = await describeGithubFailure(response)

    throw new Error(`Could not download ${options.assetName}. ${reason}`)
  }

  let downloaded = 0
  // Open the file before streaming so it exists by the time the download can
  // fail; a lazily opened stream could create it after the caller has already
  // started removing the destination directory.
  const file = await fs.promises.open(localPath, 'w')

  await pipeline(
    response.body,
    async function* countBytes(source: AsyncIterable<Uint8Array>) {
      for await (const chunk of source) {
        downloaded += chunk.byteLength
        onProgress(downloaded)
        yield chunk
      }
    },
    file.createWriteStream(),
  )

  return { localPath }
}

export {
  describeGithubFailure,
  downloadReleaseAsset,
  fetchOrExplain,
  type FetchFn,
  GITHUB_API_URL,
  githubApiHeaders,
}
