/**
 * Self-install orchestration for the self-hosted installer.
 *
 * `install.sh` downloads, verifies, and extracts the CLI tarball, then hands the
 * extracted package directory to {@link installSelf}. This module owns the
 * single-directory install layout: it stages the package into a sibling
 * `.staging-*` dir, verifies the staged entry runs, atomically swaps it into
 * `<installRoot>/pkg`, wires the `agentplan` launcher entry, verifies it again,
 * writes `install.json`, and prints non-interactive PATH guidance. All real
 * install logic lives here; the shell bootstrap stays small and auditable.
 *
 * The install is single-version: a reinstall atomically replaces `pkg`. There is
 * no version history, no `current` pointer, and no rollback. The ordering bounds
 * the failure modes: a failure BEFORE publish leaves the prior install fully
 * intact (the existing `pkg`, bin entry, and `install.json` are untouched until
 * the new package is staged and proven to run). After publish, `pkg` and
 * `install.json` are written together so they always describe the same version;
 * a later bin-wiring failure is reported actionably and never leaves the metadata
 * pointing at a different version than what is live.
 */

import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Tui } from '../cli/tui/index.ts'
import { DEFAULT_RELEASE_REPO } from '../update/release.ts'
import { parseReleaseManifestJson } from './release-manifest.ts'
import { resolveAgentplanInstallRoot } from './app-paths.ts'
import {
  isExecutableDir,
  isOnPath,
  isWritableDir,
  selectBinDir,
} from './bin-dir.ts'
import { isManagedBinEntry } from './bin-ownership.ts'
import { configurePath } from './configure-path.ts'
import type { ConfigurePathResult } from './configure-path.ts'
import { CLI_ENTRY_REL, launcherScript } from './launcher-script.ts'
import { pathInstruction } from './path-instruction.ts'

/** Mechanism used to wire the `agentplan` launcher entry. */
type BinMechanism = 'symlink' | 'launcher'

/** Options accepted by {@link installSelf}. */
type InstallSelfOptions = {
  /** Extracted package directory (the npm tarball's `package/` root). */
  from: string
  /** Optional release manifest path; cross-checked against the package version. */
  manifestPath?: string
  /** Override the bin directory; defaults to {@link selectBinDir}. */
  binDir?: string
  /** Override the install root; defaults to {@link resolveAgentplanInstallRoot}. */
  installRoot?: string
  /** Replace a foreign `agentplan` at the bin path instead of refusing. */
  force?: boolean
  /**
   * Write the bin dir onto PATH via the shell rc when it is not already on
   * PATH. Defaults to true; the AGENTPLAN_NO_MODIFY_PATH env var or
   * `--no-modify-path` sets it false.
   */
  modifyPath?: boolean
  /** Sink for human-facing guidance. Defaults to `console.log`. */
  log?: (message: string) => void
  /**
   * Interactive status surface for the per-step spinners. Bound to stderr by the
   * caller so stdout stays the command's payload. When omitted, the steps run
   * silently and only the final guidance (through {@link log}) is emitted; this
   * keeps the self-update path, which wraps installSelf in its own step, from
   * double-framing.
   */
  tui?: Tui
  /**
   * Verify a CLI entry by invoking it at a concrete path. Injectable so tests do
   * not depend on a real Node module resolve. Should return the version string
   * the entry prints, or null when the entry fails to run. The installer calls
   * this on the staged absolute entry path before publishing, and again through
   * the bin entry after publishing.
   */
  verifyEntry?: (entryPath: string) => string | null
}

/** Result of a successful {@link installSelf} run. */
type InstallSelfResult = {
  version: string
  installRoot: string
  /** The single install directory (`<installRoot>/pkg`). */
  installDir: string
  binDir: string
  binPath: string
  onPath: boolean
  binMechanism: BinMechanism
  /** The shell rc we edited to put the bin dir on PATH, when we wrote one. */
  pathConfig?: { file: string }
}

/** Shape of the `install.json` metadata file written into the install root. */
type InstallMetadata = {
  repo: string
  tag?: string
  version: string
  commit?: string
  manifestSha256?: string
  cliAsset?: string
  binDir: string
  binPath: string
  /** How the bin entry was wired, so update/uninstall recognize and reproduce it. */
  binMechanism: BinMechanism
  /** The shell rc we edited to put the bin dir on PATH, so uninstall can undo it. */
  pathConfig?: { file: string }
  installedAt: string
}

