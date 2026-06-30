import { spawnSync } from 'node:child_process'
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

/** Overrides for reading release metadata through GitHub CLI. */
type ReleaseLookupOptions = {
  repo?: string
  runGh?: (args: string[]) => {
    status: number | null
    stdout: string
    stderr: string
  }
}

/** Normalize a release target like `0.2.1` or `v0.2.1` into agentplan's release tag and version strings. */
function normalizeReleaseTarget(target: string): {
  tagName: string
  version: string
} {
  const trimmed = target.trim()
  const version = trimmed.replace(/^v/, '')

  if (!isSemverString(version)) {
    throw new Error(`invalid agentplan version: ${target}`)
  }

  return { tagName: `v${version}`, version }
}

function defaultRunGh(args: string[]): {
  status: number | null
  stdout: string
  stderr: string
} {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? result.error?.message ?? '',
  }
}

/** Read agentplan release metadata through GitHub CLI, preserving private-repo auth behavior. */
function readAgentplanRelease(
  target?: string,
  options: ReleaseLookupOptions = {},
): AgentplanRelease {
  const repo = options.repo ?? DEFAULT_RELEASE_REPO
  const runGh = options.runGh ?? defaultRunGh
  const normalized = target ? normalizeReleaseTarget(target) : null
  const args = [
    'release',
    'view',
    ...(normalized ? [normalized.tagName] : []),
    '--repo',
    repo,
    '--json',
    'tagName,url',
  ]

  const result = runGh(args)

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

  const release = normalizeReleaseTarget(parsed.tagName)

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
  type ReleaseLookupOptions,
  releaseManifestName,
  releaseTarballName,
}
