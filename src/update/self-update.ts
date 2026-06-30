import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { resolveAgentplanInstallRoot } from '../install/app-paths.ts'
import { installSelf } from '../install/install-self.ts'
import type { BinMechanism } from '../install/install-self.ts'
import { resolveInstallLocation } from '../install/locate-install.ts'
import type { ResolvedInstallLocation } from '../install/locate-install.ts'
import { parseReleaseManifestJson } from '../install/release-manifest.ts'
import { downloadGhReleaseAsset } from './gh-release.ts'
import { assertSafeTarEntries } from './tar-safety.ts'
import {
  compareReleaseVersions,
  DEFAULT_RELEASE_REPO,
  readAgentplanRelease,
  releaseManifestName,
  releaseTarballName,
} from './release.ts'
import type { AgentplanRelease } from './release.ts'

/** User-facing update failure with a stable code and actionable recommendation. */
class UpdateError extends Error {
  public readonly code: string
  public readonly recommendation: string

  constructor(code: string, message: string, recommendation: string) {
    super(message)
    this.name = 'UpdateError'
    this.code = code
    this.recommendation = recommendation
  }
}

/** Mechanism the resolved bin entry uses (mirrors {@link BinMechanism}). */
type SelfUpdateBinMechanism = BinMechanism

/** Machine-readable result returned by the self-update workflow. */
type SelfUpdateResult = {
  currentVersion: string | null
  targetVersion: string
  tagName: string
  updated: boolean
  assetName: string
  releaseUrl: string | null
  installedVersion: string | null
  /**
   * Absolute path to the wired `agentplan` entry, or null when no install ran
   * (`updated: false`).
   */
  binPath: string | null
  /**
   * Mechanism used to wire the entry, or null when no install ran
   * (`updated: false`).
   */
  binMechanism: SelfUpdateBinMechanism | null
  /**
   * Whether the entry's bin directory is on PATH, or null when no install ran
   * (`updated: false`).
   */
  onPath: boolean | null
}

/** Result of running the installer against the extracted package directory. */
type RunInstallResult = {
  version: string
  binPath: string
  binMechanism: BinMechanism
  onPath: boolean
}

/** Options threaded into the install seam, including the resolved target location. */
type RunInstallOptions = {
  from: string
  manifestPath?: string
  force?: boolean
  installRoot?: string
  binDir?: string
  log?: (message: string) => void
}

/** Inputs and test seams for running the self-update workflow. */
type SelfUpdateOptions = {
  currentVersion: string | null
  target?: string
  force?: boolean
  repo?: string
  /** Sink for human-facing guidance. Defaults to `console.log`. */
  log?: (message: string) => void
  readRelease?: (target?: string) => AgentplanRelease
  downloadAsset?: (options: {
    repo: string
    tag: string
    assetName: string
    destinationDir: string
  }) => { localPath: string }
  /**
   * Resolve where to install (the running CLI's managed install, else the
   * default root). Defaults to {@link resolveInstallLocation}. Injectable so
   * tests assert the recorded location is threaded through without depending on
   * the test runner's own module path.
   */
  resolveLocation?: () => ResolvedInstallLocation
  /**
   * Install the extracted package. Defaults to {@link installSelf}. Injectable so
   * tests exercise the download/verify/extract flow without a real install.
   */
  runInstall?: (options: RunInstallOptions) => Promise<RunInstallResult>
}

function releaseLookupError(error: unknown): UpdateError {
  const message = error instanceof Error ? error.message : String(error)

  if (message.startsWith('invalid agentplan version:')) {
    return new UpdateError(
      'invalid_update_target',
      message,
      'Use an agentplan release version like: agentplan update 0.2.1',
    )
  }

  return new UpdateError(
    'release_lookup_failed',
    message,
    'Run: gh auth status --hostname github.com, then rerun agentplan update.',
  )
}

function parseSha256File(contents: string): string | null {
  const match = contents.match(/\b[a-fA-F0-9]{64}\b/)

  return match?.[0]?.toLowerCase() ?? null
}

function sha256File(filePath: string): string {
  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(filePath))
    .digest('hex')
}

/**
 * Verify the downloaded tarball the same way install.sh does: require the
 * release manifest and confirm a 3-way agreement.
 *
 * All three independent sources must agree, and the manifest must name this
 * tarball: manifest.cli.sha256 == sidecar hash == locally computed hash, AND
 * manifest.cli.asset == the tarball asset name. This detects corruption and
 * release inconsistency (a tarball swapped without updating the manifest). It is
 * NOT protection against a compromised release: all three share the same trust
 * root. The manifest is REQUIRED, matching install.sh, so update never verifies
 * weaker than the bootstrap installer.
 */
