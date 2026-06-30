import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

// The killer proof for the self-hosted installer: build the real dist, pack it
// into an npm tarball exactly as a release would, extract it, run
// `agentplan install-self` against the extracted package into a throwaway
// install root and bin dir, and then exercise the INSTALLED bin the way a user
// would. This proves the published artifact installs and runs, not the dev
// `node cli.ts` path.
//
// Paths resolve from this file's URL (never `path.resolve('..')`) so the proof
// survives a repo move, matching the other integration tests here.
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const builtCli = path.join(repoRoot, 'dist', 'cli.mjs')
const defaultBasePath = path.join(repoRoot, 'agentplan.default.json')

const tempRoots: string[] = []

// The extracted package directory, shared across tests in this file. Built and
// packed once in beforeAll because both are expensive.
let extractedPackage = ''

// Parent temp of the shared pack and extract. Cleaned once in afterAll, never by
// the per-test afterEach, which would destroy the shared package for later tests.
let packDir = ''

beforeAll(() => {
  // Run the real build script: vite ui build + tsdown bundle + ui-dist copy.
  // The installed runtime entry can only be the compiled dist/cli.mjs (Node
  // cannot type-strip .ts under node_modules), so the dist is the unit under
  // test.
  const built = childProcess.spawnSync('yarn', ['build'], {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: true,
  })

  expect(
    built.status,
    `yarn build failed:\n${built.stdout}\n${built.stderr}`,
  ).toBe(0)

  // Pack the npm tarball as a release would, then extract it. --ignore-scripts
  // so pack does not re-run the prepare build (dist already exists from above).
  packDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-pack-'))
  const packed = childProcess.spawnSync(
    'npm',
    ['pack', '--ignore-scripts', '--pack-destination', packDir],
    { cwd: repoRoot, encoding: 'utf8' },
  )

  expect(packed.status, `npm pack failed:\n${packed.stderr}`).toBe(0)
  const tarball = packed.stdout.trim().split(/\r?\n/).pop() ?? ''

  expect(tarball).toMatch(/\.tgz$/)

  const extractDir = path.join(packDir, 'extracted')

  fs.mkdirSync(extractDir, { recursive: true })
  const extracted = childProcess.spawnSync(
    'tar',
    ['-xzf', path.join(packDir, tarball), '-C', extractDir],
    { encoding: 'utf8' },
  )

  expect(extracted.status, `tar extract failed:\n${extracted.stderr}`).toBe(0)

  // The npm tarball lays its contents under a top-level package/ directory.
  extractedPackage = path.join(extractDir, 'package')
  expect(fs.existsSync(path.join(extractedPackage, 'dist', 'cli.mjs'))).toBe(
    true,
  )
}, 180000)

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

afterAll(() => {
  if (packDir) fs.rmSync(packDir, { force: true, recursive: true })
})

/** Run the built repo CLI (used to drive install-self and uninstall). */
function runBuiltCli(args: string[], env?: Record<string, string>) {
  return childProcess.spawnSync(process.execPath, [builtCli, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', ...env },
  })
}

/** Run a freshly installed agentplan entry (symlink or launcher) directly. */
function runInstalledBin(
  binPath: string,
  args: string[],
  opts: { cwd?: string; home?: string } = {},
) {
  return childProcess.spawnSync(binPath, args, {
    cwd: opts.cwd,
    encoding: 'utf8',
    // Non-interactive stdio mirrors how install.sh and CI invoke the CLI.
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NO_COLOR: '1',
      ...(opts.home ? { HOME: opts.home } : {}),
    },
  })
}

function freshInstallDirs() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-install-'))

  tempRoots.push(base)
  const installRoot = path.join(base, 'root')
  const binDir = path.join(base, 'bin')

  fs.mkdirSync(binDir, { recursive: true })

  return { base, installRoot, binDir }
}

