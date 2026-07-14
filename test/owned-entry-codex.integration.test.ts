import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { applyGenerateOutputs } from '../src/apply.ts'
import { cleanWorkspace } from '../src/clean.ts'
import { doctor } from '../src/doctor.ts'
import { generate } from '../src/generate.ts'
import { createTomlOwnedEntryStrategy } from '../src/artifacts/toml-strategy.ts'
import { hashCanonicalValue } from '../src/artifacts/canonical-value.ts'
import { hashText } from '../src/validation.ts'
import type { Lock } from '../src/lock.ts'

/**
 * ADR-04 Codex (TOML) rows, driven through the REAL generate → apply pipeline
 * (the codex surface switch), the production TOML strategy, and the production
 * owned-entry resolver, on real files. Codex manages `.codex/config.toml` as
 * per-server `[mcp_servers.*]` entries; the user owns the file.
 */

const toml = createTomlOwnedEntryStrategy({ containerPath: ['mcp_servers'] })

function asRecord(doc: unknown): Record<string, unknown> {
  if (doc !== null && typeof doc === 'object') {
    return doc as Record<string, unknown>
  }
  throw new Error('expected a parsed object document')
}

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-codex-int-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

const configPath = () => path.join(rootDir, 'agentplan.jsonc')
const codexPath = () => path.join(rootDir, '.codex/config.toml')

/**
 * Writes the agentplan config with the given MCP servers. codex defaults to
 * `enabled`; pass `'disabled'` to exercise the disabled-surface removal path.
 */
function writeConfig(
  servers: Record<string, unknown>,
  codexGate: 'enabled' | 'disabled' = 'enabled',
): void {
  fs.writeFileSync(
    configPath(),
    `${JSON.stringify(
      {
        sources: { instructions: [] },
        targets: { codex: codexGate },
        mcp: servers,
      },
      null,
      2,
    )}\n`,
  )
}

/** Runs the real generate → apply with codex detected, returning the apply result. */
function runGenerate() {
  const result = generate({
    configPath: configPath(),
    detectedTargets: new Set(['codex']),
  })
  if (result.dryRun) throw new Error('unexpected dry run')
  return applyGenerateOutputs({
    configPath: configPath(),
    result,
    skillOutputs: null,
  })
}

function readLock(): Lock {
  return JSON.parse(
    fs.readFileSync(path.join(rootDir, 'agentplan.lock.json'), 'utf8'),
  ) as Lock
}

function codexRecord() {
  return readLock().artifacts.find((entry) => entry.kind === 'owned-entries')
}

test('first generate births .codex/config.toml with the managed server tables', () => {
  writeConfig({ linear: { url: 'https://x' }, docs: { command: 'run' } })

  runGenerate()

  const doc = toml.parse(fs.readFileSync(codexPath(), 'utf8'))
  expect(toml.extractEntryValue(doc, 'linear')).toMatchObject({
    url: 'https://x',
    enabled: true,
  })
  expect(toml.extractEntryValue(doc, 'docs')).toMatchObject({
    command: 'run',
    enabled: true,
  })
  // The lock claims the entries under the owned-entry id, not a whole-file id.
  const record = codexRecord()
  expect(record).toMatchObject({
    id: 'mcp-entries:codex',
    path: '.codex/config.toml',
  })
  expect(readLock().artifacts.some((e) => e.id === 'mcp:codex')).toBe(false)
})

test('cohabitation round-trip: a user-added server and settings survive generate', () => {
  writeConfig({ linear: { url: 'https://x' } })
  // The user has their own config.toml with settings and their own MCP server.
  fs.mkdirSync(path.dirname(codexPath()), { recursive: true })
  fs.writeFileSync(
    codexPath(),
    [
      '# my codex config',
      'model = "gpt-5"',
      '',
      '[mcp_servers.myTool]',
      'command = "my-tool"',
      '',
    ].join('\n'),
  )

  runGenerate()

  const onDisk = fs.readFileSync(codexPath(), 'utf8')
  expect(onDisk).toContain('# my codex config')
  const doc = toml.parse(onDisk)
  expect(asRecord(doc).model).toBe('gpt-5')
  // The user's server survives untouched; the managed one landed alongside it.
  expect(toml.extractEntryValue(doc, 'myTool')).toEqual({ command: 'my-tool' })
  expect(toml.extractEntryValue(doc, 'linear')).toMatchObject({
    url: 'https://x',
  })
})