function verifyTarball(args: {
  tarballPath: string
  checksumPath: string
  manifestPath: string | undefined
  assetName: string
}): void {
  const { tarballPath, checksumPath, manifestPath, assetName } = args

  if (!manifestPath) {
    throw new UpdateError(
      'missing_manifest',
      'Release manifest was not found for this release.',
      'The package was not installed. Older releases without a manifest cannot be verified; install a release that ships agentplan-<version>.release.json.',
    )
  }

  let manifest

  try {
    manifest = parseReleaseManifestJson(fs.readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)

    throw new UpdateError(
      'invalid_manifest',
      `Release manifest could not be parsed: ${detail}`,
      'The package was not installed. Inspect the release assets on GitHub.',
    )
  }

  const manifestSha = manifest.cli?.sha256
  const manifestAsset = manifest.cli?.asset

  if (!manifestSha) {
    throw new UpdateError(
      'invalid_manifest',
      'Release manifest is missing cli.sha256.',
      'The package was not installed. Inspect the release assets on GitHub.',
    )
  }

  if (manifestAsset !== assetName) {
    throw new UpdateError(
      'manifest_asset_mismatch',
      `Release manifest cli.asset (${manifestAsset ?? 'absent'}) does not match ${assetName}.`,
      'The package was not installed. The release manifest is inconsistent; do not install it.',
    )
  }

  const sidecarSha = parseSha256File(fs.readFileSync(checksumPath, 'utf8'))

  if (!sidecarSha) {
    throw new UpdateError(
      'invalid_checksum_file',
      'Downloaded checksum file did not contain a SHA-256 digest.',
      'Try again, or inspect the release assets on GitHub.',
    )
  }

  const actual = sha256File(tarballPath)

  if (manifestSha.toLowerCase() !== sidecarSha) {
    throw new UpdateError(
      'manifest_sidecar_mismatch',
      'Release manifest cli.sha256 does not match the .sha256 sidecar.',
      'The package was not installed. The release is inconsistent; do not install it.',
    )
  }

  if (sidecarSha !== actual) {
    throw new UpdateError(
      'checksum_mismatch',
      `Downloaded agentplan package checksum did not match release metadata.`,
      'The package was not installed. Delete the downloaded artifact and retry later.',
    )
  }
}

