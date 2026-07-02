// The release target: the git tag a release is written under and the bare
// version that names its assets. Kept in its own module (not release.ts, which
// runs `main()` on import) so both are unit-testable.

import { stripReleaseTagPrefix } from '../../src/update/release.ts'

/**
 * The tag a release is written under. `RELEASE_TAG` (set by the release-assets /
 * manual-repair path) wins; otherwise the tag is `agentplan@<version>`, matching
 * bumpy's tag format (see .bumpy/_config.json). The `releaseTag` parameter
 * defaults to `process.env.RELEASE_TAG` and exists so tests can pass it directly.
 */
function deriveTag(
  version: string,
  releaseTag: string | undefined = process.env.RELEASE_TAG,
): string {
  return releaseTag || `agentplan@${version}`
}

/**
 * The bare semver a release tag names, used for the asset filenames
 * (`agentplan-<version>.tgz`, `-.release.json`) and the manifest version. Strips
 * the `agentplan@` tag prefix and any leading `v`, so a tag like
 * `agentplan@0.4.0` yields `0.4.0`. This is what keeps a repair/upload correct:
 * the assets are named for the tag being written, not for whatever version the
 * checked-out package.json happens to be.
 */
function versionFromTag(tag: string): string {
  return stripReleaseTagPrefix(tag).replace(/^v/, '')
}

export { deriveTag, versionFromTag }
