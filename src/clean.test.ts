// Behavior tests for `clean`: the lock-driven uninstall. Each case generates a
// real workspace, then cleans it and asserts on observable disk state. The
// throughline is that removal re-proves ownership, so a user-edited (drifted)
// artifact survives and keeps the lock alive, while an untouched workspace is
// removed down to (and including) its lock and schema.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'

import { generateWorkspace } from './generate-workspace.ts'
import { cleanWorkspace } from './clean.ts'
import { readLockOwnedArtifacts } from './lock.ts'
import { formatCleanReportText } from './cli/format/clean-report.ts'
import { hashCanonicalValue } from './artifacts/canonical-value.ts'
import { createJsoncOwnedEntryStrategy } from './artifacts/jsonc-strategy.ts'
import { hashText, isRecord } from './validation.ts'

const tempDirs: string[] = []

type MutableLock = Record<string, unknown> & { artifacts: unknown[] }

type FileIdentity = {
  dev: bigint
  ino: bigint
  ctimeNs: bigint
}

function readJsonValue(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    expect(error).toBeUndefined()
    return undefined
  }
}

function readMutableLock(filePath: string): MutableLock {
  const parsed = readJsonValue(filePath)

  expect(isRecord(parsed) && Array.isArray(parsed.artifacts)).toBe(true)
  if (!isRecord(parsed) || !Array.isArray(parsed.artifacts)) {
    return { artifacts: [] }
  }

  return { ...parsed, artifacts: parsed.artifacts }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * Generates a real workspace with a variety of owned artifact kinds: instruction
 * copies and MCP files (file artifacts), skill bridges and the skill runtime
 * (symlink artifacts), and a custom-agent file. Returns the config path and root
 * so a test can drift one artifact then clean.
 */
function generatedWorkspace(): { configPath: string; root: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-clean-'))

  tempDirs.push(root)
  // A fake home so detection never reads the developer's real machine.
  fs.mkdirSync(path.join(root, '.fake-home'), { recursive: true })

  fs.writeFileSync(path.join(root, 'AGENTS.base.md'), '# Base\nHello.\n')

  const skillDir = path.join(root, 'skills/demo-skill')

  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: demo-skill\ndescription: demo skill.\n---\nBody.\n',
  )

  fs.mkdirSync(path.join(root, '.agents/agents'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.agents/agents/scout.md'),
    '---\nname: scout\ndescription: recon\n---\nBody.\n',
  )

  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: {
        instructions: ['AGENTS.base.md'],
        customAgents: ['.agents/agents'],
        skills: { global: ['skills'] },
      },
      // Every MCP surface owns its entries inside a user-owned file:
      // claude-code and cursor are enabled here only to exercise
      // the owned-entry MCP splice/preserve path alongside the whole-file
      // instruction/skill/custom-agent artifacts this suite is really about.
      // Codex is explicitly disabled so the fixture's non-MCP whole-file
      // assertions ("everything removed, lock deleted") stay deterministic
      // regardless of the developer's real `~/.codex` detection.
      harnesses: {
        'claude-code': 'enabled',
        cursor: 'enabled',
        codex: 'disabled',
      },
      skills: { '*': 'enabled' },
      mcp: { 'demo-server': { command: 'node', args: ['x.js'] } },
    }),
  )

  const result = generateWorkspace({ configPath })

  if (!result.ok) {
    throw new Error('fixture generate failed')
  }

  return { configPath, root }
}

/**
 * Every whole-file owned artifact path from the lock, absolute. Owned-entry
 * records are excluded: every MCP surface (opencode.json, .gemini/settings.json,
 * .mcp.json, .cursor/mcp.json, .junie/mcp/mcp.json, .vscode/mcp.json) owns only
 * its server entries inside a user-owned file, never the whole file,
 * so none of them are part of the "every owned artifact is gone" removal set.
 * What remains whole-file-owned here is the instruction copies, skill symlinks,
 * and custom-agent files the fixture also generates.
 */
function ownedAbsolutePaths(configPath: string, root: string): string[] {
  return readLockOwnedArtifacts(configPath)
    .filter((artifact) => artifact.kind !== 'owned-entries')
    .map((artifact) => path.join(root, artifact.path))
}

/** lstat-based existence so a removed symlink reads as gone (existsSync follows it). */
function pathPresent(absolutePath: string): boolean {
  try {
    fs.lstatSync(absolutePath)

    return true
  } catch {
    return false
  }
}

test('clean removes every owned artifact, AGENTS.md, lock, and schema', () => {
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)

  expect(ownedBefore.length).toBeGreaterThan(0)
  const configBytesBefore = fs.readFileSync(configPath, 'utf8')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // Every owned artifact is gone from disk.
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(false)
  }

  // AGENTS.md matched the generated content, so it was removed.
  expect(result.agentsMd.state).toBe('removed')
  expect(fs.existsSync(path.join(root, 'AGENTS.md'))).toBe(false)
  // Nothing preserved, so the manifest itself is deleted.
  expect(result.meta.state).toBe('deleted')
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(false)
  // The user's source config is never touched.
  expect(fs.readFileSync(configPath, 'utf8')).toBe(configBytesBefore)
})

test('clean preserves a drifted artifact and retains the lock', () => {
  const { configPath, root } = generatedWorkspace()
  // Drift one owned FILE artifact: CLAUDE.md is an instruction copy the lock
  // owns by content hash, so editing it breaks the proof.
  const driftedPath = path.join(root, 'CLAUDE.md')

  expect(fs.existsSync(driftedPath)).toBe(true)
  fs.appendFileSync(driftedPath, '\nUser edit that breaks the hash.\n')
  const driftedBytes = fs.readFileSync(driftedPath, 'utf8')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // The drifted artifact is preserved, with its user edit intact.
  const claudeReport = result.artifacts.find(
    (report) => report.path === 'CLAUDE.md',
  )

  expect(claudeReport?.state).toBe('preserved')
  expect(fs.readFileSync(driftedPath, 'utf8')).toBe(driftedBytes)

  // A different owned artifact (untouched) was still removed: the custom-agent
  // file is a genuine whole-file artifact, unlike the MCP surfaces below.
  expect(fs.existsSync(path.join(root, '.claude', 'agents', 'scout.md'))).toBe(
    false,
  )

  // Every MCP surface owns only its entries: both claude-code's
  // `.mcp.json` and cursor's `.cursor/mcp.json` survive clean, with the managed
  // `demo-server` entry spliced out rather than the file deleted.
  expect(fs.existsSync(path.join(root, '.mcp.json'))).toBe(true)
  expect(readJsonValue(path.join(root, '.mcp.json'))).toEqual({})
  expect(fs.existsSync(path.join(root, '.cursor', 'mcp.json'))).toBe(true)
  expect(readJsonValue(path.join(root, '.cursor', 'mcp.json'))).toEqual({})

  // The lock is retained so a future run still owns the survivor; schema too.
  expect(result.meta.state).toBe('retained')
  if (result.meta.state === 'retained') {
    expect(result.meta.preservedCount).toBeGreaterThanOrEqual(1)
  }

  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(true)

  // The lock was REWRITTEN, not retained byte-for-byte: the removed records' claims
  // are dropped and only the drifted survivor's claim remains. This is the revoke-first
  // invariant at rest: the persisted lock never claims a record whose content was
  // stripped this run.
  const claims = readLockOwnedArtifacts(configPath)
  // The drifted instruction copy's claim survives.
  expect(claims.some((artifact) => artifact.path === 'CLAUDE.md')).toBe(true)
  // The removed custom-agent file's claim is dropped.
  expect(
    claims.some((artifact) => artifact.path === '.claude/agents/scout.md'),
  ).toBe(false)
  // The MCP owned-entry records (their `demo-server` entry spliced out) are dropped
  // entirely: no stale hash can later delete a user's re-added identical server.
  expect(claims.some((artifact) => artifact.kind === 'owned-entries')).toBe(
    false,
  )
})

