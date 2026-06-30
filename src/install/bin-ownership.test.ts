import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { isManagedBinEntry } from './bin-ownership.ts'
import { cliEntryForInstallRoot, launcherScript } from './launcher-script.ts'
import { LAUNCHER_MARKER } from './launcher-marker.ts'

let installRoot = ''
let binDir = ''

beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-bin-own-'))

  installRoot = path.join(base, 'install')
  binDir = path.join(base, 'bin')
  fs.mkdirSync(installRoot, { recursive: true })
  fs.mkdirSync(binDir, { recursive: true })
})

afterEach(() => {
  fs.rmSync(path.dirname(installRoot), { force: true, recursive: true })
})

test('a symlink resolving under the install root is owned', () => {
  const cliEntry = cliEntryForInstallRoot(installRoot)

  fs.mkdirSync(path.dirname(cliEntry), { recursive: true })
  fs.writeFileSync(cliEntry, '#!/usr/bin/env node\n')
  const binPath = path.join(binDir, 'agentplan')

  fs.symlinkSync(cliEntry, binPath)

  expect(isManagedBinEntry(binPath, installRoot)).toBe(true)
})

test('the exact generated launcher body is owned', () => {
  const binPath = path.join(binDir, 'agentplan')
  const body = launcherScript(cliEntryForInstallRoot(installRoot))

  fs.writeFileSync(binPath, body, { mode: 0o755 })

  expect(isManagedBinEntry(binPath, installRoot)).toBe(true)
})

test('a foreign file that merely contains the marker is REFUSED', () => {
  // A near miss: it carries the marker AND mentions a path under the install
  // root, so the old loose substring match would have claimed it. The exact-body
  // check rejects it because the surrounding bytes are not the generated body.
  const binPath = path.join(binDir, 'agentplan')
  const cliEntry = cliEntryForInstallRoot(installRoot)
  const foreign =
    `#!/bin/sh\n${LAUNCHER_MARKER}\n` +
    `# the user's own wrapper that happens to mention ${cliEntry}\n` +
    `echo "doing my own thing"\nexec node '${cliEntry}' "$@"\n`

  fs.writeFileSync(binPath, foreign, { mode: 0o755 })

  expect(isManagedBinEntry(binPath, installRoot)).toBe(false)
})

test('a launcher whose exec entry points at a different root is REFUSED', () => {
  // Same marker and shape as ours, but it execs some OTHER install's CLI entry.
  // It is that install's launcher, not this one's, so it is not ours to touch.
  const binPath = path.join(binDir, 'agentplan')
  const otherRoot = path.join(path.dirname(installRoot), 'other-install')
  const body = launcherScript(cliEntryForInstallRoot(otherRoot))

  fs.writeFileSync(binPath, body, { mode: 0o755 })

  expect(isManagedBinEntry(binPath, installRoot)).toBe(false)
})

test('a launcher missing the trailing newline is REFUSED', () => {
  // Byte-for-byte means byte-for-byte: a launcher whose body was truncated or
  // re-saved without the trailing newline is not the canonical body.
  const binPath = path.join(binDir, 'agentplan')
  const body = launcherScript(cliEntryForInstallRoot(installRoot))

  fs.writeFileSync(binPath, body.trimEnd(), { mode: 0o755 })

  expect(isManagedBinEntry(binPath, installRoot)).toBe(false)
})

test('a plain user binary at the bin path is not owned', () => {
  const binPath = path.join(binDir, 'agentplan')

  fs.writeFileSync(binPath, '#!/bin/sh\necho mine\n', { mode: 0o755 })

  expect(isManagedBinEntry(binPath, installRoot)).toBe(false)
})

test('a missing bin path is not owned', () => {
  const binPath = path.join(binDir, 'agentplan')

  expect(isManagedBinEntry(binPath, installRoot)).toBe(false)
})

test('a foreign symlink pointing outside the install root is not owned', () => {
  const outside = path.join(path.dirname(installRoot), 'elsewhere')

  fs.mkdirSync(outside, { recursive: true })
  const target = path.join(outside, 'tool')

  fs.writeFileSync(target, '#!/usr/bin/env node\n')
  const binPath = path.join(binDir, 'agentplan')

  fs.symlinkSync(target, binPath)

  expect(isManagedBinEntry(binPath, installRoot)).toBe(false)
})
