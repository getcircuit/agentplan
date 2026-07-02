/**
 * agentplan release script.
 *
 * Steps 1-7 (build/pack/sign/validate) are shared by both modes:
 *   1. Preflight: derive the tag. In create mode this also asserts main
 *      branch + clean working tree and fails fast if the tag already exists
 *      on origin. In upload mode (see below) that preflight is skipped.
 *   2. `yarn build` (produces dist/cli.mjs + dist/ui).
 *   3. `npm pack --json --ignore-scripts` -> agentplan-<version>.tgz.
 *   4. Compute sha256 sidecar (format: `<hash>  <filename>`).
 *   5. Write agentplan-<version>.release.json manifest.
 *   6. Copy install.sh into the release dir.
 *   7. 3-way validation: computed == sidecar == manifest.cli.sha256,
 *      manifest.cli.asset == tarball name, tarball contains package/dist/cli.mjs.
 *
 * Step 8 branches on mode:
 *   - create mode (default): `gh release create --generate-notes` publishes
 *     the assets on a brand-new release, with a GitHub-generated changelog.
 *   - upload mode (--upload): `gh release upload --clobber` attaches the
 *     assets to a release that already exists (created by bumpy's `ci
 *     release` publish step). Used by the release-assets workflow, which
 *     runs on `release: published` at a detached tag commit — the release
 *     (and its tag) already exist, so preflight only needs to read the
 *     version, not assert branch/clean-tree/tag-must-not-exist.
 *
 * Flags:
 *   --dry-run   stop after step 7, print asset list + sha + manifest (default)
 *   --publish   run step 8 in create mode (requires explicit opt-in)
 *   --upload    run step 8 in upload mode instead of create mode; combine
 *               with --publish to actually upload, or leave --dry-run (the
 *               default) to print the upload plan without calling gh
 *
 * Tag derivation: read from package.json version (agentplan@<version>,
 * matching bumpy's tag format), unless the RELEASE_TAG env var is set, which
 * overrides it.
 *
 * Usage:
 *   node scripts/release/release.ts
 *   node scripts/release/release.ts --publish
 *   node scripts/release/release.ts --dry-run --upload
 *   RELEASE_TAG=agentplan@1.2.3 node scripts/release/release.ts --upload --publish
 */

import crypto from 'node:crypto'
import { execFileSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, styleText } from 'node:util'
import { parseNpmPackReport } from './npm-pack-report.ts'
import { remoteTagExists } from './remote-tags.ts'
import { parseReleaseManifest } from '../../src/install/release-manifest.ts'
import { assertSafeTarEntries } from '../../src/update/tar-safety.ts'

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
)

const releaseDir = path.join(packageRoot, 'artifacts', 'release')

function logStep(message: string): void {
  console.log(styleText('cyan', `• ${message}`))
}

function logSuccess(message: string): void {
  console.log(styleText('green', `  ✓ ${message}`))
}

function logInfo(message: string): void {
  console.log(`  ${message}`)
}

function run(
  command: string,
  opts: { cwd?: string; stdio?: 'inherit' | 'pipe' } = {},
): string {
  const { cwd = packageRoot, stdio = 'inherit' } = opts

  return execSync(command, {
    cwd,
    stdio,
    encoding: 'utf8',
  }) as string
}

