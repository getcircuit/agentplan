import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import type { Tui } from '../cli/tui/index.ts'
import { resolveAgentplanInstallRoot } from '../install/app-paths.ts'
import { installSelf } from '../install/install-self.ts'
import type { BinMechanism } from '../install/install-self.ts'
import { resolveInstallLocation } from '../install/locate-install.ts'
import type { ResolvedInstallLocation } from '../install/locate-install.ts'
import { parseReleaseManifestJson } from '../install/release-manifest.ts'
import { downloadReleaseAsset } from './github-release.ts'
import { assertSafeTarEntries } from './tar-safety.ts'
import {
  compareReleaseVersions,
  DEFAULT_RELEASE_REPO,
  readAgentplanRelease,
  releaseManifestName,
  releaseTarballName,
} from './release.ts'
import type { AgentplanRelease } from './release.ts'
import { recordInstalledVersion } from './update-notifier.ts'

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
  /** Updates reinstall in place and must never touch PATH; always passed false. */
  modifyPath?: boolean
  log?: (message: string) => void
}

/** Inputs and test seams for running the self-update workflow. */
type SelfUpdateOptions = {
  currentVersion: string | null
  version?: string
  force?: boolean
  repo?: string
  /** Sink for human-facing guidance. Defaults to `console.log`. */
  log?: (message: string) => void
  /**
   * Interactive status surface for spinners and the download progress bar.
   * Bound to stderr by the caller so stdout stays the command's payload. When
   * omitted, each step prints one plain line through {@link log} instead.
   */
  tui?: Tui
  readRelease?: (
    version?: string,
  ) => AgentplanRelease | Promise<AgentplanRelease>
  /**
   * Fetch a release asset from its download `url`. May report streamed bytes
   * through `onProgress` (ignored by the synchronous test seam). Returns the
   * local path, possibly as a promise so the real streaming download can be
   * awaited.
   */
  downloadAsset?: (options: {
    url: string
    assetName: string
    destinationDir: string
    onProgress?: (downloaded: number) => void
  }) => { localPath: string } | Promise<{ localPath: string }>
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
    'Check your network connection and rerun agentplan update. If GitHub rate-limits the request, set GH_TOKEN to a GitHub token first.',
  )
}

function parseSha256File(contents: string): string | null {
  const match = contents.match(/\b[a-fA-F0-9]{64}\b/)

  return match?.[0]?.toLowerCase() ?? null
}

/**
 * Read `cli.size` from the release manifest as the download bar's total, or
 * undefined when the manifest is absent, unparseable, or omits the size. This is
 * a display hint only; {@link verifyTarball} still performs the real
 * verification, so a missing or wrong size never weakens the trust check.
 */
function readManifestCliSize(manifestPath: string): number | undefined {
  try {
    return parseReleaseManifestJson(fs.readFileSync(manifestPath, 'utf8')).cli
      ?.size
  } catch {
    return undefined
  }
}

async function sha256File(filePath: string): Promise<string> {
  // Hash over a read stream rather than buffering the whole tarball, so the
  // event loop stays free and the verify spinner keeps animating.
  const hash = crypto.createHash('sha256')

  await pipeline(fs.createReadStream(filePath), hash)

  return hash.digest('hex')
}

/** Exit status and captured output from an async `tar` run. */
type TarResult = {
  status: number | null
  stdout: string
  stderr: string
}

/**
 * Run `tar` asynchronously and resolve its exit status and captured output.
 *
 * Uses {@link spawn} (not `spawnSync`) so the archive listing and extraction
 * never block the event loop; the "Checking archive entries" and "Extracting"
 * spinners keep animating while `tar` runs. A spawn error resolves with
 * `status: null` and the error message as `stderr`, so callers can surface it
 * the same way they surfaced the old `spawnSync` stderr.
 */
