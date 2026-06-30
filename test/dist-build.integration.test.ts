import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeAll, expect, test } from 'vitest'

// Proves the shipped artifact, not the dev `node cli.ts` path. agentplan must
// ship compiled ESM because Node disables type-stripping under node_modules, so
// a consumer that installs agentplan can only run `dist/cli.mjs`. We build the
// dist (the unit under test) and then exercise the built CLI exactly as a
// consumer would: from a directory with no relation to this repo.
//
// Paths resolve from this file's URL (never `path.resolve('..')`) so the proof
// survives a repo move, matching the other integration tests here.
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const builtCli = path.join(repoRoot, 'dist', 'cli.mjs')
const builtUiDistIndex = path.join(repoRoot, 'dist', 'ui-dist', 'index.html')
const defaultBasePath = path.join(repoRoot, 'agentplan.default.json')

const tempRoots: string[] = []

beforeAll(() => {
  // Run the real build script: vite ui build + tsdown bundle + ui-dist copy.
  // A fresh dist proves the build produces a runnable artifact from scratch on
  // every CI run.
  const built = childProcess.spawnSync('yarn', ['build'], {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: true,
  })

  expect(
    built.status,
    `yarn build failed:\n${built.stdout}\n${built.stderr}`,
  ).toBe(0)
}, 120000)

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

function runBuiltCli(args: string[], cwd: string) {
  return childProcess.spawnSync(process.execPath, [builtCli, ...args], {
    cwd,
    encoding: 'utf8',
    // A fake home with no harness markers keeps host detection off the real
    // machine, matching portability-cli.integration.test.ts.
    env: { ...process.env, NO_COLOR: '1', HOME: path.join(cwd, '.fake-home') },
  })
}

test('the build produces a self-contained dist/cli.mjs and a dist/ui-dist bundle', () => {
  expect(fs.existsSync(builtCli)).toBe(true)
  expect(fs.existsSync(builtUiDistIndex)).toBe(true)

  // The shebang must survive compilation so the artifact stays directly
  // executable as a CLI.
  const firstLine = fs.readFileSync(builtCli, 'utf8').split('\n', 1)[0]

  expect(firstLine).toBe('#!/usr/bin/env node')

  // The vendored jsonc-parser is the sole runtime dependency and must be inlined,
  // never left as an external `jsonc-parser` import that a consumer's node_modules
  // would have to satisfy.
  const bundle = fs.readFileSync(builtCli, 'utf8')

  expect(bundle).not.toMatch(/from\s+['"]jsonc-parser['"]/)
  expect(bundle).not.toMatch(/require\(\s*['"]jsonc-parser['"]\s*\)/)
})

test('the built CLI boots from a directory with no node_modules', () => {
  // A bare temp dir with no node_modules and no relation to this repo: the proof
  // that the bundle carries everything it needs at runtime.
  const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-dist-help-'))

  tempRoots.push(bareDir)

  const result = runBuiltCli(['--help'], bareDir)

  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  expect(result.stdout).toContain('Usage: agentplan <command> [options]')
  // A missing inlined dependency surfaces as a module-resolution error; assert it
  // never happens so a regression in bundling is caught here.
  expect(`${result.stdout}${result.stderr}`).not.toMatch(/Cannot find module/i)
  expect(`${result.stdout}${result.stderr}`).not.toContain(
    'ERR_MODULE_NOT_FOUND',
  )
})

test('the built CLI generates in a fresh workspace that extends the shipped default', () => {
  // A minimal foreign workspace: only its own config extending the tool's neutral
  // default plus one instruction file the default's `AGENTS.*.md` glob picks up,
  // mirroring portability-cli.integration.test.ts.
  const workspaceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-dist-generate-'),
  )

  tempRoots.push(workspaceRoot)

  fs.copyFileSync(
    defaultBasePath,
    path.join(workspaceRoot, 'agentplan.default.json'),
  )
  fs.writeFileSync(
    path.join(workspaceRoot, 'agentplan.jsonc'),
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
    path.join(workspaceRoot, 'AGENTS.base.md'),
    '# Project guide\n\nBe excellent to each other.\n',
  )

  const result = runBuiltCli(['generate', '--text'], workspaceRoot)

  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  expect(result.stdout).toContain('Generate complete.')

  // The default's instruction glob produced a real AGENTS.md from the source.
  const agentsPath = path.join(workspaceRoot, 'AGENTS.md')

  expect(fs.existsSync(agentsPath)).toBe(true)
  expect(fs.readFileSync(agentsPath, 'utf8')).toContain(
    'Be excellent to each other.',
  )

  // A second run is a clean no-op, proving the built CLI is idempotent.
  const second = runBuiltCli(['generate', '--text'], workspaceRoot)

  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')
})

test('the dashboard ui-dist resolves from the compiled entry location', () => {
  // src/ui.ts resolves the dashboard as `ui-dist` next to the compiled entry's
  // own import.meta.url. After compilation that entry is dist/cli.mjs, so the
  // resolved path must be dist/ui-dist. Reproduce that exact computation against
  // the built entry's location and assert the bundle is there.
  const compiledEntryUrl = pathToFileURL(builtCli).href
  const resolvedUiDist = path.join(
    path.dirname(fileURLToPath(compiledEntryUrl)),
    'ui-dist',
  )

  expect(resolvedUiDist).toBe(path.join(repoRoot, 'dist', 'ui-dist'))
  expect(fs.existsSync(path.join(resolvedUiDist, 'index.html'))).toBe(true)
})
