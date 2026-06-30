import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { installSelf, type BinMechanism } from '../install/install-self.ts'
import { downloadGhReleaseAsset } from './gh-release.ts'
import {
  type AgentplanRelease,
  compareReleaseVersions,
  DEFAULT_RELEASE_REPO,
  readAgentplanRelease,
  releaseManifestName,
  releaseTarballName,
} from './release.ts'

/** User-facing update failure with a stable code and actionable recommendation. */
class UpdateError extends Error {
  readonly code: string
  readonly recommendation: string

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
  /** Absolute path to the wired `agentplan` launcher entry. */
  binPath: string
  /** Mechanism used to wire the entry (`symlink` or `launcher`). */
  binMechanism: SelfUpdateBinMechanism
  /** Whether the entry's bin directory is on PATH. */
  onPath: boolean
}

/** Result of running the installer against the extracted package directory. */
type RunInstallResult = {
  version: string
  binPath: string
  binMechanism: BinMechanism
  onPath: boolean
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
   * Install the extracted package. Defaults to {@link installSelf}. Injectable so
   * tests exercise the download/verify/extract flow without a real install.
   */
  runInstall?: (options: {
    from: string
    manifestPath?: string
    force?: boolean
    log?: (message: string) => void
  }) => Promise<RunInstallResult>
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

function verifySha256(tarballPath: string, checksumPath: string): void {
  const expected = parseSha256File(fs.readFileSync(checksumPath, 'utf8'))
  if (!expected) {
    throw new UpdateError(
      'invalid_checksum_file',
      'Downloaded checksum file did not contain a SHA-256 digest.',
      'Try again, or inspect the release assets on GitHub.',
    )
  }
  const actual = sha256File(tarballPath)
  if (actual !== expected) {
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
  const currentVersion = options.currentVersion
  const versionComparison = compareReleaseVersions(
    currentVersion,
    release.version,
  )

  if (versionComparison === 0 && !options.force) {
    return {
      currentVersion,
      targetVersion: release.version,
      tagName: release.tagName,
      updated: false,
      assetName,
      releaseUrl: release.url,
      installedVersion: currentVersion,
      binPath: '',
      binMechanism: 'symlink',
      onPath: false,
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
    `Updating agentplan${currentVersion ? ' v' + currentVersion : ''} to v${release.version}...`,
  )

  const downloadAsset = options.downloadAsset ?? downloadGhReleaseAsset
  const runInstall = options.runInstall ?? installSelf
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-update-'))

  try {
    // Download the tarball, its checksum sidecar, and (best-effort) the manifest.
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
      // The manifest is best-effort: an older release may not ship one. Proceed
      // without it; installSelf records less provenance but installs the same.
      manifestPath = undefined
    }

    log('Verifying checksum...')
    verifySha256(tarballPath, checksumPath)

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

    // Install through the self-hosted installer. It stages, verifies, atomically
    // swaps pkg, wires the bin entry, and prints PATH guidance via `log`.
    log('Installing...')
    const installed = await runInstall({
      from,
      manifestPath,
      force: options.force,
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