function randomToken(): string {
  return crypto.randomBytes(6).toString('hex')
}

function readPackageVersion(packageDir: string): string {
  const pkgPath = path.join(packageDir, 'package.json')
  let raw: string

  try {
    raw = fs.readFileSync(pkgPath, 'utf8')
  } catch {
    throw new Error(`could not read package.json at ${pkgPath}`)
  }

  const parsed = JSON.parse(raw) as { version?: unknown }

  if (typeof parsed.version !== 'string' || parsed.version.length === 0) {
    throw new Error(`package.json at ${pkgPath} is missing a version`)
  }

  return parsed.version
}

/**
 * Publish the staged package as `<installRoot>/pkg`, replacing any existing one.
 *
 * Renames any existing `pkg` aside to `.old-*`, renames the staged dir into
 * `pkg`, then removes the `.old`. On failure between the two renames it restores
 * the previous `pkg` from `.old` so a failed reinstall never destroys the
 * working install. Both renames stay within `installRoot`, so they are
 * same-filesystem and effectively atomic.
 *
 * ponytail: there is a tiny window after `pkg` is renamed aside and before the
 * staged dir takes its place where a SIGKILL would leave no `pkg` (only `.old-*`
 * and `.staging-*`). This is the accepted ceiling for a single-user tool: simply
 * re-running the installer fully recovers (it re-stages and re-publishes). No
 * file lock is used by design.
 */
function publishStaged(installRoot: string, staging: string): string {
  const pkgDir = path.join(installRoot, 'pkg')
  let old: string | null = null

  if (fs.existsSync(pkgDir)) {
    old = path.join(installRoot, `.old-${randomToken()}`)
    fs.renameSync(pkgDir, old)
  }

  try {
    fs.renameSync(staging, pkgDir)
  } catch (error) {
    // Restore the previous install so we never leave a hole.
    if (old) fs.renameSync(old, pkgDir)
    throw error
  }

  if (old) fs.rmSync(old, { recursive: true, force: true })
  return pkgDir
}