function readPackageVersion(): string {
  const raw = fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')
  const parsed = JSON.parse(raw) as { name?: unknown; version?: unknown }

  if (typeof parsed.version !== 'string' || parsed.version.length === 0) {
    throw new Error('package.json is missing a version field')
  }

  return parsed.version
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/**
 * Derive the release tag from package.json's version (agentplan@<version>,
 * matching bumpy's tag format — see .bumpy/_config.json), unless RELEASE_TAG
 * overrides it. The override exists for the release-assets workflow: it runs
 * on `release: published` at a detached commit for the tag bumpy already
 * created, so the tag is known from the event payload (already in
 * `agentplan@<version>` form) rather than needing to be re-derived from a
 * checked-out package.json.
 */
function deriveTag(version: string): string {
  return process.env.RELEASE_TAG || `agentplan@${version}`
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256')

  hash.update(fs.readFileSync(filePath))

  return hash.digest('hex')
}

function preflight(): { version: string; tag: string } {
  logStep('Checking release preconditions')

  const branch = run('git branch --show-current', { stdio: 'pipe' }).trim()

  if (branch !== 'main') {
    throw new Error(
      `release must run from main; current branch is ${branch || 'unknown'}. Run: git checkout main`,
    )
  }

  const status = run('git status --porcelain', { stdio: 'pipe' }).trim()

  if (status.length > 0) {
    throw new Error(
      'release requires a clean working tree. Commit or stash local changes, then rerun.',
    )
  }

  const version = readPackageVersion()
  const tag = deriveTag(version)

  // Fail fast on a duplicate tag, before any build/pack/upload work. Otherwise
  // the first signal of a collision is `gh release create` rejecting the tag
  // after the entire build has already run.
  const lsRemote = run(`git ls-remote --tags origin ${shellQuote(tag)}`, {
    stdio: 'pipe',
  })

  if (remoteTagExists(lsRemote, tag)) {
    throw new Error(
      `tag ${tag} already exists on origin. Bump the version in package.json before releasing.`,
    )
  }

  logSuccess(`version ${version} (tag ${tag})`)

  return { version, tag }
}

/**
 * Skips the on-main / clean-tree / tag-must-not-exist checks that `preflight`
 * enforces for create mode. Used by --force (manual dry-runs against
 * uncommitted changes) and by --upload (the release-assets workflow runs
 * detached at the release tag's commit, where the tag already exists on
 * purpose — it's the release bumpy just created).
 */
function preflightVersionOnly(): { version: string; tag: string } {
  const version = readPackageVersion()
  const tag = deriveTag(version)

  logSuccess(`version ${version} (tag ${tag}) [preflight skipped]`)

  return { version, tag }
}

function build(): void {
  logStep('Running npm run build')
  run('npm run build', { stdio: 'inherit' })
  const cliPath = path.join(packageRoot, 'dist', 'cli.mjs')

  if (!fs.existsSync(cliPath)) {
    throw new Error(`build did not produce dist/cli.mjs at ${cliPath}`)
  }

  logSuccess('dist/cli.mjs present')
}

function pack(version: string): { tarballPath: string; tarballName: string } {
  logStep('Packing release tarball')
  fs.mkdirSync(releaseDir, { recursive: true })

  const expectedName = `agentplan-${version}.tgz`
  const expectedPath = path.join(releaseDir, expectedName)

  const packOutput = run(
    `npm pack --json --ignore-scripts --pack-destination ${shellQuote(releaseDir)}`,
    { cwd: packageRoot, stdio: 'pipe' },
  )

  const report = parseNpmPackReport(packOutput)
  const packedFilename = report[0]?.filename

  if (!packedFilename) {
    throw new Error('npm pack JSON report contained no entries')
  }

  const packedPath = path.join(releaseDir, packedFilename)

  if (packedPath !== expectedPath) {
    fs.renameSync(packedPath, expectedPath)
  }

  if (!fs.existsSync(expectedPath)) {
    throw new Error(`expected tarball not found at ${expectedPath}`)
  }

  logSuccess(`tarball: ${expectedName}`)

  return { tarballPath: expectedPath, tarballName: expectedName }
}

function writeSidecar(
  tarballPath: string,
  tarballName: string,
): { sha256: string; sidecarPath: string } {
  logStep('Computing sha256')
  const sha256 = sha256File(tarballPath)
  const sidecarPath = `${tarballPath}.sha256`

  fs.writeFileSync(sidecarPath, `${sha256}  ${tarballName}\n`, 'utf8')
  logSuccess(`${sha256}  ${tarballName}`)

  return { sha256, sidecarPath }
}

function writeManifest({
  version,
  tag,
  tarballName,
  sha256,
  size,
}: {
  version: string
  tag: string
  tarballName: string
  sha256: string
  size: number
}): { manifestPath: string; manifestName: string } {
  logStep('Writing release manifest')

  const commit = run('git rev-parse HEAD', { stdio: 'pipe' }).trim()

  const manifestData = {
    version,
    tag,
    commit,
    cli: {
      asset: tarballName,
      sha256,
      size,
    },
  }

  // Validate the manifest we are about to write parses cleanly.
  parseReleaseManifest(manifestData)

  const manifestName = `agentplan-${version}.release.json`
  const manifestPath = path.join(releaseDir, manifestName)

  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify(manifestData, null, 2)}\n`,
    'utf8',
  )

  logSuccess(manifestName)

  return { manifestPath, manifestName }
}

function copyInstallScript(): string {
  logStep('Copying install.sh')
  const src = path.join(packageRoot, 'install.sh')
  const dest = path.join(releaseDir, 'install.sh')

  if (!fs.existsSync(src)) {
    throw new Error(`install.sh not found at ${src}`)
  }

  fs.copyFileSync(src, dest)
  fs.chmodSync(dest, 0o755)
  logSuccess('install.sh copied')

  return dest
}

function validate({
  tarballPath,
  tarballName,
  sidecarPath,
  manifestPath,
  computedSha256,
}: {
  tarballPath: string
  tarballName: string
  sidecarPath: string
  manifestPath: string
  computedSha256: string
}): void {
  logStep('Validating assets')

  const sidecarContent = fs.readFileSync(sidecarPath, 'utf8')
  const sidecarSha = sidecarContent.trim().split(/\s+/)[0]

  if (!sidecarSha) {
    throw new Error('sidecar file is empty or malformed')
  }

  const manifestContent = fs.readFileSync(manifestPath, 'utf8')
  const manifest = parseReleaseManifest(JSON.parse(manifestContent))
  const manifestSha = manifest.cli?.sha256
  const manifestAsset = manifest.cli?.asset

  if (!manifestSha) {
    throw new Error('manifest is missing cli.sha256')
  }

  if (computedSha256 !== sidecarSha) {
    throw new Error(
      `sha256 mismatch: computed=${computedSha256} sidecar=${sidecarSha}`,
    )
  }

  if (sidecarSha !== manifestSha) {
    throw new Error(
      `sha256 mismatch: sidecar=${sidecarSha} manifest.cli.sha256=${manifestSha}`,
    )
  }

  logSuccess('3-way sha256 agreement confirmed')

  if (manifestAsset !== tarballName) {
    throw new Error(
      `manifest.cli.asset=${manifestAsset} does not match tarball name=${tarballName}`,
    )
  }

  logSuccess(`manifest.cli.asset matches tarball name`)

  const tarListOutput = execFileSync('tar', ['-tzf', tarballPath], {
    encoding: 'utf8',
  })

  const rawEntries = tarListOutput.split('\n')
  const entries = rawEntries.map((l) => l.trim())
  const verboseListOutput = execFileSync('tar', ['-tvf', tarballPath], {
    encoding: 'utf8',
  })

  const verboseEntries = verboseListOutput.split('\n')

  // Defense in depth: the published tarball must contain no entry that could
  // escape extraction on a consumer (absolute path, traversal, anything outside
  // package/, or any non-regular, non-directory entry such as a symlink). This
  // is the same guard install.sh and update apply at extraction time, asserted
  // here so a malformed pack never ships.
  assertSafeTarEntries(rawEntries, verboseEntries)
  logSuccess('tarball entries are all safe package/ members')

  if (!entries.includes('package/dist/cli.mjs')) {
    throw new Error(
      `tarball does not contain package/dist/cli.mjs. Entries: ${entries.filter(Boolean).join(', ')}`,
    )
  }

  logSuccess('tarball contains package/dist/cli.mjs')

  // The dashboard must ship too. A build that skipped the vite UI step would
  // otherwise pass validation green and degrade `agentplan ui` to a stub.
  if (!entries.includes('package/dist/ui/index.html')) {
    throw new Error(
      `tarball does not contain package/dist/ui/index.html (the dashboard). ` +
        `Entries: ${entries.filter(Boolean).join(', ')}`,
    )
  }

  logSuccess('tarball contains package/dist/ui/index.html')
}

function printDryRunReport({
  version,
  tag,
  sha256,
  manifestPath,
  releaseDir: dir,
  isUpload,
}: {
  version: string
  tag: string
  sha256: string
  manifestPath: string
  releaseDir: string
  isUpload: boolean
}): void {
  const assets = fs.readdirSync(dir).sort()

  console.log('')
  console.log(styleText('bold', `Dry-run complete: ${tag}`))
  console.log('')
  console.log('Release directory:', dir)
  console.log('')
  console.log('Assets:')
  for (const asset of assets) {
    const stat = fs.statSync(path.join(dir, asset))

    logInfo(`${asset}  (${stat.size} bytes)`)
  }

  console.log('')
  console.log('sha256:', sha256)
  console.log('')
  console.log('Manifest:')
  console.log(fs.readFileSync(manifestPath, 'utf8'))

  if (isUpload) {
    console.log(
      styleText(
        'bold',
        `Upload plan: gh release upload ${tag} <${assets.length} assets> --clobber`,
      ),
    )
    console.log(
      styleText(
        'yellow',
        'Stopping here (dry-run). Pass --publish --upload to attach these assets to the existing release.',
      ),
    )

    return
  }

  console.log(
    styleText(
      'yellow',
      'Stopping here (dry-run). Pass --publish to create the release.',
    ),
  )
}

function publishCreate({
  tag,
  tarballPath,
  sidecarPath,
  manifestPath,
  installScriptPath,
}: {
  tag: string
  tarballPath: string
  sidecarPath: string
  manifestPath: string
  installScriptPath: string
}): void {
  logStep(`Creating GitHub release ${tag}`)
  const assets = [tarballPath, sidecarPath, manifestPath, installScriptPath]
    .map(shellQuote)
    .join(' ')

  const title = `agentplan ${tag}`

  // `--generate-notes` lets GitHub build the changelog from the commits and PRs
  // since the previous tag, instead of a static one-line stub. The title stays
  // explicit so the release reads `agentplan <tag>`.
  run(
    `gh release create ${shellQuote(tag)} ${assets}` +
      ` --repo getcircuit/agentplan` +
      ` --title ${shellQuote(title)}` +
      ` --generate-notes`,
    { stdio: 'inherit' },
  )
  logSuccess(`GitHub release ${tag} published`)
}

/**
 * Attaches the build assets to a release that already exists. Used by the
 * release-assets workflow: bumpy's `ci release` publish step already created
 * the GitHub release (tag, title, changelog) when it merged the Version
 * Packages PR — this just uploads the CLI tarball/sidecar/manifest/installer
 * onto it. `--clobber` makes the upload idempotent if the workflow reruns.
 */
function publishUpload({
  tag,
  tarballPath,
  sidecarPath,
  manifestPath,
  installScriptPath,
}: {
  tag: string
  tarballPath: string
  sidecarPath: string
  manifestPath: string
  installScriptPath: string
}): void {
  logStep(`Uploading assets to GitHub release ${tag}`)
  const assets = [tarballPath, sidecarPath, manifestPath, installScriptPath]
    .map(shellQuote)
    .join(' ')

  run(
    `gh release upload ${shellQuote(tag)} ${assets}` +
      ` --repo getcircuit/agentplan` +
      ` --clobber`,
    { stdio: 'inherit' },
  )
  logSuccess(`Assets uploaded to GitHub release ${tag}`)
}

function main(): void {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: true },
      publish: { type: 'boolean', default: false },
      // Attach assets to an existing release instead of creating a new one.
      // Used by the release-assets workflow (release: published), which runs
      // detached at the release tag's commit after bumpy has already created
      // the release.
      upload: { type: 'boolean', default: false },
      // Skip branch and clean-tree checks. Useful when running the script
      // against uncommitted changes during development or CI dry-runs.
      force: { type: 'boolean', default: false },
    },
    strict: false,
  })

  const isDryRun = values.publish !== true
  const isUpload = values.upload === true
  // Upload mode always skips the create-mode preflight: the workflow runs
  // detached at the release tag's commit, where the tag already exists on
  // purpose (it's the release bumpy just created), and there is no "main
  // branch" to be on.
  const skipPreflight = values.force === true || isUpload

  if (isDryRun) {
    console.log(styleText('yellow', 'Running in dry-run mode (steps 1-7 only)'))
  } else if (isUpload) {
    console.log(
      styleText(
        'cyan',
        'Running with --publish --upload: will attach assets to an existing GitHub release',
      ),
    )
  } else {
    console.log(
      styleText('cyan', 'Running with --publish: will create a GitHub release'),
    )
  }

  if (skipPreflight) {
    console.log(
      styleText(
        'yellow',
        `Skipping preflight checks (${isUpload ? '--upload' : '--force'})`,
      ),
    )
  }

  console.log('')

  const { version, tag } = skipPreflight ? preflightVersionOnly() : preflight()

  build()

  const { tarballPath, tarballName } = pack(version)
  const { size } = fs.statSync(tarballPath)
  const { sha256: computedSha256, sidecarPath } = writeSidecar(
    tarballPath,
    tarballName,
  )

  const { manifestPath } = writeManifest({
    version,
    tag,
    tarballName,
    sha256: computedSha256,
    size,
  })

  const installScriptPath = copyInstallScript()

  validate({
    tarballPath,
    tarballName,
    sidecarPath,
    manifestPath,
    computedSha256,
  })

  if (isDryRun) {
    printDryRunReport({
      version,
      tag,
      sha256: computedSha256,
      manifestPath,
      releaseDir,
      isUpload,
    })

    return
  }

  const publishStep = isUpload ? publishUpload : publishCreate

  publishStep({
    tag,
    tarballPath,
    sidecarPath,
    manifestPath,
    installScriptPath,
  })
}

main()
