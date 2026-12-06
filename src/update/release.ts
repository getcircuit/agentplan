import { spawn } from 'node:child_process'
import { compareSemver, isSemverString } from '../install/semver.ts'

/**
 * GitHub repository that publishes agentplan CLI release assets.
 *
 * Overridable through `AGENTPLAN_REPO` so a fork or a test can point the update
 * path at a different release source without code changes.
 */
const DEFAULT_RELEASE_REPO =
  process.env.AGENTPLAN_REPO || 'getcircuit/agentplan'

/** Release metadata needed by update checks and the self-update command. */
type AgentplanRelease = {
  tagName: string
  version: string
  url: string | null
}

/** Result of invoking `gh` for a release lookup. */
type RunGhResult = {
  status: number | null
  stdout: string
  stderr: string
}

/**
 * Overrides for reading release metadata through GitHub CLI. `runGh` may return
 * synchronously or as a promise, so test fakes can stay synchronous while the
 * real implementation spawns `gh` asynchronously and keeps the event loop free.
 */
type ReleaseLookupOptions = {
  repo?: string
  runGh?: (args: string[]) => RunGhResult | Promise<RunGhResult>
  /** Spawn seam at the OS edge, threaded into {@link defaultRunGh}. Defaults to the real spawn. */
  spawn?: typeof spawn
}

/**
 * Tag prefix bumpy hardcodes for agentplan releases (`agentplan@<version>`,
 * e.g. `agentplan@0.4.0`) — see .bumpy/_config.json. Not configurable there,
 * so it is mirrored here for tag construction and parsing.
 */
const RELEASE_TAG_PREFIX = 'agentplan@'

/**
 * Normalize a requested release version into agentplan's release tag and version strings.
 * Accepts a bare version (`0.2.1`), a `v`-prefixed version (`v0.2.1`), and the
 * raw `agentplan@0.2.1` release tag — the last so a user copying the tag they
 * see (e.g. from `agentplan update`'s output or a release page) still resolves,
 * instead of failing with "invalid agentplan version".
 */
function normalizeReleaseTarget(requested: string): {
  tagName: string
  version: string
} {
  const trimmed = requested.trim()
  const withoutTagPrefix = trimmed.startsWith(RELEASE_TAG_PREFIX)
    ? trimmed.slice(RELEASE_TAG_PREFIX.length)
    : trimmed
  const version = withoutTagPrefix.replace(/^v/, '')

  if (!isSemverString(version)) {
    throw new Error(`invalid agentplan version: ${requested}`)
  }

  return { tagName: `${RELEASE_TAG_PREFIX}${version}`, version }
}

/**
 * Strip the `agentplan@` tag prefix a GitHub release's `tagName` carries, so
 * the version stays clean (never leaks the prefix). Tolerant of a tag that
 * somehow lacks the prefix: falls back to the raw value instead of corrupting
 * it, then lets {@link isSemverString} validation (via
 * {@link normalizeReleaseTarget}) reject anything that still isn't a version.
 */
function stripReleaseTagPrefix(tagName: string): string {
  return tagName.startsWith(RELEASE_TAG_PREFIX)
    ? tagName.slice(RELEASE_TAG_PREFIX.length)
    : tagName
}

/**
 * Spawn `gh` asynchronously and resolve its exit status and captured output.
 *
 * Uses {@link spawn} (not `spawnSync`) so the network call never blocks the
 * event loop; a spinner's timer keeps ticking while `gh` runs. A spawn error
 * (e.g. `gh` missing) resolves with `status: null` and the error message as
 * `stderr`, matching the previous synchronous error-message behavior.
 */
function defaultRunGh(
  args: string[],
  spawnFn: typeof spawn = spawn,
): Promise<RunGhResult> {
  return new Promise((resolve) => {
    const child = spawnFn('gh', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false

    if (child.stdout) {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        stdout += chunk
      })
    }

    if (child.stderr) {
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        stderr += chunk
      })
    }

    child.on('error', (error) => {
      if (settled) return
      settled = true
      resolve({ status: null, stdout, stderr: stderr || error.message })
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      resolve({ status: code, stdout, stderr })
    })
  })
}

/** Read agentplan release metadata through GitHub CLI, preserving private-repo auth behavior. */
async function readAgentplanRelease(
  version?: string,
  options: ReleaseLookupOptions = {},
): Promise<AgentplanRelease> {
  const repo = options.repo ?? DEFAULT_RELEASE_REPO
  const runGh = options.runGh ?? ((args) => defaultRunGh(args, options.spawn))
  const normalized = version ? normalizeReleaseTarget(version) : null
  const args = [
    'release',
    'view',
    ...(normalized ? [normalized.tagName] : []),
    '--repo',
    repo,
    '--json',
    'tagName,url',
  ]

  const result = await runGh(args)

  if (result.status !== 0) {
    const detail =
      result.stderr.trim() || `gh exited with status ${result.status}`

    throw new Error(
      `Could not read agentplan release from GitHub. Run: gh auth status --hostname github.com. ${detail}`,
    )
  }

  const parsed = JSON.parse(result.stdout) as {
    tagName?: unknown
    url?: unknown
  }

  if (typeof parsed.tagName !== 'string' || parsed.tagName.length === 0) {
    throw new Error('GitHub release response did not include tagName')
  }

  // The release's tagName is bumpy's `agentplan@<version>` tag, not a bare
  // version or a `v<version>` update request, so strip its prefix (not
  // normalizeReleaseTarget's leading-`v` handling) before deriving the clean
  // version and re-deriving a canonical tagName.
  const release = normalizeReleaseTarget(stripReleaseTagPrefix(parsed.tagName))

  return {
    tagName: release.tagName,
    version: release.version,
    url: typeof parsed.url === 'string' ? parsed.url : null,
  }
}

/** Return the CLI package tarball asset name for an agentplan release version. */
function releaseTarballName(version: string): string {
  return `agentplan-${version}.tgz`
}

/** Return the release manifest asset name for an agentplan release version. */
function releaseManifestName(version: string): string {
  return `agentplan-${version}.release.json`
}

/** Compare two nullable release versions, returning null when either side is missing. */
function compareReleaseVersions(
  left: string | null,
  right: string | null,
): number | null {
  if (!left || !right) return null
  return compareSemver(left, right)
}

export {
  type AgentplanRelease,
  compareReleaseVersions,
  DEFAULT_RELEASE_REPO,
  normalizeReleaseTarget,
  readAgentplanRelease,
  RELEASE_TAG_PREFIX,
  type ReleaseLookupOptions,
  releaseManifestName,
  releaseTarballName,
  stripReleaseTagPrefix,
}