function writeInstallMetadata(
  installRoot: string,
  metadata: InstallMetadata,
): void {
  const metadataPath = path.join(installRoot, 'install.json')
  const tmpPath = path.join(installRoot, `install.json.tmp-${randomToken()}`)

  fs.writeFileSync(tmpPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8')
  fs.renameSync(tmpPath, metadataPath)
}

/**
 * Default entry verification: spawn `<entryPath> --version` and return its output.
 *
 * Returns the trimmed first line of stdout on success, or null when the entry
 * cannot run. `entryPath` is invoked through Node so it works for the staged
 * concrete `.mjs` entry (pre-publish) as well as a launcher script. A bare
 * symlink to the `.mjs` is exercised by spawning Node against the symlink path.
 */
function defaultVerifyEntry(entryPath: string): string | null {
  // A `.mjs` (the staged entry, or a symlink to it) is not directly executable;
  // run it through Node. A launcher script is executed directly.
  const isModule = entryPath.endsWith('.mjs')
  const result = isModule
    ? spawnSync(process.execPath, [entryPath, '--version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    : spawnSync(entryPath, ['--version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })

  if (result.status !== 0 || !result.stdout) return null
  return result.stdout.trim().split(/\r?\n/)[0] ?? null
}

/**
 * Atomically write a symlink at `binPath` pointing at `target`.
 *
 * Writes a temp symlink beside the destination, then renames it over `binPath`.
 */
function placeSymlink(binPath: string, target: string): void {
  const tmp = `${binPath}.tmp-${randomToken()}`

  try {
    fs.symlinkSync(target, tmp)
    fs.renameSync(tmp, binPath)
  } catch (error) {
    fs.rmSync(tmp, { force: true })
    throw error
  }
}

/** Atomically write an executable launcher script at `binPath`. */
function placeLauncher(binPath: string, cliEntry: string): void {
  const tmp = `${binPath}.tmp-${randomToken()}`

  try {
    fs.writeFileSync(tmp, launcherScript(cliEntry), { mode: 0o755 })
    fs.chmodSync(tmp, 0o755)
    fs.renameSync(tmp, binPath)
  } catch (error) {
    fs.rmSync(tmp, { force: true })
    throw error
  }
}

/**
 * Refuse to clobber a foreign `agentplan` at `binPath` unless `force` is set.
 *
 * A managed entry (a symlink whose realpath is under `installRoot`, or a marked
 * launcher referencing the install root) is ours and is always replaceable.
 * Anything else (a real binary, a foreign symlink, an unmarked script) is
 * refused without `force`, with a message naming the path. Throws before any
 * install mutation so a refusal never harms an existing install.
 */
function assertBinPathReplaceable(
  binPath: string,
  installRoot: string,
  force: boolean,
): void {
  if (isManagedBinEntry(binPath, installRoot)) {
    return // Our own previous entry (symlink or launcher); replace freely.
  }

  // Nothing at the path is also safe to create. isManagedBinEntry returns false
  // for a missing path, so distinguish the two with an existence probe.
  let exists = true

  try {
    fs.lstatSync(binPath)
  } catch {
    exists = false
  }

  if (!exists) return

  if (force) return

  throw new Error(
    `refusing to overwrite existing ${binPath}. ` +
      `It was not created by this installer. ` +
      `Re-run with --force to replace it, or remove it manually first.`,
  )
}

/**
 * Run one labeled install step, framing it so a mid-install failure is
 * attributed to the named step instead of a bare throw after silence.
 *
 * With an interactive {@link Tui} the step animates a spinner that commits a
 * single `✓ label` line on success or `✗ label` on failure (then rethrows). With
 * a non-interactive Tui it prints one plain `label` line to stderr before
 * running. With no Tui (the self-update and test paths) it runs `fn` silently:
 * the caller owns the status surface and only the final guidance is emitted, so
 * stdout and existing buffered output stay byte-identical.
 */
async function runStep<T>(
  tui: Tui | undefined,
  label: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  if (tui?.caps.interactive) {
    return tui.withSpinner(label, fn)
  }

  if (tui) {
    tui.stream.write(`${label}\n`)
  }

  return fn()
}

/**
 * Install an extracted agentplan package into the single-directory install
 * layout and wire the `agentplan` launcher entry, then print non-interactive
 * guidance.
 *
 * Ordering bounds the failure modes. A failure BEFORE publish leaves the prior
 * install fully intact: the bin directory is validated (writable AND executable,
 * to catch a noexec mount before publish) and the bin path proven replaceable
 * before any mutation, and the package is staged and the staged entry verified
 * before the existing `pkg` is touched. After publish, `pkg` and `install.json`
 * are written together so they always describe the same version; if bin wiring
 * then fails, the error reports that the package is installed but the entry could
 * not be wired (re-run, or check the bin dir is not noexec / is on PATH).
 *
 * The sha256 of the tarball is verified by `install.sh` before extraction, so it
 * is not re-verified here. The installer is non-interactive (stdin is the piped
 * bootstrap script).
 */
async function installSelf(
  opts: InstallSelfOptions,
): Promise<InstallSelfResult> {
  const log = opts.log ?? console.log
  const { tui } = opts
  const verifyEntry = opts.verifyEntry ?? defaultVerifyEntry

  const from = path.resolve(opts.from)
  const version = readPackageVersion(from)

  let tag: string | undefined
  let commit: string | undefined
  let manifestSha256: string | undefined
  let cliAsset: string | undefined

  if (opts.manifestPath) {
    const manifest = parseReleaseManifestJson(
      fs.readFileSync(opts.manifestPath, 'utf8'),
    )

    if (manifest.version !== version) {
      throw new Error(
        `manifest version ${manifest.version} does not match package version ${version}`,
      )
    }

    tag = manifest.tag
    commit = manifest.commit
    cliAsset = manifest.cli?.asset
    manifestSha256 = manifest.cli?.sha256
  }

  const installRoot = path.resolve(
    opts.installRoot ?? resolveAgentplanInstallRoot(),
  )

  // Step 1: resolve and validate the bin dir, and prove the bin path
  // replaceable, BEFORE any filesystem mutation of the install root. A failure
  // here leaves the prior install fully intact.
  const binDir = path.resolve(opts.binDir ?? selectBinDir().dir)

  fs.mkdirSync(binDir, { recursive: true })
  if (!isWritableDir(binDir)) {
    throw new Error(
      `bin directory is not writable: ${binDir}. ` +
        `Pass --bin-dir <writable-dir>, or fix its permissions.`,
    )
  }

  // A bin dir can be writable yet refuse execution (a `noexec` mount). The
  // write-probe above would pass, but the symlink/launcher we place would fail
  // only AFTER publish. Probe execution now so that failure lands before any
  // install-root mutation, preserving the existing install.
  if (!isExecutableDir(binDir)) {
    throw new Error(
      `bin directory does not permit execution: ${binDir}. ` +
        `It may be on a noexec mount. ` +
        `Pass --bin-dir <dir-that-allows-exec>, or remount without noexec.`,
    )
  }

  const binPath = path.join(binDir, 'agentplan')

  assertBinPathReplaceable(binPath, installRoot, opts.force ?? false)

  fs.mkdirSync(installRoot, { recursive: true })

  // Step 2: stage the package into a sibling dir within the install root.
  const staging = path.join(installRoot, `.staging-${randomToken()}`)

  await runStep(tui, 'Staging package', () => {
    fs.cpSync(from, staging, { recursive: true })
  })

  // Step 3: verify the STAGED concrete entry runs and prints the package
  // version, BEFORE touching the existing pkg. On failure, clean up staging and
  // abort, the existing install is untouched.
  await runStep(tui, 'Verifying staged build', () => {
    try {
      const stagedEntry = path.join(staging, CLI_ENTRY_REL)
      const stagedVersion = verifyEntry(stagedEntry)

      if (stagedVersion !== version) {
        throw new Error(
          `staged package at ${staging} did not report version ${version} ` +
            `(got ${stagedVersion ?? 'no output'}); aborting before publish`,
        )
      }
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true })
      throw error
    }
  })

  // Step 4: publish, swap pkg, then write install.json as PART of the publish,
  // BEFORE bin wiring. This keeps pkg and install.json describing the same
  // version even if bin wiring later fails: the package is live and the metadata
  // matches it, so a re-run (or a manual symlink) finishes the job. The recorded
  // mechanism starts as 'symlink' (the path tried first) and is corrected to
  // 'launcher' below only if the fallback is taken, so install.json always names
  // the mechanism that is actually live. The publish is the point of no return:
  // framing it as a named step attributes a swap failure to "Publishing".
  const metadata: InstallMetadata = {
    repo: DEFAULT_RELEASE_REPO,
    tag,
    version,
    commit,
    manifestSha256,
    cliAsset,
    binDir,
    binPath,
    binMechanism: 'symlink',
    installedAt: new Date().toISOString(),
  }

  const installDir = await runStep(tui, 'Publishing', () => {
    const dir = publishStaged(installRoot, staging)

    writeInstallMetadata(installRoot, metadata)

    return dir
  })

  const cliEntry = path.join(installDir, CLI_ENTRY_REL)

  // Step 5: wire the bin entry. Prefer a symlink to the CLI entry. agentplan
  // resolves its own package version relative to import.meta.url, so the symlink
  // works only when that resolve succeeds through the chain. If --version fails,
  // fall back to a launcher script that invokes Node against the absolute entry
  // path, and rewrite install.json so its recorded mechanism matches.
  const binMechanism = await runStep(tui, 'Wiring bin entry', () =>
    wireBinEntry({
      tui,
      version,
      binDir,
      binPath,
      cliEntry,
      installRoot,
      metadata,
      verifyEntry,
    }),
  )

  const onPath = isOnPath(binDir)

  // Step 6: put the bin dir on PATH when it is not already there, by writing a
  // marked block into the shell rc (rustup-style), so a fresh terminal picks
  // agentplan up without the user editing dotfiles. This is a convenience: the
  // CLI is already installed, so a failure here (e.g. an unwritable rc) MUST NOT
  // fail the install. On any failure, fall back to printing the manual PATH
  // guidance. `configure` is undefined when PATH was already good, opt-out was
  // set, or nothing was written.
  const modifyPath = opts.modifyPath ?? !process.env.AGENTPLAN_NO_MODIFY_PATH

  let configure: ConfigurePathResult | undefined
  let pathConfig: { file: string } | undefined

  if (!onPath && modifyPath) {
    try {
      configure = configurePath({ binDir })

      if (configure.kind === 'configured' || configure.kind === 'already') {
        pathConfig = { file: configure.file }
      }
    } catch {
      // Treat a write failure like `manual`: print the manual guidance below and
      // record no pathConfig, leaving the install fully successful.
      configure = undefined
    }
  }

  // Persist the final metadata so install.json reflects the true binMechanism
  // AND the pathConfig. This is one extra atomic write on top of the
  // publish-time and launcher-fallback writes; it never removes those, so the
  // crash-consistency guarantee (pkg and install.json describe the same version)
  // is preserved.
  writeInstallMetadata(installRoot, { ...metadata, binMechanism, pathConfig })

  printGuidance({
    log,
    version,
    binDir,
    binPath,
    onPath,
    binMechanism,
    configure,
  })

  return {
    version,
    installRoot,
    installDir,
    binDir,
    binPath,
    onPath,
    binMechanism,
    pathConfig,
  }
}