/** Download and reinstall the agentplan CLI from its GitHub release through the self-hosted installer. */
async function runSelfUpdate(
  options: SelfUpdateOptions,
): Promise<SelfUpdateResult> {
  const repo = options.repo ?? DEFAULT_RELEASE_REPO
  const log = options.log ?? console.log
  let release: AgentplanRelease

  log('Checking for the latest release...')
  try {
    release = (
      options.readRelease ??
      ((target) => readAgentplanRelease(target, { repo }))
    )(options.target)
  } catch (error) {
    throw releaseLookupError(error)
  }

  const assetName = releaseTarballName(release.version)
  const { currentVersion } = options
  const versionComparison = compareReleaseVersions(
    currentVersion,
    release.version,
  )

  if (versionComparison === 0 && !options.force) {
    // Nothing was installed: the bin fields do not apply, so report null rather
    // than fabricated values.
    return {
      currentVersion,
      targetVersion: release.version,
      tagName: release.tagName,
      updated: false,
      assetName,
      releaseUrl: release.url,
      installedVersion: currentVersion,
      binPath: null,
      binMechanism: null,
      onPath: null,
    }
  }

  if (versionComparison != null && versionComparison > 0 && !options.force) {
    throw new UpdateError(
      'downgrade_rejected',
      `Installed agentplan v${currentVersion} is newer than target v${release.version}.`,
      'Pass --force only if you intentionally want to reinstall or downgrade.',
    )
  }

  log(
    `Updating agentplan${currentVersion ? ` v${currentVersion}` : ''} to v${release.version}...`,
  )

  // Resolve where to install. An update reinstalls in place, so it must target
  // the same root and bin dir the running CLI was installed into. When the
  // running binary is not from a managed install (dev checkout, npx, a moved
  // copy), fall back to the default root WITH a clear notice, never silently
  // creating a second install.
  const location = (
    options.resolveLocation ??
    (() =>
      resolveInstallLocation({
        defaultInstallRoot: resolveAgentplanInstallRoot(),
      }))
  )()

  if (!location.fromManaged) {
    log(
      'Notice: the running agentplan is not from a managed self-hosted install. ' +
        `Installing to the default location (${location.installRoot}).`,
    )
  }

  const downloadAsset = options.downloadAsset ?? downloadGhReleaseAsset
  const runInstall = options.runInstall ?? installSelf
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-update-'))

  try {
    // Download the tarball, its checksum sidecar, and the release manifest. The
    // manifest is REQUIRED: update verifies the same 3-way agreement install.sh
    // does, so it never verifies weaker than the bootstrap installer.
    log(`Downloading ${assetName}...`)
    const { localPath: tarballPath } = downloadAsset({
      repo,
      tag: release.tagName,
      assetName,
      destinationDir: tempDir,
    })

    const { localPath: checksumPath } = downloadAsset({
      repo,
      tag: release.tagName,
      assetName: `${assetName}.sha256`,
      destinationDir: tempDir,
    })

    const manifestName = releaseManifestName(release.version)
    let manifestPath: string | undefined

    try {
      const manifest = downloadAsset({
        repo,
        tag: release.tagName,
        assetName: manifestName,
        destinationDir: tempDir,
      })

      manifestPath = manifest.localPath
    } catch {
      // A missing manifest is fatal (verifyTarball rejects it below). Leave it
      // undefined so the failure carries the actionable 'missing_manifest' code.
      manifestPath = undefined
    }

    log('Verifying checksum...')
    verifyTarball({ tarballPath, checksumPath, manifestPath, assetName })

    // Defense in depth: reject an unsafe entry list before extracting, even
    // though the sha was already verified above. NEVER move this ahead of
    // verification, the sha check is the real boundary. Two listings: names
    // (-tzf) for path safety, and the verbose listing (-tvf) for entry TYPES, so
    // a symlink, hardlink, device, or fifo entry is rejected too.
    const listing = spawnSync('tar', ['-tzf', tarballPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    })

    const verboseListing = spawnSync('tar', ['-tvf', tarballPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    })

    if (listing.status !== 0 || verboseListing.status !== 0) {
      throw new UpdateError(
        'extract_failed',
        `Could not list ${assetName}.`,
        (listing.stderr || verboseListing.stderr)?.trim() ||
          'The downloaded archive may be corrupt. Delete it and retry later.',
      )
    }

    assertSafeTarEntries(
      listing.stdout.split('\n'),
      verboseListing.stdout.split('\n'),
      (message) =>
        new UpdateError(
          'unsafe_tarball',
          message,
          'The package was not installed. The release archive is malformed; do not install it.',
        ),
    )

    // Extract the npm tarball. Its contents live under a top-level "package/"
    // dir, matching install.sh and the install-self contract.
    log('Extracting...')
    const pkgRoot = path.join(tempDir, 'pkg')

    fs.mkdirSync(pkgRoot, { recursive: true })
    const extract = spawnSync('tar', ['-xzf', tarballPath, '-C', pkgRoot], {
      stdio: ['ignore', 'ignore', 'pipe'],
      encoding: 'utf8',
    })

    if (extract.status !== 0) {
      throw new UpdateError(
        'extract_failed',
        `Could not extract ${assetName}.`,
        extract.stderr?.trim() ||
          'The downloaded archive may be corrupt. Delete it and retry later.',
      )
    }

    const from = path.join(pkgRoot, 'package')

    // Install through the self-hosted installer, threading the resolved location
    // so the update lands where the running CLI was installed. It stages,
    // verifies, atomically swaps pkg, wires the bin entry, and prints PATH
    // guidance via `log`.
    log('Installing...')
    const installed = await runInstall({
      from,
      manifestPath,
      force: options.force,
      installRoot: location.installRoot,
      binDir: location.binDir,
      log,
    })

    return {
      currentVersion,
      targetVersion: release.version,
      tagName: release.tagName,
      updated: true,
      assetName,
      releaseUrl: release.url,
      installedVersion: installed.version,
      binPath: installed.binPath,
      binMechanism: installed.binMechanism,
      onPath: installed.onPath,
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

export {
  runSelfUpdate,
  type SelfUpdateBinMechanism,
  type SelfUpdateOptions,
  type SelfUpdateResult,
  UpdateError,
}
