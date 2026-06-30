import { spawnSync } from 'node:child_process'
import path from 'node:path'

/**
 * Download a GitHub release asset through `gh release download`.
 *
 * Returns the local path the asset was written to. Throws with `gh`'s stderr on
 * failure so the caller can surface an actionable message (auth, missing asset).
 *
 * ponytail: no live byte-progress bar. Release artifacts (a compiled CLI tarball
 * plus tiny sidecars) are small enough that a blocking spawn is fine. If
 * artifacts ever grow large enough to need progress, switch to a streamed spawn
 * polling the target file size.
 */
function downloadGhReleaseAsset(options: {
  repo: string
  tag?: string
  assetName: string
  destinationDir: string
}): { localPath: string } {
  const localPath = path.join(options.destinationDir, options.assetName)
  const args = [
    'release',
    'download',
    ...(options.tag ? [options.tag] : []),
    '-R',
    options.repo,
    '-p',
    options.assetName,
    '-D',
    options.destinationDir,
    '--clobber',
  ]

  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'pipe'],
  })

  if (result.status !== 0) {
    const message =
      (result.stderr ?? result.error?.message ?? '').trim() ||
      `gh exited with status ${result.status}`

    throw new Error(message)
  }

  return { localPath }
}

export { downloadGhReleaseAsset }