/**
 * Wire the `agentplan` bin entry, preferring a symlink and falling back to a
 * launcher script.
 *
 * A symlink is tried first; agentplan resolves its own package version relative
 * to `import.meta.url`, so the symlink works only when that resolve succeeds
 * through the chain. When it does not, a launcher script that invokes Node
 * against the absolute entry path is written instead, install.json is rewritten
 * so its recorded mechanism matches, and a dim contextual note explains why the
 * fallback fired. Returns the live mechanism; throws when neither path verifies.
 */
function wireBinEntry(args: {
  tui: Tui | undefined
  version: string
  binDir: string
  binPath: string
  cliEntry: string
  installRoot: string
  metadata: InstallMetadata
  verifyEntry: (entryPath: string) => string | null
}): BinMechanism {
  const { tui, version, binDir, binPath, cliEntry, installRoot, metadata } =
    args

  const { verifyEntry } = args

  placeSymlink(binPath, cliEntry)
  let verified = verifyEntry(binPath)

  if (verified === version) {
    return 'symlink'
  }

  // The symlink did not resolve agentplan's own version; fall back to a launcher
  // that runs Node against the absolute entry. Note why, so the switch is not a
  // silent surprise in the step output.
  if (tui) {
    tui.stream.write(
      `${tui.style(
        'symlink entry did not resolve agentplan; using a launcher script instead',
        'dim',
      )}\n`,
    )
  }

  placeLauncher(binPath, cliEntry)
  writeInstallMetadata(installRoot, { ...metadata, binMechanism: 'launcher' })
  verified = verifyEntry(binPath)

  if (verified !== version) {
    throw new Error(
      `agentplan ${version} is installed (pkg and install.json are consistent), ` +
        `but the agentplan entry at ${binPath} could not be wired ` +
        `(symlink and launcher both failed; got ${verified ?? 'no output'}). ` +
        `Re-run the installer, or check that ${binDir} is not a noexec mount ` +
        `and is on your PATH.`,
    )
  }

  return 'launcher'
}