test('clean preserves a hand-edited AGENTS.md and retains the lock', () => {
  const { configPath, root } = generatedWorkspace()
  const agentsPath = path.join(root, 'AGENTS.md')

  expect(fs.existsSync(agentsPath)).toBe(true)
  fs.appendFileSync(agentsPath, '\nHand-edited tail.\n')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // AGENTS.md no longer matches the deterministic re-assembly, so it is kept.
  expect(result.agentsMd.state).toBe('preserved')
  if (result.agentsMd.state === 'preserved') {
    expect(result.agentsMd.reason).toBe('drifted')
  }

  expect(fs.existsSync(agentsPath)).toBe(true)

  // The lock is retained because AGENTS.md was preserved.
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
})

test('clean keeps an AGENTS.md the lock does not record, even when it matches generate output', () => {
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
  lock.artifacts = lock.artifacts.filter(
    (artifact: { path: string }) => artifact.path !== 'AGENTS.md',
  )
  fs.writeFileSync(lockPath, JSON.stringify(lock))

  const result = cleanWorkspace({ configPath })

  expect(result).toMatchObject({
    status: 'cleaned',
    agentsMd: { state: 'preserved', reason: 'unverifiable' },
  })
  expect(fs.existsSync(path.join(root, 'AGENTS.md'))).toBe(true)
})

test('clean --dry-run writes nothing but reports the would-remove plan', () => {
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)

  const result = cleanWorkspace({ configPath, dryRun: true })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.dryRun).toBe(true)

  // Nothing was written: every owned artifact, AGENTS.md, lock, and schema are
  // all still present.
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(true)
  }

  expect(fs.existsSync(path.join(root, 'AGENTS.md'))).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(true)

  // But the plan reports the would-be removals: every owned artifact is marked
  // 'removed', AGENTS.md would be removed (it matches), and the manifest would
  // be deleted because nothing is preserved.
  const removable = result.artifacts.filter(
    (report) => report.state === 'removed',
  )

  expect(removable.length + 1).toBe(ownedBefore.length)
  expect(result.agentsMd.state).toBe('removed')
  expect(result.meta.state).toBe('deleted')
})

test('clean --dry-run reports a drifted artifact as preserved without touching it', () => {
  // The dry-run path must run the SAME ownership proof as a real clean. Drift an
  // artifact and confirm the plan says preserved + lock retained, while nothing
  // on disk changes.
  const { configPath, root } = generatedWorkspace()
  const driftedPath = path.join(root, 'CLAUDE.md')

  fs.appendFileSync(driftedPath, '\nUser edit.\n')

  const result = cleanWorkspace({ configPath, dryRun: true })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  const claudeReport = result.artifacts.find(
    (report) => report.path === 'CLAUDE.md',
  )

  expect(claudeReport?.state).toBe('preserved')
  expect(result.meta.state).toBe('retained')
  // Still on disk, lock still present: a dry run changed nothing.
  expect(fs.existsSync(driftedPath)).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
})

test('clean reports nothing-to-clean when no lock exists', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-clean-empty-'))

  tempDirs.push(root)
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({ sources: { instructions: [] } }),
  )

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('nothing-to-clean')
})

test('clean fails closed on a corrupt lock: removes nothing, never orphans', () => {
  // The critical safety case. A lock that exists but cannot be parsed as a
  // manifest must yield zero removals and zero deletions, so the real generated
  // files are never orphaned. Without Fix 1 the corrupt lock reads as an empty
  // manifest, preservedCount is 0, and clean deletes the lock + schema while
  // every artifact stays on disk: orphaned forever.
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)

  expect(ownedBefore.length).toBeGreaterThan(0)

  // Corrupt the lock with invalid JSON.
  const lockPath = path.join(root, 'agentplan.lock.json')

  fs.writeFileSync(lockPath, '{ this is not valid json ]')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('lock-unreadable')
  // The lock and schema are retained so the manifest can still own the files.
  expect(fs.existsSync(lockPath)).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(true)
  // Every generated artifact is still on disk: nothing was orphaned.
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(true)
  }

  // AGENTS.md is untouched too.
  expect(fs.existsSync(path.join(root, 'AGENTS.md'))).toBe(true)
})

test('clean fails closed when the lock has no artifacts array', () => {
  // A lock that parses to an object but lacks an `artifacts` array is just as
  // unreadable as a manifest: clean must remove and delete nothing.
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)
  const lockPath = path.join(root, 'agentplan.lock.json')

  fs.writeFileSync(lockPath, JSON.stringify({ version: 1, skills: [] }))

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('lock-unreadable')
  expect(fs.existsSync(lockPath)).toBe(true)
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(true)
  }
})

test('clean on a 1.x lock removes nothing and names the version', () => {
  // A 1.x lock proves nothing about this version's files, even when its
  // records match the disk: clean must remove and delete nothing.
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lockBytes = `${JSON.stringify({ ...readMutableLock(lockPath), schemaVersion: 1 }, null, 2)}\n`

  expect(ownedBefore.length).toBeGreaterThan(0)
  fs.writeFileSync(lockPath, lockBytes)

  const result = cleanWorkspace({ configPath })

  expect(result).toEqual({
    status: 'lock-older-version',
    lockVersion:
      'schemaVersion 1 from an older agentplan (this version writes 2)',
  })
  expect(formatCleanReportText(result, configPath)).toContain(
    'Nothing was removed. Run agentplan generate first',
  )
  expect(fs.readFileSync(lockPath, 'utf8')).toBe(lockBytes)
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(true)
  }
})

test('clean on a lock a newer agentplan wrote removes nothing and asks for an upgrade', () => {
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lockBytes = `${JSON.stringify({ ...readMutableLock(lockPath), schemaVersion: 3 }, null, 2)}\n`

  fs.writeFileSync(lockPath, lockBytes)

  const result = cleanWorkspace({ configPath })

  expect(result).toEqual({
    status: 'lock-newer-version',
    lockVersion:
      'schemaVersion 3 from a newer agentplan (this version writes 2)',
  })
  expect(formatCleanReportText(result, configPath)).toContain(
    "Nothing was removed. Upgrade agentplan with 'agentplan update'",
  )
  expect(fs.readFileSync(lockPath, 'utf8')).toBe(lockBytes)
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(true)
  }
})