test('per-entry drift: a user-edited managed entry is preserved and reported', () => {
  writeConfig({ linear: { url: 'https://x' } })
  runGenerate()

  // The user edits the managed entry; the lock still records the original.
  const edited = fs
    .readFileSync(codexPath(), 'utf8')
    .replace('https://x', 'https://USER-EDITED')
  fs.writeFileSync(codexPath(), edited)

  const report = doctor({ configPath: configPath() })
  expect(report.diagnostics.some((d) => d.code === 'owned-entry-drifted')).toBe(
    true,
  )

  // A second generate does not clobber the user's edit (proof declines).
  const result = runGenerate()
  const linearOutcome = result.ownedEntryOutcomes[0].entries.find(
    (entry) => entry.name === 'linear',
  )
  expect(linearOutcome?.result).toBe('declined')
  const doc = toml.parse(fs.readFileSync(codexPath(), 'utf8'))
  expect(toml.extractEntryValue(doc, 'linear')).toMatchObject({
    url: 'https://USER-EDITED',
  })
})

test('servers to zero: the managed table is spliced out, the file is kept', () => {
  writeConfig({ linear: { url: 'https://x' } })
  // Give the file a user setting so it is not empty after removal.
  runGenerate()
  const withSetting = `model = "gpt"\n\n${fs.readFileSync(codexPath(), 'utf8')}`
  fs.writeFileSync(codexPath(), withSetting)

  // Now the config declares no servers: the managed entry must be removed.
  writeConfig({})
  runGenerate()

  expect(fs.existsSync(codexPath())).toBe(true)
  const doc = toml.parse(fs.readFileSync(codexPath(), 'utf8'))
  expect(toml.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(asRecord(doc).model).toBe('gpt')
})

test('unparseable existing file: the whole surface declines, file untouched', () => {
  writeConfig({ linear: { url: 'https://x' } })
  fs.mkdirSync(path.dirname(codexPath()), { recursive: true })
  const corrupted = 'this = [is not valid'
  fs.writeFileSync(codexPath(), corrupted)

  const result = runGenerate()
  expect(result.ownedEntryOutcomes[0].fileResult).toBe('declined')
  expect(fs.readFileSync(codexPath(), 'utf8')).toBe(corrupted)
})

test('migration Case A: a whole-file mcp:codex record over an agentplan-authored file converts to per-entry ownership, then is a no-op', () => {
  writeConfig({ linear: { url: 'https://x' }, docs: { command: 'run' } })
  // First produce a real agentplan-authored file + lock.
  runGenerate()
  const authored = fs.readFileSync(codexPath(), 'utf8')

  // Rewrite the lock to the PRE-migration whole-file shape: agentplan owned the
  // whole file, proven by its content hash. This is the upgrade state.
  const wholeFileLock: Lock = {
    schemaVersion: 1,
    instructions: { sources: [] },
    harnesses: {},
    artifacts: [
      {
        id: 'mcp:codex',
        path: '.codex/config.toml',
        kind: 'file',
        contentHash: hashText(authored),
      },
    ],
  }
  fs.writeFileSync(
    path.join(rootDir, 'agentplan.lock.json'),
    `${JSON.stringify(wholeFileLock, null, 2)}\n`,
  )

  // Generate again: the pre-plan migration splits the whole file into per-entry
  // records (Case A: the file hash-matches), then the surface plans normally.
  runGenerate()

  // The file is untouched (the entries self-heal to unchanged) and the lock now
  // records per-entry ownership with the whole-file record gone.
  expect(fs.readFileSync(codexPath(), 'utf8')).toBe(authored)
  const record = codexRecord()
  expect(record).toMatchObject({
    id: 'mcp-entries:codex',
    path: '.codex/config.toml',
  })
  expect(readLock().artifacts.some((e) => e.id === 'mcp:codex')).toBe(false)
  if (record?.kind === 'owned-entries') {
    expect(Object.keys(record.entries).sort()).toEqual(['docs', 'linear'])
  }
})

test('migration Case A over a LEGACY mcp.targets[] codex claim converts to per-entry ownership', () => {
  writeConfig({ linear: { url: 'https://x' }, docs: { command: 'run' } })
  runGenerate()
  const authored = fs.readFileSync(codexPath(), 'utf8')

  // The pre-unified-ledger shape: codex's whole-file claim lives ONLY under the
  // legacy `mcp.targets[]` section, with an EMPTY unified artifacts[].
  fs.writeFileSync(
    path.join(rootDir, 'agentplan.lock.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        instructions: { sources: [] },
        harnesses: {},
        artifacts: [],
        mcp: {
          targets: [
            {
              targetId: 'codex',
              artifactPath: '.codex/config.toml',
              contentHash: hashText(authored),
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  )

  runGenerate()

  // The legacy claim migrated: per-entry record present, file untouched, and the
  // rebuilt lock has no legacy mcp section.
  expect(fs.readFileSync(codexPath(), 'utf8')).toBe(authored)
  expect(codexRecord()).toMatchObject({ id: 'mcp-entries:codex' })
  const rawLock = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'agentplan.lock.json'), 'utf8'),
  ) as { mcp?: unknown }
  expect(rawLock.mcp).toBeUndefined()
})

test('migration Case B over a LEGACY codex claim adopts only entries agentplan would generate', () => {
  writeConfig({ linear: { url: 'https://x' } })
  runGenerate()
  const managedLinear = fs.readFileSync(codexPath(), 'utf8')

  // Drift the file: keep agentplan's `linear` table verbatim, add a user server
  // `mine` and a user setting. The file no longer hash-matches, so this is Case B.
  fs.writeFileSync(
    codexPath(),
    `model = "gpt"\n\n[mcp_servers.mine]\ncommand = "my-tool"\n\n${managedLinear}`,
  )

  // A LEGACY claim whose hash does NOT match the drifted file.
  fs.writeFileSync(
    path.join(rootDir, 'agentplan.lock.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        instructions: { sources: [] },
        harnesses: {},
        artifacts: [],
        mcp: {
          targets: [
            {
              targetId: 'codex',
              artifactPath: '.codex/config.toml',
              contentHash: 'stale-hash-that-does-not-match',
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  )

  runGenerate()

  // Only `linear` (agentplan's own output) is adopted; `mine` and the user setting
  // are preserved untouched.
  const record = codexRecord()
  if (record?.kind === 'owned-entries') {
    expect(Object.keys(record.entries)).toEqual(['linear'])
  }
  const doc = toml.parse(fs.readFileSync(codexPath(), 'utf8'))
  expect(toml.extractEntryValue(doc, 'mine')).toEqual({ command: 'my-tool' })
  expect(asRecord(doc).model).toBe('gpt')
})

test('disabling codex splices its managed tables OUT of the file and drops the lock entry', () => {
  // FIX: a disabled codex must REMOVE its prior owned entries, not leave them
  // orphaned while the lock drops the record.
  writeConfig({ linear: { url: 'https://x' } })
  runGenerate()
  // Sanity: the managed `linear` table landed and is claimed in the lock.
  expect(
    toml.extractEntryValue(
      toml.parse(fs.readFileSync(codexPath(), 'utf8')),
      'linear',
    ),
  ).toBeDefined()
  expect(codexRecord()).toBeDefined()

  // Now disable codex and regenerate.
  writeConfig({ linear: { url: 'https://x' } }, 'disabled')
  runGenerate()

  // The `linear` table was spliced out; the file is kept (never deleted); the lock
  // drops the record because the entry is genuinely gone from disk.
  expect(fs.existsSync(codexPath())).toBe(true)
  const doc = toml.parse(fs.readFileSync(codexPath(), 'utf8'))
  expect(toml.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(codexRecord()).toBeUndefined()
})

test('trust warning: doctor warns when the project is not Codex-trusted', () => {
  writeConfig({ linear: { url: 'https://x' } })
  runGenerate()

  // No global codex config -> project is untrusted.
  const report = doctor({
    configPath: configPath(),
    readCodexGlobalConfig: () => undefined,
    isPathGitTracked: () => false,
  })
  expect(
    report.diagnostics.some((d) => d.code === 'codex-project-untrusted'),
  ).toBe(true)

  // A trusting global config silences the warning.
  const trusting = doctor({
    configPath: configPath(),
    readCodexGlobalConfig: () =>
      `[projects."${rootDir}"]\ntrust_level = "trusted"\n`,
    isPathGitTracked: () => false,
  })
  expect(
    trusting.diagnostics.some((d) => d.code === 'codex-project-untrusted'),
  ).toBe(false)
})

test('secrets: doctor errors on a secret literal inside a managed, git-tracked entry', () => {
  writeConfig({
    gh: {
      command: 'gh',
      env: { GITHUB_TOKEN: 'ghp_0123456789abcdefABCDEF01' },
    },
  })
  runGenerate()

  const trusting = () => `[projects."${rootDir}"]\ntrust_level = "trusted"\n`

  // Not git-tracked: no secret error (uncommitted literal is the user's own risk).
  const untracked = doctor({
    configPath: configPath(),
    readCodexGlobalConfig: trusting,
    isPathGitTracked: () => false,
  })
  expect(
    untracked.diagnostics.some((d) => d.code === 'codex-secret-literal'),
  ).toBe(false)

  // Git-tracked: the committed secret literal errors, and the value is not echoed.
  const tracked = doctor({
    configPath: configPath(),
    readCodexGlobalConfig: trusting,
    isPathGitTracked: (p) => p === '.codex/config.toml',
  })
  const secretDiag = tracked.diagnostics.find(
    (d) => d.code === 'codex-secret-literal',
  )
  expect(secretDiag).toBeDefined()
  expect(JSON.stringify(secretDiag)).not.toContain('ghp_')
})

test('blocked-key validation: standard MCP output emits none (mcp_servers only)', () => {
  writeConfig({ linear: { url: 'https://x' }, provider: { command: 'run' } })
  // `provider` here is a SERVER name, not a top-level provider config, so it is
  // fine — generate succeeds with no blocked-key error.
  const result = generate({
    configPath: configPath(),
    detectedTargets: new Set(['codex']),
  })
  if (result.dryRun) throw new Error('unexpected dry run')
  expect(result.diagnostics.some((d) => d.code === 'codex-blocked-key')).toBe(
    false,
  )
})

test('clean splices managed codex entries out with the production resolver, keeps the file', () => {
  writeConfig({ linear: { url: 'https://x' } })
  runGenerate()
  // Add a user setting and a cohabiting server to prove they survive.
  const augmented = `model = "gpt"\n\n[mcp_servers.mine]\ncommand = "x"\n\n${fs.readFileSync(codexPath(), 'utf8')}`
  fs.writeFileSync(codexPath(), augmented)

  const result = cleanWorkspace({ configPath: configPath() })
  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.ownedEntries[0].unresolvedStrategy).toBe(false)
  expect(
    result.ownedEntries[0].entries.every((e) => e.result === 'applied'),
  ).toBe(true)

  expect(fs.existsSync(codexPath())).toBe(true)
  const doc = toml.parse(fs.readFileSync(codexPath(), 'utf8'))
  expect(toml.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(toml.extractEntryValue(doc, 'mine')).toEqual({ command: 'x' })
  expect(asRecord(doc).model).toBe('gpt')
})

test('clean on a migrated lock removes codex entries only and keeps the user file', () => {
  // The realistic post-migration path: generate (which runs the migration) has
  // already converted `.codex/config.toml` to per-entry ownership, so its lock
  // record is `mcp-entries:codex`. clean then splices the managed entries out and
  // never deletes the user-owned file.
  writeConfig({ linear: { url: 'https://x' } })
  runGenerate()
  // A user setting alongside the managed entry proves the file survives.
  const augmented = `model = "gpt"\n\n${fs.readFileSync(codexPath(), 'utf8')}`
  fs.writeFileSync(codexPath(), augmented)

  const result = cleanWorkspace({ configPath: configPath() })
  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // The file survives; the managed entry was spliced out, the user setting kept.
  expect(fs.existsSync(codexPath())).toBe(true)
  const doc = toml.parse(fs.readFileSync(codexPath(), 'utf8'))
  expect(toml.extractEntryValue(doc, 'linear')).toBeUndefined()
  expect(asRecord(doc).model).toBe('gpt')
})

test('clean NEVER whole-file-deletes .codex/config.toml from a stale whole-file record (unified and legacy), dry-run and real', () => {
  // The BLOCKER guard for codex: `agentplan clean` run BEFORE any post-upgrade
  // generate must convert a hash-matching whole-file record to per-entry ownership
  // inside clean and splice entries only — never delete the user-owned TOML file.
  for (const shape of ['unified', 'legacy'] as const) {
    writeConfig({ linear: { url: 'https://x' } })
    runGenerate()
    const authored = fs.readFileSync(codexPath(), 'utf8')

    const wholeFileArtifact = {
      id: 'mcp:codex',
      path: '.codex/config.toml',
      kind: 'file' as const,
      contentHash: hashText(authored),
    }
    const staleLockText = `${JSON.stringify(
      shape === 'unified'
        ? {
            schemaVersion: 1,
            instructions: { sources: [] },
            harnesses: {},
            artifacts: [wholeFileArtifact],
          }
        : {
            schemaVersion: 1,
            instructions: { sources: [] },
            harnesses: {},
            artifacts: [],
            mcp: {
              targets: [
                {
                  targetId: 'codex',
                  artifactPath: '.codex/config.toml',
                  contentHash: hashText(authored),
                },
              ],
            },
          },
      null,
      2,
    )}\n`

    for (const dryRun of [true, false]) {
      fs.writeFileSync(path.join(rootDir, 'agentplan.lock.json'), staleLockText)

      const result = cleanWorkspace({ configPath: configPath(), dryRun })
      expect(result.status).toBe('cleaned')
      if (result.status !== 'cleaned') continue

      // The TOML file is never planned as a whole-file removal.
      expect(
        result.artifacts.some((r) => r.path === '.codex/config.toml'),
      ).toBe(false)
      // On a real run the file survives; only the managed entry was spliced out.
      if (!dryRun) {
        expect(fs.existsSync(codexPath())).toBe(true)
        const doc = toml.parse(fs.readFileSync(codexPath(), 'utf8'))
        expect(toml.extractEntryValue(doc, 'linear')).toBeUndefined()
      }
    }
    // Reset for the next shape.
    fs.rmSync(codexPath(), { force: true })
  }
})

test('clean retains the lock for a LEGACY-only codex claim in Case B (drift, file kept)', () => {
  // FIX B for codex: a legacy-only `mcp.targets[]` claim over a drifted TOML file
  // must keep the file AND retain the lock (the preserved carry-forward claim
  // counts toward retention).
  writeConfig({ linear: { url: 'https://x' } })
  runGenerate()
  const managedLinear = fs.readFileSync(codexPath(), 'utf8')
  // Drift: add a user server + setting so the file no longer hash-matches.
  const drifted = `model = "gpt"\n\n[mcp_servers.mine]\ncommand = "my-tool"\n\n${managedLinear}`
  fs.writeFileSync(codexPath(), drifted)

  const legacyLockText = `${JSON.stringify(
    {
      schemaVersion: 1,
      instructions: { sources: [] },
      harnesses: {},
      artifacts: [],
      mcp: {
        targets: [
          {
            targetId: 'codex',
            artifactPath: '.codex/config.toml',
            contentHash: 'stale-hash-that-does-not-match',
          },
        ],
      },
    },
    null,
    2,
  )}\n`

  for (const dryRun of [true, false]) {
    fs.writeFileSync(path.join(rootDir, 'agentplan.lock.json'), legacyLockText)

    const result = cleanWorkspace({ configPath: configPath(), dryRun })
    expect(result.status).toBe('cleaned')
    if (result.status !== 'cleaned') continue

    expect(result.artifacts.some((r) => r.path === '.codex/config.toml')).toBe(
      false,
    )
    if (!dryRun) {
      expect(fs.readFileSync(codexPath(), 'utf8')).toBe(drifted)
    }
    expect(result.meta.state).toBe('retained')
    expect(fs.existsSync(path.join(rootDir, 'agentplan.lock.json'))).toBe(true)
  }
})

test('clean Case C: an unparseable .codex/config.toml with a whole-file record (unified and legacy) is kept and retains the lock', () => {
  for (const shape of ['unified', 'legacy'] as const) {
    writeConfig({ linear: { url: 'https://x' } })
    fs.mkdirSync(path.dirname(codexPath()), { recursive: true })
    // Unbalanced quotes: not valid TOML.
    const bad = '[mcp_servers.linear]\ncommand = "unterminated\n'
    fs.writeFileSync(codexPath(), bad)

    const lockText = `${JSON.stringify(
      shape === 'unified'
        ? {
            schemaVersion: 1,
            instructions: { sources: [] },
            harnesses: {},
            artifacts: [
              {
                id: 'mcp:codex',
                path: '.codex/config.toml',
                kind: 'file',
                contentHash: hashText(bad),
              },
            ],
          }
        : {
            schemaVersion: 1,
            instructions: { sources: [] },
            harnesses: {},
            artifacts: [],
            mcp: {
              targets: [
                {
                  targetId: 'codex',
                  artifactPath: '.codex/config.toml',
                  contentHash: hashText(bad),
                },
              ],
            },
          },
      null,
      2,
    )}\n`

    for (const dryRun of [true, false]) {
      fs.writeFileSync(path.join(rootDir, 'agentplan.lock.json'), lockText)

      const result = cleanWorkspace({ configPath: configPath(), dryRun })
      expect(result.status).toBe('cleaned')
      if (result.status !== 'cleaned') continue

      expect(
        result.artifacts.some((r) => r.path === '.codex/config.toml'),
      ).toBe(false)
      if (!dryRun) {
        expect(fs.readFileSync(codexPath(), 'utf8')).toBe(bad)
      }
      expect(result.meta.state).toBe('retained')
      expect(fs.existsSync(path.join(rootDir, 'agentplan.lock.json'))).toBe(
        true,
      )
    }
    fs.rmSync(codexPath(), { force: true })
  }
})

test('clean with a stale codex whole-file record but the file ABSENT: no crash, no spurious removal', () => {
  writeConfig({ linear: { url: 'https://x' } })
  // No .codex/config.toml on disk.

  const lockText = `${JSON.stringify(
    {
      schemaVersion: 1,
      instructions: { sources: [] },
      harnesses: {},
      artifacts: [
        {
          id: 'mcp:codex',
          path: '.codex/config.toml',
          kind: 'file',
          contentHash: 'whatever',
        },
      ],
    },
    null,
    2,
  )}\n`

  for (const dryRun of [true, false]) {
    fs.writeFileSync(path.join(rootDir, 'agentplan.lock.json'), lockText)

    const result = cleanWorkspace({ configPath: configPath(), dryRun })
    expect(result.status).toBe('cleaned')
    if (result.status !== 'cleaned') continue

    expect(result.artifacts.some((r) => r.path === '.codex/config.toml')).toBe(
      false,
    )
    expect(fs.existsSync(codexPath())).toBe(false)
  }
})
