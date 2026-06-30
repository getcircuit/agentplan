import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { findManagedInstall, resolveInstallLocation } from './locate-install.ts'

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { force: true, recursive: true })
  }
})

/**
 * Lay down an install root with `install.json` and a `pkg/dist/cli.mjs` entry,
 * returning the root and the running-module path inside it.
 */
function makeInstall(metadata: Record<string, unknown>): {
  installRoot: string
  modulePath: string
} {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-locate-'))

  tempRoots.push(base)
  const installRoot = path.join(base, 'install')
  const modulePath = path.join(installRoot, 'pkg', 'dist', 'cli.mjs')

  fs.mkdirSync(path.dirname(modulePath), { recursive: true })
  fs.writeFileSync(modulePath, '#!/usr/bin/env node\n')
  fs.writeFileSync(
    path.join(installRoot, 'install.json'),
    `${JSON.stringify(metadata, null, 2)}\n`,
  )

  return { installRoot, modulePath }
}

test('finds the managed install that owns the running module', () => {
  const { installRoot, modulePath } = makeInstall({
    version: '1.0.0',
    binDir: '/some/bin',
    binPath: '/some/bin/agentplan',
    binMechanism: 'launcher',
  })

  const record = findManagedInstall(modulePath)

  expect(record).not.toBeNull()
  expect(record?.installRoot).toBe(installRoot)
  expect(record?.binDir).toBe('/some/bin')
  expect(record?.binMechanism).toBe('launcher')
})

test('resolveInstallLocation returns the recorded location for a managed origin', () => {
  const { installRoot, modulePath } = makeInstall({
    version: '1.0.0',
    binDir: '/recorded/bin',
    binMechanism: 'symlink',
  })

  const location = resolveInstallLocation({
    defaultInstallRoot: '/default/root',
    runningModulePath: modulePath,
  })

  expect(location.fromManaged).toBe(true)
  expect(location.installRoot).toBe(installRoot)
  expect(location.binDir).toBe('/recorded/bin')
  expect(location.binMechanism).toBe('symlink')
})

test('resolveInstallLocation falls back to the default root for a non-managed origin', () => {
  // A running module that is not under any install root's pkg/ dir.
  const stray = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-stray-'))

  tempRoots.push(stray)
  const modulePath = path.join(stray, 'dist', 'cli.mjs')

  fs.mkdirSync(path.dirname(modulePath), { recursive: true })
  fs.writeFileSync(modulePath, '')

  const location = resolveInstallLocation({
    defaultInstallRoot: '/default/root',
    runningModulePath: modulePath,
  })

  expect(location.fromManaged).toBe(false)
  expect(location.installRoot).toBe('/default/root')
  expect(location.binDir).toBeUndefined()
})

test('ignores an install.json that does not own the running module', () => {
  // install.json exists at a root, but the module lives OUTSIDE that root's pkg.
  const { installRoot } = makeInstall({ version: '1.0.0' })
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-else-'))

  tempRoots.push(elsewhere)
  const modulePath = path.join(elsewhere, 'pkg', 'dist', 'cli.mjs')

  fs.mkdirSync(path.dirname(modulePath), { recursive: true })
  fs.writeFileSync(modulePath, '')

  expect(findManagedInstall(modulePath)).toBeNull()
  // The unrelated install root is untouched by the lookup.
  expect(fs.existsSync(path.join(installRoot, 'install.json'))).toBe(true)
})

test('tolerates a malformed install.json (returns non-managed)', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-bad-'))

  tempRoots.push(base)
  const installRoot = path.join(base, 'install')
  const modulePath = path.join(installRoot, 'pkg', 'dist', 'cli.mjs')

  fs.mkdirSync(path.dirname(modulePath), { recursive: true })
  fs.writeFileSync(modulePath, '')
  fs.writeFileSync(path.join(installRoot, 'install.json'), '{ not json')

  expect(findManagedInstall(modulePath)).toBeNull()
})