test.each([
  ['lock-older-version', 1],
  ['lock-newer-version', 3],
  ['lock-unreadable', null],
] as const)(
  '%s prints the config line after the refusal message',
  (status, schemaVersion) => {
    const { configPath, root } = generatedWorkspace()
    const lockPath = path.join(root, 'agentplan.lock.json')
    const lockBytes =
      schemaVersion === null
        ? '{'
        : JSON.stringify({ ...readMutableLock(lockPath), schemaVersion })

    fs.writeFileSync(lockPath, lockBytes)
    const result = cleanWorkspace({ configPath })

    expect(result.status).toBe(status)
    expect(formatCleanReportText(result, configPath).split('\n')).toEqual([
      expect.stringContaining('Nothing was removed.'),
      `Config: ${configPath}`,
    ])
  },
)

test('clean retains the lock when some lock entries cannot be accounted for', () => {
  // Partial degradation: a lock whose `artifacts` is an array but where some
  // entries are malformed (proof-less) so parseOwnedArtifacts drops them. Those
  // dropped entries may still be on disk, so clean must retain the lock rather
  // than delete it and risk orphaning them.
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lock = readMutableLock(lockPath)

  // Append a proof-less file entry: a real-looking path with no contentHash, so
  // parseOwnedArtifacts drops it as carrying no authority.
  lock.artifacts.push({ id: 'mcp:ghost', path: 'ghost.json', kind: 'file' })
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  // The lock is retained because one entry could not be accounted for.
  expect(result.meta.state).toBe('retained')
  if (result.meta.state === 'retained') {
    expect(result.meta.unaccountedCount).toBeGreaterThanOrEqual(1)
  }

  expect(fs.existsSync(lockPath)).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(true)
})

test('clean preserves a managed file replaced by a symlink, even at matching bytes', () => {
  // A user who swaps a managed file for a symlink (even one whose target bytes
  // hash to the recorded proof) keeps their symlink: the removal proof must not
  // follow the link and unlink it. CLAUDE.md is an instruction copy owned by
  // content hash.
  const { configPath, root } = generatedWorkspace()
  const claudePath = path.join(root, 'CLAUDE.md')

  expect(fs.existsSync(claudePath)).toBe(true)
  const managedBytes = fs.readFileSync(claudePath, 'utf8')

  // Replace the file with a symlink whose target holds the identical bytes, so
  // a proof that followed the link would (wrongly) match the recorded hash.
  const sidecar = path.join(root, 'claude-target.md')

  fs.writeFileSync(sidecar, managedBytes)
  fs.rmSync(claudePath)
  fs.symlinkSync('claude-target.md', claudePath)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // The CLAUDE.md row is preserved, not removed.
  const claudeReport = result.artifacts.find(
    (report) => report.path === 'CLAUDE.md',
  )

  expect(claudeReport?.state).toBe('preserved')
  // The symlink is still a symlink on disk: not unlinked, not clobbered.
  expect(fs.lstatSync(claudePath).isSymbolicLink()).toBe(true)
  expect(fs.readlinkSync(claudePath)).toBe('claude-target.md')
  // The lock is retained because a path was preserved.
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
})

test('clean never whole-file-removes a settings surface path, for file OR harness-file records', () => {
  // The never-whole-file-delete guard is the
  // SHARED union of MCP surface paths AND settings surface paths, and it covers
  // BOTH whole-file kinds. A stale/malformed lock record — kind `file` OR
  // `harness-file` — whose hash matches a settings-only target must NOT unlink the
  // user's `.claude/settings.json` / `.vscode/settings.json`. The removal proof
  // would otherwise PASS (the on-disk bytes match the recorded hash), so it is
  // the PATH guard, not the proof, that saves the file.
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lock = readMutableLock(lockPath)

  const claudeSettings = {
    rel: '.claude/settings.json',
    body: '{\n  "outputStyle": "dark"\n}\n',
  }
  const vscodeSettings = {
    rel: '.vscode/settings.json',
    body: '{\n  "editor.tabSize": 2\n}\n',
  }

  for (const { rel, body } of [claudeSettings, vscodeSettings]) {
    const absolute = path.join(root, rel)

    fs.mkdirSync(path.dirname(absolute), { recursive: true })
    fs.writeFileSync(absolute, body)
  }

  // A stale whole-file `file` record over .claude/settings.json and a stale
  // `harness-file` record over .vscode/settings.json, each with a hash that
  // matches the on-disk bytes so the proof alone would green-light the unlink.
  lock.artifacts.push({
    id: 'mcp:claude-old',
    path: claudeSettings.rel,
    kind: 'file',
    contentHash: hashText(claudeSettings.body),
  })
  lock.artifacts.push({
    id: 'harness-file:vscode-old',
    path: vscodeSettings.rel,
    kind: 'harness-file',
    contentHash: hashText(vscodeSettings.body),
    executable: false,
  })
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // Both user settings files survive byte-for-byte.
  for (const { rel, body } of [claudeSettings, vscodeSettings]) {
    const absolute = path.join(root, rel)

    expect(fs.existsSync(absolute)).toBe(true)
    expect(fs.readFileSync(absolute, 'utf8')).toBe(body)
  }

  // Neither path was ever actioned as a removal (set aside by path, so it never
  // even produced a removal report row).
  const removedPaths = result.artifacts
    .filter((report) => report.state === 'removed')
    .map((report) => report.path)

  expect(removedPaths).not.toContain(claudeSettings.rel)
  expect(removedPaths).not.toContain(vscodeSettings.rel)

  // The preserved whole-file records keep the lock alive.
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(lockPath)).toBe(true)
})

test('clean guards a settings surface path even when the lock record spells it with a path alias', () => {
  // The guard decides
  // membership on CANONICAL identity, so an aliased lock record — a leading `./`
  // or an embedded `.` segment — must still be caught. The ledger parser
  // preserves whatever spelling a record carries (it only checks containment),
  // so a forged/migrated whole-file record spelled `./.claude/settings.json`
  // would slip past a raw `.has()` and unlink the user's file. The on-disk file
  // is written at its canonical path; only the record aliases it.
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lock = readMutableLock(lockPath)

  const claudeSettings = {
    rel: '.claude/settings.json',
    body: '{\n  "outputStyle": "dark"\n}\n',
  }
  const vscodeSettings = {
    rel: '.vscode/settings.json',
    body: '{\n  "editor.tabSize": 2\n}\n',
  }

  for (const { rel, body } of [claudeSettings, vscodeSettings]) {
    const absolute = path.join(root, rel)

    fs.mkdirSync(path.dirname(absolute), { recursive: true })
    fs.writeFileSync(absolute, body)
  }

  // Aliased spellings that canonicalize back to the protected paths: a leading
  // `./` on the `file` record and an embedded `.` segment on the `harness-file`
  // record. Each hash matches the on-disk bytes, so only the path guard saves it.
  lock.artifacts.push({
    id: 'mcp:claude-old',
    path: './.claude/settings.json',
    kind: 'file',
    contentHash: hashText(claudeSettings.body),
  })
  lock.artifacts.push({
    id: 'harness-file:vscode-old',
    path: '.vscode/./settings.json',
    kind: 'harness-file',
    contentHash: hashText(vscodeSettings.body),
    executable: false,
  })
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // Both user settings files survive byte-for-byte despite the aliased records.
  for (const { rel, body } of [claudeSettings, vscodeSettings]) {
    const absolute = path.join(root, rel)

    expect(fs.existsSync(absolute)).toBe(true)
    expect(fs.readFileSync(absolute, 'utf8')).toBe(body)
  }

  const removedPaths = result.artifacts
    .filter((report) => report.state === 'removed')
    .map((report) => report.path)

  expect(removedPaths).not.toContain(claudeSettings.rel)
  expect(removedPaths).not.toContain(vscodeSettings.rel)
  expect(removedPaths).not.toContain('./.claude/settings.json')
  expect(removedPaths).not.toContain('.vscode/./settings.json')
})

