import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** The `node:child_process` spawn signature, injectable at the OS edge for tests. */
type SpawnFn = typeof spawn

/** How often the download polls the on-disk size to report progress. */
const PROGRESS_POLL_MS = 120

/**
 * Download a GitHub release asset through `gh release download`, streaming the
 * bytes to disk so a determinate progress bar can follow it.
 *
 * `gh release download -O -` writes the single asset to stdout; that stream is
 * piped to a {@link fs.WriteStream} at the destination and the file's growing
 * size is polled on a timer and reported through `onProgress`. Returns the local
 * path the asset was written to. Rejects with `gh`'s stderr on failure so the
 * caller can surface an actionable message (auth, missing asset).
 *
 * `onProgress` defaults to a no-op, so callers that do not render progress (and
 * the injected test seam) are unaffected.
 */
function downloadGhReleaseAsset(options: {
  repo: string
  tag?: string
  assetName: string
  destinationDir: string
  /** Reports the bytes written so far. Defaults to a no-op. */
  onProgress?: (downloaded: number) => void
  /** Spawn seam at the OS edge; defaults to the real `gh` spawn. */
  spawn?: SpawnFn
}): Promise<{ localPath: string }> {
  const localPath = path.join(options.destinationDir, options.assetName)
  const onProgress = options.onProgress ?? (() => {})
  const spawnFn = options.spawn ?? spawn
  const args = [
    'release',
    'download',
    ...(options.tag ? [options.tag] : []),
    '-R',
    options.repo,
    '-p',
    options.assetName,
    '-O',
    '-',
  ]

  return new Promise((resolve, reject) => {
    const child = spawnFn('gh', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const fileStream = fs.createWriteStream(localPath)
    let stderr = ''
    let settled = false
    let timer: NodeJS.Timeout | undefined

    const stopPolling = () => {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
    }

    const fail = (message: string) => {
      if (settled) return
      settled = true
      stopPolling()
      fileStream.destroy()
      // Kill `gh` so it is not orphaned writing into a broken pipe after a
      // write-side failure (ENOSPC/EACCES on the destination).
      child.kill()
      reject(new Error(message))
    }

    child.stdout.pipe(fileStream)
    // A read-side error (the pipe's source) needs its own listener; without one
    // an emitted 'error' would throw as unhandled.
    child.stdout.on('error', (error) => {
      fail(error.message)
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })

    // Poll the file size rather than counting piped chunks: the size on disk is
    // the byte total the WriteStream has flushed, which is what a progress bar
    // should reflect.
    timer = setInterval(() => {
      try {
        onProgress(fs.statSync(localPath).size)
      } catch {
        // The file may not exist yet on the first tick; ignore until it does.
      }
    }, PROGRESS_POLL_MS)
    timer.unref?.()

    child.on('error', (error) => {
      fail(error.message)
    })

    fileStream.on('error', (error) => {
      fail(error.message)
    })

    child.on('close', (code) => {
      if (settled) return

      // Wait for the write stream to flush before resolving so the file is fully
      // on disk and a final progress read reflects the complete size.
      fileStream.end(() => {
        if (settled) return

        if (code !== 0) {
          fail(stderr.trim() || `gh exited with status ${code}`)

          return
        }

        settled = true
        stopPolling()

        try {
          onProgress(fs.statSync(localPath).size)
        } catch {
          // A stat failure here is non-fatal; the bytes are already on disk.
        }

        resolve({ localPath })
      })
    })
  })
}

export { downloadGhReleaseAsset, type SpawnFn }
