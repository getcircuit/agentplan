/**
 * Parser for the agentplan release manifest (`agentplan-<version>.release.json`).
 *
 * The manifest is a release sidecar that pins the published CLI tarball asset
 * name and its sha256, plus the version and tag it describes. The installer
 * cross-checks the manifest version against the extracted package's version and
 * records the asset name and sha256 as install provenance.
 *
 * Zero runtime dependencies by design (no schema library): the manifest shape
 * is small and validated by hand here, parsing external data into a typed value
 * rather than asserting its shape.
 */

/** CLI asset metadata carried by a release manifest. */
type ReleaseManifestCli = {
  asset?: string
  sha256?: string
  size?: number
}

/** Parsed agentplan release manifest. */
type ReleaseManifest = {
  version: string
  tag: string
  commit?: string
  cli?: ReleaseManifestCli
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireNonEmptyString(
  record: Record<string, unknown>,
  field: string,
): string {
  const value = record[field]

  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(
      `release manifest field ${field} must be a non-empty string`,
    )
  }

  return value
}

function optionalNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(
      `release manifest field ${field} must be a non-empty string`,
    )
  }

  return value
}

function parseCli(value: unknown): ReleaseManifestCli | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    throw new Error('release manifest field cli must be an object')
  }

  const cli: ReleaseManifestCli = {}

  if (value.asset !== undefined) {
    cli.asset = optionalNonEmptyString(value.asset, 'cli.asset')
  }

  if (value.sha256 !== undefined) {
    cli.sha256 = optionalNonEmptyString(value.sha256, 'cli.sha256')
  }

  if (value.size !== undefined) {
    if (typeof value.size !== 'number' || value.size <= 0) {
      throw new Error(
        'release manifest field cli.size must be a positive number',
      )
    }

    cli.size = value.size
  }

  return cli
}

/** Parse an unknown value as an agentplan release manifest. */
function parseReleaseManifest(value: unknown): ReleaseManifest {
  if (!isRecord(value)) {
    throw new Error('release manifest must be a JSON object')
  }

  return {
    version: requireNonEmptyString(value, 'version'),
    tag: requireNonEmptyString(value, 'tag'),
    commit:
      value.commit === undefined
        ? undefined
        : optionalNonEmptyString(value.commit, 'commit'),
    cli: parseCli(value.cli),
  }
}

/** Parse JSON text as an agentplan release manifest. */
function parseReleaseManifestJson(text: string): ReleaseManifest {
  return parseReleaseManifest(JSON.parse(text))
}

export {
  parseReleaseManifest,
  parseReleaseManifestJson,
  type ReleaseManifest,
  type ReleaseManifestCli,
}