test('clean never whole-path-removes a settings surface path for a forged symlink record', () => {
  // Data-safety (the never-whole-file-delete guard extended to the `symlink`
  // kind): the guard must cover EVERY whole-path-removal kind, not just file /
  // harness-file. A forged `symlink` lock record at a protected owned-entry path
  // (`.claude/settings.json`), even one whose recorded link target matches the
  // on-disk symlink so the link-target proof would PASS, must NOT be unlinked. An
  // aliased spelling (`.vscode/./settings.json`) must be caught too, since the
  // guard decides membership on canonical identity.
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lock = readMutableLock(lockPath)

  // The user swapped each settings file for a symlink (a legitimate user choice).
  // Each points at a real sidecar so lstat sees a valid link.
  const claudeSettings = {
    rel: '.claude/settings.json',
    lockSpelling: '.claude/settings.json',
    target: 'claude-settings-target.json',
  }
  const vscodeSettings = {
    rel: '.vscode/settings.json',
    lockSpelling: '.vscode/./settings.json',
    target: 'vscode-settings-target.json',
  }

  for (const { rel, target } of [claudeSettings, vscodeSettings]) {
    const absolute = path.join(root, rel)

    fs.mkdirSync(path.dirname(absolute), { recursive: true })
    fs.writeFileSync(path.join(root, target), '{ "mine": true }\n')
    fs.symlinkSync(target, absolute)
  }

  // Forge a `symlink` record at each protected path, recording the SAME link
  // target the on-disk symlink holds so the link-target proof would green-light
  // the unlink. Only the by-PATH guard saves the user's symlink. The vscode
  // record uses an aliased spelling to prove canonical membership.
  lock.artifacts.push({
    id: 'skill:claude-old',
    path: claudeSettings.lockSpelling,
    kind: 'symlink',
    linkTarget: claudeSettings.target,
  })
  lock.artifacts.push({
    id: 'skill:vscode-old',
    path: vscodeSettings.lockSpelling,
    kind: 'symlink',
    linkTarget: vscodeSettings.target,
  })
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // Both user symlinks survive: still symlinks on disk, still pointing at their
  // own targets, never unlinked.
  for (const { rel, target } of [claudeSettings, vscodeSettings]) {
    const absolute = path.join(root, rel)

    expect(fs.lstatSync(absolute).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(absolute)).toBe(target)
  }

  // Neither path was ever actioned as a removal (set aside by path, so it never
  // produced a removal report row).
  const removedPaths = result.artifacts
    .filter((report) => report.state === 'removed')
    .map((report) => report.path)

  expect(removedPaths).not.toContain(claudeSettings.lockSpelling)
  expect(removedPaths).not.toContain(vscodeSettings.lockSpelling)

  // The preserved symlink records keep the lock alive.
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(lockPath)).toBe(true)
})

test('clean honors the shared-parent prune model: skills prune, shared dirs do not', () => {
  // Two file artifacts: a custom-agent file under the shared .github/agents dir
  // (prune:false, because agentplan did not create .github) and a skill
  // SKILL.md under the agentplan-owned .agents/skills subtree (prune:true
  // within .agents/skills). After clean, both files are gone, the skill's
  // now-empty package dir is pruned, but the shared .github dir is left
  // standing.
  //
  // This used to fixture a whole-file `mcp:copilot` record at `.vscode/mcp.json`
  // to exercise the same "shared, non-agentplan dir" prune:false behavior, but
  // every MCP surface (including copilot) is owned-entries now:
  // `.vscode/mcp.json` is a path clean will NEVER whole-file-remove regardless
  // of what a lock record's id says (see isOwnedEntrySurfaceFilePath in
  // clean.ts), so it can no longer stand in as a plain whole-file, shared-dir
  // fixture. `custom-agent:` is still a genuine whole-file id under a shared
  // (non-agentplan-owned) directory, so it exercises the identical prune:false
  // path without depending on stale MCP ownership.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-clean-prune-'))

  tempDirs.push(root)

  const agentContent = '---\nname: scout\ndescription: recon\n---\nBody.\n'
  const skillContent = '---\nname: pkg\ndescription: x\n---\nBody.\n'

  fs.mkdirSync(path.join(root, '.github/agents'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.github/agents/scout.agent.md'),
    agentContent,
  )
  fs.mkdirSync(path.join(root, '.agents/skills/pkg'), { recursive: true })
  fs.writeFileSync(path.join(root, '.agents/skills/pkg/SKILL.md'), skillContent)

  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({ sources: { instructions: [] } }),
  )

  // A hand-built lock owning exactly those two file artifacts.
  const lock = {
    schemaVersion: 2,
    instructions: { sources: [] },
    artifacts: [
      {
        id: 'custom-agent:copilot:scout',
        path: '.github/agents/scout.agent.md',
        kind: 'file',
        contentHash: hashText(agentContent),
      },
      {
        id: 'skill:pkg',
        path: '.agents/skills/pkg/SKILL.md',
        kind: 'file',
        contentHash: hashText(skillContent),
      },
    ],
  }

  fs.writeFileSync(
    path.join(root, 'agentplan.lock.json'),
    `${JSON.stringify(lock, null, 2)}\n`,
  )
  fs.writeFileSync(path.join(root, 'agentplan.schema.json'), '{}\n')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // Both managed files were removed.
  expect(fs.existsSync(path.join(root, '.github/agents/scout.agent.md'))).toBe(
    false,
  )
  expect(fs.existsSync(path.join(root, '.agents/skills/pkg/SKILL.md'))).toBe(
    false,
  )
  // The skill's package dir is pruned (it became empty and lives in the owned
  // subtree); .agents/skills itself is the prune floor and stays.
  expect(fs.existsSync(path.join(root, '.agents/skills/pkg'))).toBe(false)
  expect(fs.existsSync(path.join(root, '.agents/skills'))).toBe(true)
  // The shared .github/agents dir is NOT pruned even though it is now empty.
  expect(fs.existsSync(path.join(root, '.github/agents'))).toBe(true)
  // Nothing preserved, all accounted: the manifest is deleted.
  expect(result.meta.state).toBe('deleted')
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
})