/**
 * Print non-interactive success and PATH guidance.
 *
 * When the bin dir is already on PATH, only the installed/entry lines print.
 * When we wrote (or found) a managed PATH block, the guidance says so and how to
 * pick it up now. Otherwise (opt-out, a manual-config shell like fish/nu, or a
 * failed write) it prints the manual `pathInstruction` block so the user can add
 * the dir themselves.
 */
function printGuidance(args: {
  log: (message: string) => void
  version: string
  binDir: string
  binPath: string
  onPath: boolean
  binMechanism: BinMechanism
  configure: ConfigurePathResult | undefined
}): void {
  const { log, version, binDir, onPath, binMechanism, configure } = args

  log(`agentplan ${version} installed`)
  log(`Entry: ${args.binPath} (${binMechanism})`)

  if (onPath) {
    log('')
    log('Next: agentplan --help')

    return
  }

  if (configure?.kind === 'configured') {
    log('')
    log(`Added ${binDir} to your PATH in ${configure.file}.`)
    log(
      `Open a new terminal (or run: source ${configure.file}) to use agentplan.`,
    )
  } else if (configure?.kind === 'already') {
    log('')
    log(`${binDir} is on your PATH via ${configure.file}.`)
  } else {
    // Not on PATH and nothing was written (opt-out, fish/nu, or a failed write):
    // print the shell-correct manual instructions.
    const instruction = pathInstruction(binDir)

    log('')
    log(`${binDir} is not on your PATH.`)
    log(`  This session:       ${instruction.session}`)
    log(`  Make it permanent:  ${instruction.persistent}`)
  }

  log('')
  log('Next: agentplan --help')
}

export {
  type BinMechanism,
  installSelf,
  type InstallSelfOptions,
  type InstallSelfResult,
}