function runTar(args: string[], captureStdout: boolean): Promise<TarResult> {
  return new Promise((resolve) => {
    const child = spawn('tar', args, {
      stdio: ['ignore', captureStdout ? 'pipe' : 'ignore', 'pipe'],
    })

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
async function verifyTarball(args: {
  tarballPath: string
  checksumPath: string
  manifestPath: string | undefined
  assetName: string
}): Promise<void> {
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

  const actual = await sha256File(tarballPath)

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

/**
 * Run one labeled step of the update, showing live status without changing the
 * committed-line cadence.
 *
 * With an interactive {@link Tui} the step animates a spinner that commits a
 * single `✓ label` line on success or `✗ label` on failure (then rethrows). With
 * a non-interactive Tui it prints one plain `label` line to stderr before
 * running. With no Tui (the test path) it falls back to `log`, leaving the
 * injected sink in control.
 */
async function runStep<T>(
  deps: { tui?: Tui; log: (message: string) => void },
  label: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  if (deps.tui?.caps.interactive) {
    return deps.tui.withSpinner(label, fn)
  }

  if (deps.tui) {
    deps.tui.stream.write(`${label}\n`)
  } else {
    deps.log(label)
  }

  return fn()
}

/**
 * Stream a release asset to disk while reporting progress.
 *
 * A determinate progress bar is shown only for an interactive {@link Tui} with a
 * known positive total (the manifest's cli.size); without a total a determinate
 * bar would render a meaningless fixed percentage, so the interactive path falls
 * back to an indeterminate spinner instead. A non-interactive Tui (or no Tui)
 * uses a plain "Downloading…"/"Downloaded" pair, matching the one-line-per-step
 * cadence with no bar. On a thrown download the live line is committed as failed
 * before rethrowing, so the animated line is never left mid-flight.
 */
async function downloadTarballWithProgress(args: {
  tui?: Tui
  log: (message: string) => void
  total: number | undefined
  download: (onProgress: (downloaded: number) => void) => Promise<string>
}): Promise<string> {
  const { tui, log, total, download } = args
  const hasTotal = total !== undefined && total > 0

  // Interactive with a known total: a determinate bar follows the streamed bytes
  // against cli.size.
  if (tui?.caps.interactive && hasTotal) {
    const bar = tui.progress('Downloading')

    try {
      const localPath = await download((downloaded) =>
        bar.update(downloaded, total),
      )

      bar.done(`${tui.style('✓', 'green')} Downloaded`)

      return localPath
    } catch (error) {
      bar.done(`${tui.style('✗', 'red')} Downloading failed`)
      throw error
    }
  }

  // Interactive without a known total: an indeterminate spinner, since a
  // determinate bar would show a fixed, meaningless percentage. withSpinner
  // commits ✓/✗ and rethrows on failure.
  if (tui?.caps.interactive) {
    return tui.withSpinner('Downloading', () => download(() => {}))
  }

  // Non-interactive (or no Tui): a plain Downloading…/Downloaded pair, no bar.
  const writeLine = tui
    ? (message: string) => tui.stream.write(`${message}\n`)
    : log

  writeLine('Downloading…')
  const localPath = await download(() => {})

  writeLine('Downloaded')

  return localPath
}

/** Download and reinstall the agentplan CLI from its GitHub release through the self-hosted installer. */
async function runSelfUpdate(
  options: SelfUpdateOptions,
): Promise<SelfUpdateResult> {
  const repo = options.repo ?? DEFAULT_RELEASE_REPO
  const log = options.log ?? console.log
  const { tui } = options
  let release: AgentplanRelease

  try {
    release = await runStep(
      { tui, log },
      'Checking for the latest release',
      () =>
        (
          options.readRelease ??
          ((version) => readAgentplanRelease(version, { repo }))
        )(options.version),
    )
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
      `Installed agentplan v${currentVersion} is newer than the requested v${release.version}.`,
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

  const downloadAsset = options.downloadAsset ?? downloadReleaseAsset
  const assetUrl = (name: string): string => {
    const url = release.assets[name]

    if (!url) {
      throw new Error(`Release ${release.tagName} has no asset ${name}.`)
    }

    return url
  }
  const runInstall = options.runInstall ?? installSelf
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-update-'))

  try {
    // Fetch the release manifest and the checksum sidecar first. The manifest is
    // REQUIRED (update verifies the same 3-way agreement install.sh does, so it
    // never verifies weaker than the bootstrap installer) and carries cli.size,
    // which gives the download bar a known total before the tarball streams.
    const manifestName = releaseManifestName(release.version)
    let manifestPath: string | undefined
    let total: number | undefined

    try {
      const manifest = await downloadAsset({
        url: assetUrl(manifestName),
        assetName: manifestName,
        destinationDir: tempDir,
      })

      manifestPath = manifest.localPath
      total = readManifestCliSize(manifestPath)
    } catch {
      // A missing manifest is fatal (verifyTarball rejects it below). Leave it
      // undefined so the failure carries the actionable 'missing_manifest' code.
      manifestPath = undefined
    }

    const { localPath: checksumPath } = await downloadAsset({
      url: assetUrl(`${assetName}.sha256`),
      assetName: `${assetName}.sha256`,
      destinationDir: tempDir,
    })

    // Stream the tarball with a determinate progress bar (interactive) or a
    // plain Downloading…/Downloaded pair (non-interactive / no Tui).
    const tarballPath = await downloadTarballWithProgress({
      tui,
      log,
      total,
      download: async (onProgress) => {
        const { localPath } = await downloadAsset({
          url: assetUrl(assetName),
          assetName,
          destinationDir: tempDir,
          onProgress,
        })

        return localPath
      },
    })

    await runStep({ tui, log }, 'Verifying checksum', () =>
      verifyTarball({ tarballPath, checksumPath, manifestPath, assetName }),
    )

    // Defense in depth: reject an unsafe entry list before extracting, even
    // though the sha was already verified above. NEVER move this ahead of
    // verification, the sha check is the real boundary. Two listings: names
    // (-tzf) for path safety, and the verbose listing (-tvf) for entry TYPES, so
    // a symlink, hardlink, device, or fifo entry is rejected too.
    await runStep({ tui, log }, 'Checking archive entries', async () => {
      const [listing, verboseListing] = await Promise.all([
        runTar(['-tzf', tarballPath], true),
        runTar(['-tvf', tarballPath], true),
      ])

      if (listing.status !== 0 || verboseListing.status !== 0) {
        throw new UpdateError(
          'extract_failed',
          `Could not list ${assetName}.`,
          (listing.stderr || verboseListing.stderr).trim() ||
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
    })

    // Extract the npm tarball. Its contents live under a top-level "package/"
    // dir, matching install.sh and the install-self contract.
    const pkgRoot = path.join(tempDir, 'pkg')

    await runStep({ tui, log }, 'Extracting', async () => {
      fs.mkdirSync(pkgRoot, { recursive: true })
      const extract = await runTar(['-xzf', tarballPath, '-C', pkgRoot], false)

      if (extract.status !== 0) {
        throw new UpdateError(
          'extract_failed',
          `Could not extract ${assetName}.`,
          extract.stderr.trim() ||
            'The downloaded archive may be corrupt. Delete it and retry later.',
        )
      }
    })

    const from = path.join(pkgRoot, 'package')

    // Install through the self-hosted installer, threading the resolved location
    // so the update lands where the running CLI was installed. It stages,
    // verifies, atomically swaps pkg, wires the bin entry, and prints PATH
    // guidance via `log`. installSelf emits that guidance at the tail of its run,
    // which is inside the Installing spinner. Buffer it so the animated line is
    // never corrupted, then flush after the spinner commits.
    const guidance: string[] = []
    const installed = await runStep({ tui, log }, 'Installing', () =>
      runInstall({
        from,
        manifestPath,
        force: options.force,
        installRoot: location.installRoot,
        binDir: location.binDir,
        // An update reinstalls in place; it must never edit the shell rc. The
        // PATH block, if any, was written by the original install and stays.
        modifyPath: false,
        log: (message) => guidance.push(message),
      }),
    )

    for (const message of guidance) log(message)

    // The install succeeded and the installed version is known: refresh the
    // notifier cache so the next run's "update available" notice reflects what
    // was actually installed, not an older background probe. The write swallows
    // its own errors, so it can never fail the update that just completed.
    recordInstalledVersion(installed.version)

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