test('clean leaves an existing .gitignore byte-for-byte untouched', () => {
  const { configPath, root } = generatedWorkspace()
  const gitignorePath = path.join(root, '.gitignore')
  const legacyBlock =
    '# BEGIN agentplan (managed - do not edit)\n/AGENTS.md\n# END agentplan\n'
  fs.writeFileSync(gitignorePath, legacyBlock)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  expect(fs.readFileSync(gitignorePath, 'utf8')).toBe(legacyBlock)
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
})

test('clean removes an MCP server, keeps a drifted sibling, and a later user-recreated identical server SURVIVES', () => {
  // The round-12 data-safety sequence, the headline this rework fixes. agentplan owns
  // `demo-server` in `.mcp.json` (an owned-entry splice) alongside a whole-file
  // instruction copy. The user drifts the instruction copy, so the lock must survive
  // the clean. Under the old model the lock was retained BYTE-FOR-BYTE, so
  // `demo-server`'s ownership hash stayed in it; when the user later re-added an
  // identical `demo-server`, a second clean proved it against that stale hash and
  // DELETED the user's server. The three-phase model REWRITES the lock dropping the
  // spliced-out server's claim, so the re-added server is never agentplan's to delete.
  const { configPath, root } = generatedWorkspace()
  const mcpPath = path.join(root, '.mcp.json')

  // The generated `.mcp.json` holds the managed `demo-server` entry.
  const generatedMcp = fs.readFileSync(mcpPath, 'utf8')

  expect(generatedMcp).toContain('demo-server')

  // Drift a whole-file sibling so the lock is retained (rewritten), not deleted.
  fs.appendFileSync(path.join(root, 'CLAUDE.md'), '\nUser edit.\n')

  // First clean: splices `demo-server` out and DROPS its owned-entry claim.
  const first = cleanWorkspace({ configPath })

  expect(first.status).toBe('cleaned')
  if (first.status !== 'cleaned') return
  expect(first.meta.state).toBe('retained')
  expect(readJsonValue(mcpPath)).toEqual({})
  // The rewritten lock no longer claims any owned-entry record.
  expect(
    readLockOwnedArtifacts(configPath).some(
      (artifact) => artifact.kind === 'owned-entries',
    ),
  ).toBe(false)

  // The user manually re-creates the identical `demo-server`.
  fs.writeFileSync(mcpPath, generatedMcp)

  // Second clean: with no claim over `demo-server`, the user's re-added server SURVIVES.
  const second = cleanWorkspace({ configPath })

  expect(second.status).toBe('cleaned')
  expect(fs.readFileSync(mcpPath, 'utf8')).toBe(generatedMcp)
  expect(fs.readFileSync(mcpPath, 'utf8')).toContain('demo-server')
})

test('clean removes a custom-agent file, keeps a drifted sibling, and a later user-recreated identical file SURVIVES', () => {
  // The same recreate-survives cycle for a whole-file record (a custom-agent file).
  // The old byte-for-byte retention kept the removed file's content hash live, so a
  // user who re-created an identical file had it deleted by the next clean. The rewrite
  // drops the removed file's claim, so the re-created file is never agentplan's.
  const { configPath, root } = generatedWorkspace()
  const scoutPath = path.join(root, '.claude', 'agents', 'scout.md')
  const scoutContent = fs.readFileSync(scoutPath, 'utf8')

  // Drift a sibling so the lock is retained (rewritten), not deleted.
  fs.appendFileSync(path.join(root, 'CLAUDE.md'), '\nUser edit.\n')

  const first = cleanWorkspace({ configPath })

  expect(first.status).toBe('cleaned')
  if (first.status !== 'cleaned') return
  expect(first.meta.state).toBe('retained')
  expect(fs.existsSync(scoutPath)).toBe(false)
  // The removed file's whole-file claim is dropped from the rewritten lock.
  expect(
    readLockOwnedArtifacts(configPath).some(
      (artifact) => artifact.path === '.claude/agents/scout.md',
    ),
  ).toBe(false)

  // The user re-creates the identical custom-agent file.
  fs.mkdirSync(path.dirname(scoutPath), { recursive: true })
  fs.writeFileSync(scoutPath, scoutContent)

  // Second clean: no claim over it, so the user's re-created file SURVIVES.
  const second = cleanWorkspace({ configPath })

  expect(second.status).toBe('cleaned')
  expect(fs.existsSync(scoutPath)).toBe(true)
  expect(fs.readFileSync(scoutPath, 'utf8')).toBe(scoutContent)
})

test('clean with an UNKNOWN lock record strips nothing and retains the lock byte-for-byte', () => {
  // Fail-closed: a raw lock artifact clean cannot parse (a malformed or future-version
  // record) means the lock cannot be safely rewritten, so clean strips NOTHING and
  // leaves the lock file byte-for-byte. Every owned artifact, the MCP entry, and
  // AGENTS.md survive untouched.
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)
  const mcpPath = path.join(root, '.mcp.json')
  const mcpBefore = fs.readFileSync(mcpPath, 'utf8')
  const agentsPath = path.join(root, 'AGENTS.md')
  const agentsBefore = fs.readFileSync(agentsPath, 'utf8')
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lock = readMutableLock(lockPath)

  // A future-version record kind `parseOwnedArtifacts` drops as unaccounted.
  lock.artifacts.push({
    id: 'future:thing',
    path: 'future.json',
    kind: 'quantum-record',
  })
  const lockBytes = `${JSON.stringify(lock, null, 2)}\n`

  fs.writeFileSync(lockPath, lockBytes)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.meta.state).toBe('retained')
  if (result.meta.state === 'retained') {
    expect(result.meta.unaccountedCount).toBeGreaterThanOrEqual(1)
  }
  expect(
    result.ownedEntries.some((report) =>
      report.entries.some((entry) => entry.result === 'declined'),
    ),
  ).toBe(true)

  // Nothing was stripped anywhere.
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(true)
  }

  expect(fs.readFileSync(mcpPath, 'utf8')).toBe(mcpBefore)
  expect(fs.readFileSync(agentsPath, 'utf8')).toBe(agentsBefore)
  // The lock is byte-for-byte unchanged (never rewritten).
  expect(fs.readFileSync(lockPath, 'utf8')).toBe(lockBytes)
})

test('after a partial clean the rewritten lock never claims a record whose content was stripped', () => {
  // The revoke-first ORDERING invariant, checked structurally at rest: every path or
  // owned-entry record the clean reported stripped must be absent from the persisted
  // lock's claims, so a later clean can never turn a stale hash on a user's re-created
  // element.
  const { configPath, root } = generatedWorkspace()

  // Drift one whole-file artifact so the lock is retained (rewritten).
  fs.appendFileSync(path.join(root, 'CLAUDE.md'), '\nUser edit.\n')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.meta.state).toBe('retained')

  const claims = readLockOwnedArtifacts(configPath)
  const claimedPaths = new Set(claims.map((artifact) => artifact.path))

  // No stripped whole-file artifact remains claimed.
  for (const report of result.artifacts) {
    if (report.state === 'removed') {
      expect(claimedPaths.has(report.path)).toBe(false)
    }
  }

  // A fully-spliced owned-entry record is dropped entirely, not left claiming the
  // servers it just removed.
  for (const report of result.ownedEntries) {
    if (report.unresolvedStrategy) continue
    const everyEntryStripped = report.entries.every(
      (entry) => entry.result === 'applied' || entry.result === 'missing',
    )
    if (everyEntryStripped) {
      expect(
        claims.some(
          (artifact) =>
            artifact.kind === 'owned-entries' && artifact.path === report.path,
        ),
      ).toBe(false)
    }
  }
})

