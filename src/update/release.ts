import { compareSemver, isSemverString } from '../install/semver.ts'
import {
  describeGithubFailure,
  fetchOrExplain,
  type FetchFn,
  GITHUB_API_URL,
  githubApiHeaders,
} from './github-release.ts'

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
  /** REST API download URL of each release asset, keyed by asset file name. */
  assets: Record<string, string>
}

/** Overrides for reading release metadata from the GitHub REST API. */
type ReleaseLookupOptions = {
  repo?: string
  /** Network seam; defaults to the global `fetch`. */
  fetch?: FetchFn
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
 * Read the asset download URLs out of a release response, skipping any entry
 * that lacks a string name or URL.
 */
function readReleaseAssets(assets: unknown): Record<string, string> {
  const result: Record<string, string> = {}

  if (!Array.isArray(assets)) return result

  for (const asset of assets as unknown[]) {
    if (typeof asset !== 'object' || asset === null) continue

    const { name, url } = asset as { name?: unknown; url?: unknown }

    if (typeof name === 'string' && typeof url === 'string') {
      result[name] = url
    }
  }

  return result
}

/**
 * Read agentplan release metadata from the GitHub REST API.
 *
 * With no `version`, reads the latest published release; drafts and
 * prereleases never count as latest. Requests are anonymous unless
 * `GH_TOKEN` or `GITHUB_TOKEN` is set (see {@link githubApiHeaders}).
 */
async function readAgentplanRelease(
  version?: string,
  options: ReleaseLookupOptions = {},
): Promise<AgentplanRelease> {
  const repo = options.repo ?? DEFAULT_RELEASE_REPO
  const normalized = version ? normalizeReleaseTarget(version) : null
  const releasePath = normalized
    ? `tags/${encodeURIComponent(normalized.tagName)}`
    : 'latest'
  const response = await fetchOrExplain(
    options.fetch ?? fetch,
    `${GITHUB_API_URL}/repos/${repo}/releases/${releasePath}`,
    { headers: githubApiHeaders('application/vnd.github+json') },
  )

  if (!response.ok) {
    const target = normalized ? normalized.tagName : 'latest release'
    const reason = await describeGithubFailure(response)

    throw new Error(
      `Could not read agentplan ${target} from ${repo}. ${reason}`,
    )
  }

  const parsed = (await response.json()) as {
    tag_name?: unknown
    html_url?: unknown
    assets?: unknown
  }

  if (typeof parsed.tag_name !== 'string' || parsed.tag_name.length === 0) {
    throw new Error('GitHub release response did not include tag_name')
  }

  // The release's tag is bumpy's `agentplan@<version>` tag, not a bare
  // version or a `v<version>` update request, so strip its prefix (not
  // normalizeReleaseTarget's leading-`v` handling) before deriving the clean
  // version and re-deriving a canonical tagName.
  const release = normalizeReleaseTarget(stripReleaseTagPrefix(parsed.tag_name))

  return {
    tagName: release.tagName,
    version: release.version,
    url: typeof parsed.html_url === 'string' ? parsed.html_url : null,
    assets: readReleaseAssets(parsed.assets),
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