test('install-self installs the packed CLI and the installed bin runs --help and generate', () => {
  const { installRoot, binDir } = freshInstallDirs()

  const install = runBuiltCli([
    'install-self',
    '--from',
    extractedPackage,
    '--install-root',
    installRoot,
    '--bin-dir',
    binDir,
  ])

  expect(install.status, `${install.stdout}\n${install.stderr}`).toBe(0)
  expect(install.stdout).toContain('installed')

  // Layout: pkg/ and install.json under the install root.
  expect(fs.existsSync(path.join(installRoot, 'pkg'))).toBe(true)
  expect(fs.existsSync(path.join(installRoot, 'install.json'))).toBe(true)

  // The bin entry resolves to the installed pkg's compiled dist/cli.mjs.
  const binPath = path.join(binDir, 'agentplan')

  expect(fs.existsSync(binPath)).toBe(true)
  const resolved = fs.realpathSync(binPath)

  expect(resolved).toBe(
    fs.realpathSync(path.join(installRoot, 'pkg', 'dist', 'cli.mjs')),
  )

  // install.json records the bin entry and version.
  const metadata = JSON.parse(
    fs.readFileSync(path.join(installRoot, 'install.json'), 'utf8'),
  ) as { binPath?: string; version?: string }

  expect(metadata.binPath).toBe(binPath)
  expect(typeof metadata.version).toBe('string')

  // The installed bin runs --help.
  const help = runInstalledBin(binPath, ['--help'])

  expect(help.status, `${help.stdout}\n${help.stderr}`).toBe(0)
  expect(help.stdout).toContain('Usage: agentplan <command> [options]')

  // The installed bin runs generate end to end in a fresh foreign workspace
  // that extends the shipped default. This is the proof the published artifact
  // is runnable, not just resolvable.
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-install-ws-'))

  tempRoots.push(ws)
  fs.copyFileSync(defaultBasePath, path.join(ws, 'agentplan.default.json'))
  fs.writeFileSync(
    path.join(ws, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        targets: {},
      },
      null,
      2,
    )}\n`,
  )
  fs.writeFileSync(
    path.join(ws, 'AGENTS.base.md'),
    '# Project guide\n\nBe excellent to each other.\n',
  )

  const generate = runInstalledBin(binPath, ['generate', '--text'], {
    cwd: ws,
    home: path.join(ws, '.fake-home'),
  })

  expect(generate.status, `${generate.stdout}\n${generate.stderr}`).toBe(0)
  expect(generate.stdout).toContain('Generate complete.')
  const agentsPath = path.join(ws, 'AGENTS.md')

  expect(fs.existsSync(agentsPath)).toBe(true)
  expect(fs.readFileSync(agentsPath, 'utf8')).toContain(
    'Be excellent to each other.',
  )
})

test('a second install-self atomically replaces the install and the bin still runs', () => {
  const { installRoot, binDir } = freshInstallDirs()
  const binPath = path.join(binDir, 'agentplan')

  const first = runBuiltCli([
    'install-self',
    '--from',
    extractedPackage,
    '--install-root',
    installRoot,
    '--bin-dir',
    binDir,
  ])

  expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0)

  // Reinstall over the existing install. The publish swaps pkg atomically and
  // never leaves a hole; the bin entry must still resolve and run afterward.
  const second = runBuiltCli([
    'install-self',
    '--from',
    extractedPackage,
    '--install-root',
    installRoot,
    '--bin-dir',
    binDir,
  ])

  expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(0)

  expect(fs.existsSync(path.join(installRoot, 'pkg'))).toBe(true)
  const version = runInstalledBin(binPath, ['--version'])

  expect(version.status).toBe(0)
  expect(version.stdout.trim().length).toBeGreaterThan(0)
})

test('uninstall removes the install and bin entry but leaves a user workspace untouched', () => {
  const { installRoot, binDir } = freshInstallDirs()
  const binPath = path.join(binDir, 'agentplan')

  const install = runBuiltCli([
    'install-self',
    '--from',
    extractedPackage,
    '--install-root',
    installRoot,
    '--bin-dir',
    binDir,
  ])

  expect(install.status, `${install.stdout}\n${install.stderr}`).toBe(0)

  // Stand up a user workspace with a config and a generated artifact next to it.
  // Uninstall must not touch either.
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-uninstall-ws-'))

  tempRoots.push(ws)
  const userConfig = path.join(ws, 'agentplan.jsonc')

  fs.writeFileSync(userConfig, '{ "targets": {} }\n')
  const userArtifact = path.join(ws, 'AGENTS.md')

  fs.writeFileSync(userArtifact, '# mine\n')

  const uninstall = runBuiltCli(
    ['uninstall', '--install-root', installRoot, '--json'],
    {},
  )

  expect(uninstall.status, `${uninstall.stdout}\n${uninstall.stderr}`).toBe(0)
  const result = JSON.parse(uninstall.stdout) as {
    removed: boolean
    binRemoved: boolean
  }

  expect(result.removed).toBe(true)
  expect(result.binRemoved).toBe(true)

  // Install artifacts gone, bin entry gone.
  expect(fs.existsSync(path.join(installRoot, 'pkg'))).toBe(false)
  expect(fs.existsSync(path.join(installRoot, 'install.json'))).toBe(false)
  expect(fs.existsSync(binPath)).toBe(false)

  // User workspace config and generated artifact untouched.
  expect(fs.readFileSync(userConfig, 'utf8')).toBe('{ "targets": {} }\n')
  expect(fs.readFileSync(userArtifact, 'utf8')).toBe('# mine\n')

  // Uninstalling again is a clean no-op.
  const again = runBuiltCli(['uninstall', '--install-root', installRoot])

  expect(again.status).toBe(0)
  expect(again.stdout).toContain('not installed')
})