test('clean ends authority for a whole-file artifact already missing before clean', () => {
  const { configPath, root } = generatedWorkspace()
  const scoutPath = path.join(root, '.claude', 'agents', 'scout.md')
  const scoutContent = fs.readFileSync(scoutPath, 'utf8')

  fs.rmSync(scoutPath)
  fs.appendFileSync(path.join(root, 'CLAUDE.md'), '\nUser edit.\n')

  const first = cleanWorkspace({ configPath })

  expect(first.status).toBe('cleaned')
  expect(
    readLockOwnedArtifacts(configPath).some(
      (artifact) => artifact.path === '.claude/agents/scout.md',
    ),
  ).toBe(false)

  fs.mkdirSync(path.dirname(scoutPath), { recursive: true })
  fs.writeFileSync(scoutPath, scoutContent)

  cleanWorkspace({ configPath })

  expect(fs.readFileSync(scoutPath, 'utf8')).toBe(scoutContent)
})

test('clean ends authority for an owned entry already missing before clean', () => {
  const { configPath, root } = generatedWorkspace()
  const mcpPath = path.join(root, '.mcp.json')
  const generatedMcp = fs.readFileSync(mcpPath, 'utf8')

  fs.writeFileSync(mcpPath, '{}\n')
  fs.appendFileSync(path.join(root, 'CLAUDE.md'), '\nUser edit.\n')

  const first = cleanWorkspace({ configPath })

  expect(first.status).toBe('cleaned')
  expect(
    readLockOwnedArtifacts(configPath).some(
      (artifact) =>
        artifact.kind === 'owned-entries' && artifact.path === '.mcp.json',
    ),
  ).toBe(false)

  fs.writeFileSync(mcpPath, generatedMcp)
  cleanWorkspace({ configPath })

  expect(fs.readFileSync(mcpPath, 'utf8')).toBe(generatedMcp)
})

test('clean never executes a whole-file removal whose claim survived planning', () => {
  const { configPath, root } = generatedWorkspace()
  const scoutPath = path.join(root, '.claude', 'agents', 'scout.md')
  const generatedScout = fs.readFileSync(scoutPath, 'utf8')

  fs.writeFileSync(scoutPath, `${generatedScout}\nUser edit.\n`)

  const result = cleanWorkspace({
    configPath,
    beforeCommit: () => fs.writeFileSync(scoutPath, generatedScout),
  })

  expect(result.status).toBe('cleaned')
  expect(fs.readFileSync(scoutPath, 'utf8')).toBe(generatedScout)
  expect(
    readLockOwnedArtifacts(configPath).some(
      (artifact) => artifact.path === '.claude/agents/scout.md',
    ),
  ).toBe(true)
})

test('clean never executes an owned-entry removal against bytes changed after planning', () => {
  const { configPath, root } = generatedWorkspace()
  const mcpPath = path.join(root, '.mcp.json')
  const generatedMcp = fs.readFileSync(mcpPath, 'utf8')
  const driftedMcp = generatedMcp.replace('x.js', 'user.js')

  expect(driftedMcp).not.toBe(generatedMcp)
  fs.writeFileSync(mcpPath, driftedMcp)

  const result = cleanWorkspace({
    configPath,
    beforeCommit: () => fs.writeFileSync(mcpPath, generatedMcp),
  })

  expect(result.status).toBe('cleaned')
  expect(fs.readFileSync(mcpPath, 'utf8')).toBe(generatedMcp)
  expect(
    readLockOwnedArtifacts(configPath).some(
      (artifact) =>
        artifact.kind === 'owned-entries' && artifact.path === '.mcp.json',
    ),
  ).toBe(true)
})

test('clean re-proves AGENTS.md immediately before unlinking it', () => {
  const { configPath, root } = generatedWorkspace()
  const agentsPath = path.join(root, 'AGENTS.md')
  const generatedAgents = fs.readFileSync(agentsPath, 'utf8')
  const editedAgents = `${generatedAgents}\nUser edit before commit.\n`

  const result = cleanWorkspace({
    configPath,
    beforeCommit: () => fs.writeFileSync(agentsPath, editedAgents),
  })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.agentsMd.state).toBe('preserved')
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(true)
  expect(fs.readFileSync(agentsPath, 'utf8')).toBe(editedAgents)
})

test('clean checks raw unknown records before planning removals', () => {
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lock = readMutableLock(lockPath)
  const opencodeText =
    '{\n  "mcp": {\n    "linear": { "type": "remote", "url": "https://x" }\n  }\n}\n'

  fs.writeFileSync(path.join(root, 'opencode.json'), opencodeText)
  lock.artifacts.push({
    id: 'mcp:opencode',
    path: 'opencode.json',
    kind: 'file',
    contentHash: hashText(opencodeText),
  })
  lock.artifacts.push({
    id: 'mcp:opencode',
    path: 'future.json',
    kind: 'future-owned-entry',
  })
  const lockBytes = `${JSON.stringify(lock, null, 2)}\n`

  fs.writeFileSync(lockPath, lockBytes)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  expect(fs.readFileSync(lockPath, 'utf8')).toBe(lockBytes)
  expect(fs.readFileSync(path.join(root, 'opencode.json'), 'utf8')).toBe(
    opencodeText,
  )
})

test('clean skips an array strip when the target changes after planning', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-array-clean-'))
  const configPath = path.join(root, 'agentplan.jsonc')
  const settingsPath = path.join(root, '.claude', 'settings.json')
  const lockPath = path.join(root, 'agentplan.lock.json')
  const plannedBytes = '{\n  "plugins": ["owned", "user"]\n}\n'
  const changedBytes = '{\n  "plugins": ["owned", "user", "late"]\n}\n'
  const paths = {
    '["plugins"]': {
      kind: 'array' as const,
      hashes: [hashCanonicalValue('owned')],
    },
  }

  tempDirs.push(root)
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
  fs.writeFileSync(configPath, '{"sources":{"instructions":[]}}\n')
  fs.writeFileSync(settingsPath, plannedBytes)
  fs.writeFileSync(
    lockPath,
    `${JSON.stringify(
      {
        schemaVersion: 2,
        instructions: { sources: [] },
        artifacts: [
          {
            id: 'settings-array:test',
            path: '.claude/settings.json',
            kind: 'owned-array-entries',
            paths,
          },
        ],
      },
      null,
      2,
    )}\n`,
  )

  const result = cleanWorkspace({
    configPath,
    resolveArrayCleanOperation: (record) => ({
      ledgerId: record.id,
      surfaceId: 'test',
      rootRelativePath: record.path,
      strategy: createJsoncOwnedEntryStrategy({ containerPath: [] }),
      desired: [],
      previousArrays: record.paths,
    }),
    beforeCommit: () => fs.writeFileSync(settingsPath, changedBytes),
  })

  expect(result.status).toBe('cleaned')
  expect(fs.readFileSync(settingsPath, 'utf8')).toBe(changedBytes)
  expect(fs.existsSync(lockPath)).toBe(false)
})

