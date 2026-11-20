import childProcess from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

// Asserts the npm tarball packlist and package.json bin are correct for the
// published package. Does NOT do a full npm install (too slow for a unit check);
// the tarball-install proof lives in the manual verification step.

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

// dist/ is gitignored and built once for the integration suite by
// test/build-dist.setup.ts, so the packlist below inspects an existing dist.

type PacklistEntry = {
  path: string
}

function packDryRun(): PacklistEntry[] {
  const result = childProcess.spawnSync(
    'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: repoRoot, encoding: 'utf8' },
  )

  if (result.status !== 0) {
    throw new Error(`npm pack --dry-run failed:\n${result.stderr}`)
  }

  // --ignore-scripts stops the prepare build from writing to stdout (its logs can
  // contain a `[`, e.g. an ANSI escape, which corrupts the parse), so stdout is
  // the clean JSON packlist. dist already exists from setup. Slice from the
  // first `[` as defense against any stray leading output.
  const jsonStart = result.stdout.indexOf('[')

  if (jsonStart === -1) {
    throw new Error(`No JSON array found in npm pack output:\n${result.stdout}`)
  }

  const parsed = JSON.parse(result.stdout.slice(jsonStart)) as Array<{
    files: PacklistEntry[]
  }>

  return parsed[0]?.files ?? []
}

test('packlist includes dist and excludes src, test, and ui', () => {
  const files = packDryRun()
  const paths = files.map((f) => f.path)

  expect(paths.some((p) => p.startsWith('dist/'))).toBe(true)

  for (const excluded of ['src/', 'test/', 'ui/']) {
    const hit = paths.find((p) => p.startsWith(excluded))

    expect(
      hit,
      `unexpected packlist entry under ${excluded}: ${hit}`,
    ).toBeUndefined()
  }
})

test('packlist includes dist/cli.mjs', () => {
  const files = packDryRun()
  const paths = files.map((f) => f.path)

  expect(paths).toContain('dist/cli.mjs')
})

test('release package includes the project license and third-party notices', () => {
  const paths = packDryRun().map((file) => file.path)

  expect(paths).toContain('LICENSE')
  expect(paths).toContain('THIRD_PARTY_NOTICES.md')
})

test('package.json bin points to dist/cli.mjs', () => {
  const pkgPath = path.join(repoRoot, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
    bin?: string | Record<string, string>
  }

  // npm accepts either { "agentplan": "./dist/cli.mjs" } or the single-bin
  // shorthand `"bin": "./dist/cli.mjs"`; resolve both to the agentplan target.
  const agentplanBin =
    typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.agentplan

  expect(agentplanBin).toBe('./dist/cli.mjs')
})

test('package.json exports contains package.json self-reference', () => {
  const pkgPath = path.join(repoRoot, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
    exports?: Record<string, string>
  }

  expect(pkg.exports?.['./package.json']).toBe('./package.json')
})
