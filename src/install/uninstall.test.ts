import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { configurePath } from './configure-path.ts'
import { uninstall } from './uninstall.ts'

const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

/**
 * Stand up an install root that looks like a real install: a pkg/ dir with a
 * compiled entry, install.json recording the bin entry, and an `agentplan`
 * symlink in a bin dir pointing into pkg/. Returns the key paths.
 */
function makeInstall(
  opts: { foreignBin?: boolean; pathConfigFile?: string } = {},
) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-uninstall-'))

  tempRoots.push(base)
  const installRoot = path.join(base, 'root')
  const binDir = path.join(base, 'bin')
  const pkgDir = path.join(installRoot, 'pkg')
  const entry = path.join(pkgDir, 'dist', 'cli.mjs')

  fs.mkdirSync(path.dirname(entry), { recursive: true })
  fs.writeFileSync(entry, '#!/usr/bin/env node\n')
  fs.mkdirSync(binDir, { recursive: true })

  const binPath = path.join(binDir, 'agentplan')

  if (opts.foreignBin) {
    // A real file the installer did not create: it must be left untouched.
    fs.writeFileSync(binPath, '#!/bin/sh\necho not ours\n')
  } else {
    fs.symlinkSync(entry, binPath)
  }

  const metadata: Record<string, unknown> = {
    version: '0.1.0',
    binDir,
    binPath,
  }

  if (opts.pathConfigFile) {
    metadata.pathConfig = { file: opts.pathConfigFile }
  }

  fs.writeFileSync(
    path.join(installRoot, 'install.json'),
    `${JSON.stringify(metadata, null, 2)}\n`,
  )

  return { base, installRoot, binDir, binPath, pkgDir }
}

test('uninstall removes pkg, install.json, the bin entry, and the now-empty root', () => {
  const { installRoot, binPath } = makeInstall()

  const result = uninstall({ installRoot })

  expect(result.removed).toBe(true)
  expect(result.binRemoved).toBe(true)
  expect(result.binPath).toBe(binPath)
  expect(result.rootRemoved).toBe(true)
  expect(fs.existsSync(path.join(installRoot, 'pkg'))).toBe(false)
  expect(fs.existsSync(path.join(installRoot, 'install.json'))).toBe(false)
  expect(fs.existsSync(binPath)).toBe(false)
  expect(fs.existsSync(installRoot)).toBe(false)
})

test('uninstall leaves a workspace config and generated artifacts untouched', () => {
  const { base, installRoot } = makeInstall()
  // A user workspace living next to the install (worst case: shared parent).
  const ws = path.join(base, 'workspace')

  fs.mkdirSync(ws, { recursive: true })
  const config = path.join(ws, 'agentplan.jsonc')
  const agents = path.join(ws, 'AGENTS.md')

  fs.writeFileSync(config, '{ "harnesses": {} }\n')
  fs.writeFileSync(agents, '# generated\n')

  uninstall({ installRoot })

  expect(fs.readFileSync(config, 'utf8')).toBe('{ "harnesses": {} }\n')
  expect(fs.readFileSync(agents, 'utf8')).toBe('# generated\n')
})

test('uninstall keeps a foreign bin entry it did not create', () => {
  const { installRoot, binPath } = makeInstall({ foreignBin: true })

  const result = uninstall({ installRoot })

  expect(result.removed).toBe(true)
  expect(result.binRemoved).toBe(false)
  expect(result.foreignBin).toBe(true)
  // The foreign file is still there; only the install artifacts were removed.
  expect(fs.existsSync(binPath)).toBe(true)
  expect(fs.readFileSync(binPath, 'utf8')).toContain('not ours')
})

test('uninstall reports nothing to remove when no install.json is present', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-uninstall-'))

  tempRoots.push(base)
  const installRoot = path.join(base, 'root')

  fs.mkdirSync(installRoot, { recursive: true })

  const result = uninstall({ installRoot })

  expect(result.removed).toBe(false)
  expect(result.binRemoved).toBe(false)
})