test('clean fails closed on conflicting whole-path claims', () => {
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const scoutPath = path.join(root, '.claude', 'agents', 'scout.md')
  const scoutContent = fs.readFileSync(scoutPath, 'utf8')
  const lock = readMutableLock(lockPath)

  lock.artifacts.push({
    id: 'custom-agent:conflict',
    path: '.claude/agents/scout.md',
    kind: 'file',
    contentHash: hashText(`${scoutContent}\nconflict\n`),
  })
  const lockBytes = `${JSON.stringify(lock, null, 2)}\n`
  fs.writeFileSync(lockPath, lockBytes)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.meta.state).toBe('retained')
  if (result.meta.state === 'retained') {
    expect(result.meta.unaccountedCount).toBeGreaterThan(0)
  }
  expect(fs.readFileSync(lockPath, 'utf8')).toBe(lockBytes)
  expect(fs.readFileSync(scoutPath, 'utf8')).toBe(scoutContent)
})

test('clean fails closed on conflicting claims for one owned entry', () => {
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const mcpPath = path.join(root, '.mcp.json')
  const mcpContent = fs.readFileSync(mcpPath, 'utf8')
  const lock = readMutableLock(lockPath)
  const record = lock.artifacts.find(
    (artifact) =>
      isRecord(artifact) &&
      artifact.kind === 'owned-entries' &&
      artifact.path === '.mcp.json',
  )

  expect(isRecord(record) && isRecord(record.entries)).toBe(true)
  if (!isRecord(record) || !isRecord(record.entries)) return

  lock.artifacts.push({
    ...record,
    entries: { ...record.entries, 'demo-server': 'f'.repeat(64) },
  })
  const lockBytes = `${JSON.stringify(lock, null, 2)}\n`
  fs.writeFileSync(lockPath, lockBytes)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  expect(fs.readFileSync(lockPath, 'utf8')).toBe(lockBytes)
  expect(fs.readFileSync(mcpPath, 'utf8')).toBe(mcpContent)
})

test('clean ends unresolved claims when their containing files are missing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-unresolved-'))
  const configPath = path.join(root, 'agentplan.jsonc')
  const lockPath = path.join(root, 'agentplan.lock.json')
  const entryPath = path.join(root, 'future-entry.json')
  const arrayPath = path.join(root, 'future-array.json')
  const entryBytes = '{"mine":{"command":"user"}}\n'
  const arrayBytes = '{"plugins":["owned"]}\n'

  tempDirs.push(root)
  fs.writeFileSync(configPath, '{"sources":{"instructions":[]}}\n')
  fs.writeFileSync(
    lockPath,
    `${JSON.stringify(
      {
        schemaVersion: 2,
        instructions: { sources: [] },
        artifacts: [
          {
            id: 'future-entries:test',
            path: 'future-entry.json',
            kind: 'owned-entries',
            entries: {
              mine: hashCanonicalValue({ command: 'user' }),
            },
          },
          {
            id: 'future-array:test',
            path: 'future-array.json',
            kind: 'owned-array-entries',
            paths: {
              '["plugins"]': {
                kind: 'array',
                hashes: [hashCanonicalValue('owned')],
              },
            },
          },
        ],
      },
      null,
      2,
    )}\n`,
  )

  const first = cleanWorkspace({ configPath })

  expect(first.status).toBe('cleaned')
  if (first.status !== 'cleaned') return
  expect(first.meta.state).toBe('deleted')
  expect(fs.existsSync(lockPath)).toBe(false)

  fs.writeFileSync(entryPath, entryBytes)
  fs.writeFileSync(arrayPath, arrayBytes)

  const second = cleanWorkspace({ configPath })

  expect(second.status).toBe('nothing-to-clean')
  expect(fs.readFileSync(entryPath, 'utf8')).toBe(entryBytes)
  expect(fs.readFileSync(arrayPath, 'utf8')).toBe(arrayBytes)
})

test('clean fails closed when a whole-file record traverses an in-root symlinked parent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-alias-clean-'))
  const configPath = path.join(root, 'agentplan.jsonc')
  const lockPath = path.join(root, 'agentplan.lock.json')
  const settingsDir = path.join(root, '.gemini')
  const settingsPath = path.join(settingsDir, 'settings.json')
  const settingsBytes = '{"theme":"user"}\n'

  tempDirs.push(root)
  fs.mkdirSync(settingsDir)
  fs.writeFileSync(configPath, '{"sources":{"instructions":[]}}\n')
  fs.writeFileSync(settingsPath, settingsBytes)
  fs.symlinkSync('.gemini', path.join(root, 'alias'))
  const lockBytes = `${JSON.stringify(
    {
      schemaVersion: 2,
      instructions: { sources: [] },
      artifacts: [
        {
          id: 'custom-agent:alias',
          path: 'alias/settings.json',
          kind: 'file',
          contentHash: hashText(settingsBytes),
        },
      ],
    },
    null,
    2,
  )}\n`
  fs.writeFileSync(lockPath, lockBytes)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  expect(fs.readFileSync(settingsPath, 'utf8')).toBe(settingsBytes)
  expect(fs.readFileSync(lockPath, 'utf8')).toBe(lockBytes)
})

test('clean accepts same-named MCP and settings claims at disjoint logical paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-grain-clean-'))
  const configPath = path.join(root, 'agentplan.jsonc')
  const lockPath = path.join(root, 'agentplan.lock.json')
  const opencodePath = path.join(root, 'opencode.json')
  const server = { type: 'local', command: ['node', 'x.js'] }
  const opencodeBytes = `${JSON.stringify(
    { mcp: { theme: server }, theme: 'dark', user: true },
    null,
    2,
  )}\n`

  tempDirs.push(root)
  fs.writeFileSync(configPath, '{"sources":{"instructions":[]}}\n')
  fs.writeFileSync(opencodePath, opencodeBytes)
  fs.writeFileSync(
    lockPath,
    `${JSON.stringify(
      {
        schemaVersion: 2,
        instructions: { sources: [] },
        artifacts: [
          {
            id: 'mcp-entries:opencode',
            path: 'opencode.json',
            kind: 'owned-entries',
            entries: { theme: hashCanonicalValue(server) },
          },
          {
            id: 'settings-entries:opencode',
            path: 'opencode.json',
            kind: 'owned-entries',
            entries: { theme: hashCanonicalValue('dark') },
          },
        ],
      },
      null,
      2,
    )}\n`,
  )

  const result = cleanWorkspace({ configPath })
  const cleaned = readJsonValue(opencodePath)

  expect(result.status).toBe('cleaned')
  expect(isRecord(cleaned)).toBe(true)
  if (!isRecord(cleaned)) return
  expect(cleaned.user).toBe(true)
  expect(cleaned.theme).toBeUndefined()
  if (isRecord(cleaned.mcp)) expect(cleaned.mcp.theme).toBeUndefined()
  expect(fs.existsSync(lockPath)).toBe(false)
})

