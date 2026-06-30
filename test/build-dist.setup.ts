import childProcess from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Builds `dist/` once before the integration suite. `dist/` is gitignored and
// built on demand; the integration tests that inspect or install it
// (dist-build, install-self, package-shape) share this single build instead of
// each spawning `yarn build` in its own beforeAll. Three rebuilds of the same
// shared directory under the multi-project runner both wasted time and raced —
// one build's `tsdown` clean of `dist/` could wipe another's freshly written
// `dist/ui` between build and assertion.
const repoRoot = fileURLToPath(new URL('..', import.meta.url))

/** vitest globalSetup: produce the dist artifact the integration tests assert against. */
export default function setup(): void {
  // No shell (yarn is a real executable on PATH via corepack), and a hard
  // timeout because globalSetup is not bound by vitest's hookTimeout — a hung
  // build would otherwise stall the whole run with no ceiling.
  const built = childProcess.spawnSync('yarn', ['build'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 180_000,
  })

  if (built.status !== 0) {
    throw new Error(
      `yarn build failed (status ${built.status}, signal ${built.signal}):\n` +
        `${built.stdout}\n${built.stderr}`,
    )
  }
}