test('uninstall --dry-run reports the plan without mutating anything', () => {
  const { installRoot, binPath, pkgDir } = makeInstall()

  const result = uninstall({ installRoot, dryRun: true })

  // It predicts the same outcome the live run would produce.
  expect(result.dryRun).toBe(true)
  expect(result.removed).toBe(true)
  expect(result.binRemoved).toBe(true)
  expect(result.binPath).toBe(binPath)
  expect(result.rootRemoved).toBe(true)

  // Nothing was touched.
  expect(fs.existsSync(pkgDir)).toBe(true)
  expect(fs.existsSync(path.join(installRoot, 'install.json'))).toBe(true)
  expect(fs.existsSync(binPath)).toBe(true)
})

test('uninstall --dry-run predicts the root survives when a sibling remains', () => {
  const { installRoot } = makeInstall()

  fs.writeFileSync(path.join(installRoot, 'keep-me.txt'), 'keep\n')

  const result = uninstall({ installRoot, dryRun: true })

  expect(result.rootRemoved).toBe(false)
  expect(fs.existsSync(installRoot)).toBe(true)
})

test('uninstall removes exactly the managed PATH block configurePath wrote, leaving surrounding content intact', () => {
  const { base, installRoot } = makeInstall({
    // Placeholder; overwritten below once the rc path is known.
  })

  const home = path.join(base, 'home')

  fs.mkdirSync(home, { recursive: true })
  const rc = path.join(home, '.zshrc')
  // Prior content ends in a newline; configurePath appends the block after one
  // separating newline. Removing the block strips the block plus that one
  // separating newline, so the prior content is restored byte-for-byte.
  const prior = 'export EDITOR=vim\nalias ll="ls -la"\n'

  fs.writeFileSync(rc, prior, 'utf8')

  const binDir = path.join(home, '.local', 'bin')
  const configured = configurePath({ binDir, home, env: {}, shell: '/bin/zsh' })

  expect(configured.kind).toBe('configured')
  // The block really was appended after the prior content.
  expect(fs.readFileSync(rc, 'utf8')).toContain(
    '# >>> agentplan PATH (managed)',
  )

  // Record the rc in install.json so uninstall knows to strip it.
  const metadataPath = path.join(installRoot, 'install.json')
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))

  metadata.pathConfig = { file: rc }
  fs.writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`)

  const result = uninstall({ installRoot })

  expect(result.pathConfigFile).toBe(rc)
  expect(result.pathConfigRemoved).toBe(true)
  // The managed block is gone and the prior content, including its own trailing
  // newline, is restored byte-for-byte.
  expect(fs.readFileSync(rc, 'utf8')).toBe(prior)
})

test('uninstall --dry-run predicts PATH block removal without editing the rc', () => {
  const { base, installRoot } = makeInstall()
  const home = path.join(base, 'home')

  fs.mkdirSync(home, { recursive: true })
  const rc = path.join(home, '.zshrc')

  configurePath({
    binDir: path.join(home, '.local', 'bin'),
    home,
    env: {},
    shell: '/bin/zsh',
  })
  const before = fs.readFileSync(rc, 'utf8')

  const metadataPath = path.join(installRoot, 'install.json')
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))

  metadata.pathConfig = { file: rc }
  fs.writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`)

  const result = uninstall({ installRoot, dryRun: true })

  expect(result.pathConfigFile).toBe(rc)
  expect(result.pathConfigRemoved).toBe(true)
  // The rc is untouched by the dry run.
  expect(fs.readFileSync(rc, 'utf8')).toBe(before)
})

test('uninstall reports no PATH block removal when none was recorded', () => {
  const { installRoot } = makeInstall()

  const result = uninstall({ installRoot })

  expect(result.pathConfigFile).toBe(null)
  expect(result.pathConfigRemoved).toBe(false)
})

test('uninstall preserves a sibling file in the install root and does not remove the root', () => {
  const { installRoot } = makeInstall()
  // A sibling cache file lives in the install root (e.g. when
  // AGENTPLAN_INSTALL_ROOT overlaps another data dir). The root must survive.
  const sibling = path.join(installRoot, 'keep-me.txt')

  fs.writeFileSync(sibling, 'keep\n')

  const result = uninstall({ installRoot })

  expect(result.removed).toBe(true)
  expect(result.rootRemoved).toBe(false)
  expect(fs.existsSync(installRoot)).toBe(true)
  expect(fs.readFileSync(sibling, 'utf8')).toBe('keep\n')
})