test('clean skips a whole-file strip when its parent identity changes after planning', () => {
  const { configPath, root } = generatedWorkspace()
  const agentsDir = path.join(root, '.claude', 'agents')
  const oldAgentsDir = path.join(root, '.claude', 'agents-old')
  const userDir = path.join(root, 'user-agents')
  const scoutPath = path.join(agentsDir, 'scout.md')
  const scoutContent = fs.readFileSync(scoutPath, 'utf8')
  const userScoutPath = path.join(userDir, 'scout.md')

  const result = cleanWorkspace({
    configPath,
    beforeCommit: () => {
      fs.renameSync(agentsDir, oldAgentsDir)
      fs.mkdirSync(userDir)
      fs.writeFileSync(userScoutPath, scoutContent)
      fs.symlinkSync('../user-agents', agentsDir)
    },
  })

  expect(result.status).toBe('cleaned')
  expect(fs.readFileSync(userScoutPath, 'utf8')).toBe(scoutContent)
  expect(fs.lstatSync(agentsDir).isSymbolicLink()).toBe(true)
})

test('clean resolves case-variant protected paths by directory-entry identity', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-case-clean-'))
  const root = path.join(parent, '12345')
  const configPath = path.join(root, 'agentplan.jsonc')
  const lockPath = path.join(root, 'agentplan.lock.json')
  const settingsDir = path.join(root, '.claude')
  const settingsPath = path.join(settingsDir, 'settings.json')
  const probePath = path.join(root, '.case-probe')
  const settingsBytes = '{"theme":"user"}\n'

  tempDirs.push(parent)
  fs.mkdirSync(settingsDir, { recursive: true })
  fs.writeFileSync(configPath, '{"sources":{"instructions":[]}}\n')
  fs.writeFileSync(probePath, 'probe\n')

  let caseVariantResolves = false
  try {
    const lower = fs.statSync(probePath)
    const upper = fs.statSync(path.join(root, '.CASE-PROBE'))
    caseVariantResolves = lower.dev === upper.dev && lower.ino === upper.ino
  } catch {
    caseVariantResolves = false
  }
  if (!caseVariantResolves) return

  fs.writeFileSync(settingsPath, settingsBytes)
  const lockBytes = `${JSON.stringify(
    {
      schemaVersion: 2,
      instructions: { sources: [] },
      artifacts: [
        {
          id: 'harness-file:case-alias',
          path: '.CLAUDE/settings.json',
          kind: 'harness-file',
          contentHash: hashText(settingsBytes),
          executable: false,
        },
      ],
    },
    null,
    2,
  )}\n`
  fs.writeFileSync(lockPath, lockBytes)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  expect(fs.readFileSync(settingsPath, 'utf8')).toBe(settingsBytes)
  expect(fs.readFileSync(lockPath, 'utf8')).toBe(lockBytes)
})

test('clean fails closed when the lock is replaced with identical bytes after planning', () => {
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const scoutPath = path.join(root, '.claude', 'agents', 'scout.md')
  const lockBytes = fs.readFileSync(lockPath, 'utf8')
  const scoutBytes = fs.readFileSync(scoutPath, 'utf8')

  const result = cleanWorkspace({
    configPath,
    beforeCommit: () => {
      fs.rmSync(lockPath)
      fs.writeFileSync(lockPath, lockBytes)
    },
  })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.meta.state).toBe('retained')
  expect(fs.readFileSync(lockPath, 'utf8')).toBe(lockBytes)
  expect(fs.readFileSync(scoutPath, 'utf8')).toBe(scoutBytes)
})

test('clean preserves a same-byte AGENTS replacement after planning', () => {
  const { configPath, root } = generatedWorkspace()
  const agentsPath = path.join(root, 'AGENTS.md')
  const agentsBytes = fs.readFileSync(agentsPath, 'utf8')

  const result = cleanWorkspace({
    configPath,
    beforeCommit: () => {
      fs.rmSync(agentsPath)
      fs.writeFileSync(agentsPath, agentsBytes)
    },
  })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.agentsMd.state).toBe('preserved')
  expect(result.meta.state).toBe('retained')
  expect(fs.readFileSync(agentsPath, 'utf8')).toBe(agentsBytes)
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
})

test('clean preserves a same-byte AGENTS replacement when an inode is reused', () => {
  const { configPath, root } = generatedWorkspace()
  const agentsPath = path.join(root, 'AGENTS.md')
  const agentsBytes = fs.readFileSync(agentsPath, 'utf8')
  const realLstatSync = fs.lstatSync.bind(fs)
  let replaced = false
  let plannedIdentity: FileIdentity | undefined

  vi.spyOn(fs, 'lstatSync').mockImplementation((filePath, options) => {
    const stats = realLstatSync(filePath, options)
    if (
      path.resolve(String(filePath)) !== agentsPath ||
      typeof options !== 'object' ||
      options?.bigint !== true ||
      !('ctimeNs' in stats)
    ) {
      return stats
    }

    if (!replaced) {
      plannedIdentity = {
        dev: stats.dev,
        ino: stats.ino,
        ctimeNs: stats.ctimeNs,
      }
      return stats
    }

    const replacementIdentity = plannedIdentity
    if (replacementIdentity === undefined) return stats

    // Model a filesystem that reuses the old inode after unlink. The replacement
    // still has a newer ctime, which must prevent AGENTS.md deletion.
    return new Proxy(stats, {
      get(currentStats, property, receiver) {
        if (property === 'dev') return replacementIdentity.dev
        if (property === 'ino') return replacementIdentity.ino
        if (property === 'ctimeNs') return replacementIdentity.ctimeNs + 1n
        return Reflect.get(currentStats, property, receiver)
      },
    })
  })

  const result = cleanWorkspace({
    configPath,
    beforeCommit: () => {
      fs.rmSync(agentsPath)
      fs.writeFileSync(agentsPath, agentsBytes)
      replaced = true
    },
  })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.agentsMd.state).toBe('preserved')
  expect(result.meta.state).toBe('retained')
  expect(fs.readFileSync(agentsPath, 'utf8')).toBe(agentsBytes)
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
})

test('clean reports the config path for dry-run, cleaned and nothing-to-clean outcomes', () => {
  const { configPath } = generatedWorkspace()
  const dryRun = cleanWorkspace({ configPath, dryRun: true })
  const cleaned = cleanWorkspace({ configPath })
  const nothingToClean = cleanWorkspace({ configPath })

  expect(dryRun).toMatchObject({ status: 'cleaned', dryRun: true })
  expect(cleaned).toMatchObject({ status: 'cleaned', dryRun: false })
  expect(nothingToClean.status).toBe('nothing-to-clean')

  for (const result of [dryRun, cleaned, nothingToClean]) {
    expect(formatCleanReportText(result, configPath).split('\n')[1]).toBe(
      `Config: ${configPath}`,
    )
  }
})
